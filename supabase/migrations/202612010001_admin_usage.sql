-- 관리자 사용 현황. 202611030002 다음에 SQL Editor에서 한 번 실행한다 (또는 npm run accounts:setup).
-- 회원별 활동을 횟수와 날짜로만 모아 돌려준다. 질문·답·문제·프롬프트·프로젝트·세션·개념 이름과
-- 정답 여부는 읽지도 돌려주지도 않는다. 표와 RLS는 바꾸지 않으며 관리자도 다른 회원의 행을 직접 읽지 못한다.
begin;

-- 원장의 시각은 회원이 쓴 글자다. 형식이 틀린 값 하나 때문에 집계 전체가 실패하지 않게 한다.
create function public.vt_usage_time(raw text) returns timestamptz
language plpgsql stable set search_path = '' as $$
begin
  return raw::timestamptz;
exception when others then
  return null;
end;
$$;

-- 최근 period_days 일(오늘 포함, time_zone 기준 날짜)의 회원별 활동 요약.
create function public.vt_admin_usage(period_days integer, time_zone text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  tzname text;
  span integer := least(greatest(coalesce(period_days, 30), 1), 366);
  last_day date;
  first_day date;
  since timestamptz;
  report jsonb;
begin
  if not exists (select 1 from public.vt_members where user_id = auth.uid() and is_admin) then raise insufficient_privilege; end if;
  select name into tzname from pg_catalog.pg_timezone_names where name = time_zone limit 1;
  tzname := coalesce(tzname, 'UTC');
  last_day := (now() at time zone tzname)::date;
  first_day := last_day - (span - 1);
  since := first_day::timestamp at time zone tzname;

  with
  -- 학습 원장: 종류·상태·시각만 쓴다.
  events as (
    select e.user_id, e.value->>'kind' as kind, e.value->>'status' as answer_status, public.vt_usage_time(e.value->>'at') as ts
    from public.vt_events e
    where e.key like 'learners/%/events.jsonl'
  ),
  -- AI 작업(세션 분석, 레포 위키 등). 기능 이름은 회원이 쓴 글자이므로 모양이 다르면 other 로 묶는다.
  runs as (
    select r.user_id, r.created_at as ts, r.status as run_status, r.project_id, r.session_key,
      case when r.feature ~ '^[a-z][a-z_]{0,39}$' then r.feature else 'other' end as feature
    from public.vt_ai_runs r
  ),
  activity as (
    select user_id, ts from runs
    union all
    select user_id, ts from events where ts is not null
  ),
  by_day as (
    select user_id, (ts at time zone tzname)::date as local_day, count(*) as actions
    from activity where ts >= since group by 1, 2
  ),
  day_stats as (
    select user_id, count(*) as active_days, jsonb_object_agg(local_day::text, actions) as per_day from by_day group by 1
  ),
  last_activity as (
    select user_id, max(ts) as ts from activity group by 1
  ),
  run_features as (
    select user_id, jsonb_object_agg(feature, finished) as per_feature
    from (select user_id, feature, count(*) as finished from runs where ts >= since and run_status = 'done' group by 1, 2) counted
    group by 1
  ),
  run_stats as (
    select user_id,
      count(*) filter (where run_status = 'error') as failed,
      count(distinct session_key) as sessions,
      count(distinct project_id) as projects
    from runs where ts >= since group by 1
  ),
  event_stats as (
    select user_id,
      count(*) filter (where kind = 'question') as questions,
      count(*) filter (where kind = 'response' and answer_status in ('answered', 'dont_know')) as quizzes,
      count(*) filter (where kind = 'exposure') as views
    from events where ts >= since group by 1
  ),
  call_stats as (
    select user_id, count(*) as calls, coalesce(sum(total_tokens), 0) as tokens, coalesce(sum(cost_usd), 0) as cost
    from public.vt_ai_calls where created_at >= since group by 1
  ),
  last_call as (
    select user_id, max(created_at) as ts from public.vt_ai_calls group by 1
  ),
  -- 지금까지 저장한 결과물 수 (문서에는 시각이 없어 기간과 무관하다)
  saved as (
    select user_id,
      count(*) filter (where key like 'projects/%/sessions/%.json') as sessions,
      count(*) filter (where key like 'projects/%/repo/current.json') as repo_wikis,
      -- 큰 문서의 값을 열지 않도록 키를 먼저 본다 (CASE 는 조건이 맞을 때만 안쪽을 계산한다)
      coalesce(sum(case when key like 'learners/%/concepts.json' then
        case when jsonb_typeof(value) = 'object' then (select count(*) from jsonb_object_keys(value)) else 0 end
      else 0 end), 0) as concepts
    from public.vt_documents group by 1
  )
  select jsonb_build_object(
    'from', first_day, 'to', last_day, 'days', span, 'timeZone', tzname, 'generatedAt', now(),
    'members', coalesce(jsonb_agg(jsonb_build_object(
      'userId', m.user_id, 'email', m.email, 'approved', m.approved, 'isAdmin', m.is_admin,
      'joinedAt', u.created_at, 'lastSignInAt', u.last_sign_in_at, 'lastActiveAt', greatest(la.ts, lc.ts),
      'activeDays', coalesce(ds.active_days, 0), 'perDay', coalesce(ds.per_day, '{}'::jsonb),
      'runs', coalesce(rf.per_feature, '{}'::jsonb), 'failedRuns', coalesce(rs.failed, 0),
      'sessions', coalesce(rs.sessions, 0), 'projects', coalesce(rs.projects, 0),
      'questions', coalesce(es.questions, 0), 'quizzes', coalesce(es.quizzes, 0), 'views', coalesce(es.views, 0),
      'aiCalls', coalesce(cs.calls, 0), 'tokens', coalesce(cs.tokens, 0), 'costUsd', coalesce(cs.cost, 0),
      'savedSessions', coalesce(sv.sessions, 0), 'savedRepoWikis', coalesce(sv.repo_wikis, 0), 'savedConcepts', coalesce(sv.concepts, 0)
    ) order by m.email, m.user_id), '[]'::jsonb)
  ) into report
  from public.vt_members m
  join auth.users u on u.id = m.user_id
  left join day_stats ds on ds.user_id = m.user_id
  left join last_activity la on la.user_id = m.user_id
  left join run_features rf on rf.user_id = m.user_id
  left join run_stats rs on rs.user_id = m.user_id
  left join event_stats es on es.user_id = m.user_id
  left join call_stats cs on cs.user_id = m.user_id
  left join last_call lc on lc.user_id = m.user_id
  left join saved sv on sv.user_id = m.user_id;
  return report;
end;
$$;

revoke all on function public.vt_usage_time(text), public.vt_admin_usage(integer, text) from public, anon, authenticated;
grant execute on function public.vt_admin_usage(integer, text) to authenticated;

commit;
