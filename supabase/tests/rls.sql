-- 마이그레이션을 적용한 폐기 가능한 검증용 DB에서만 실행한다.
-- psql -v ON_ERROR_STOP=1 "$TEST_DATABASE_URL" -f supabase/tests/rls.sql
-- 합성 회원과 모든 쓰기는 마지막에 롤백한다. 실제 회원 데이터를 사용하지 않는다.
begin;
insert into auth.users(id, email) values
  ('11111111-1111-4111-8111-111111111111', 'alice@example.test'),
  ('22222222-2222-4222-8222-222222222222', 'bob@example.test');
update public.vt_members set is_admin = true where user_id = '22222222-2222-4222-8222-222222222222';
set local role authenticated;
select set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
insert into public.vt_documents values ('11111111-1111-4111-8111-111111111111', 'onboarding', '{"stage":"idea"}');
insert into public.vt_events(user_id, key, value) values ('11111111-1111-4111-8111-111111111111', 'events', '{"id":"synthetic"}');
-- 사용 현황 집계용 합성 활동: 질문 1, 푼 문제 1, 시각이 깨진 열람 1, 접한 개념 2, 분석한 세션 1
insert into public.vt_documents values
  ('11111111-1111-4111-8111-111111111111', 'learners/synthetic/concepts.json', '{"auth":{},"rls":{}}'),
  ('11111111-1111-4111-8111-111111111111', 'projects/synthetic/sessions/s1.json', '{}');
insert into public.vt_events(user_id, key, value) values
  ('11111111-1111-4111-8111-111111111111', 'learners/synthetic/events.jsonl', jsonb_build_object('kind', 'question', 'at', now())),
  ('11111111-1111-4111-8111-111111111111', 'learners/synthetic/events.jsonl', jsonb_build_object('kind', 'response', 'status', 'answered', 'grade', 'incorrect', 'reason', 'synthetic-private-answer', 'at', now())),
  ('11111111-1111-4111-8111-111111111111', 'learners/synthetic/events.jsonl', '{"kind":"exposure","at":"not-a-date"}');
do $$ begin
  if (select count(*) from public.vt_members) <> 1 then raise exception 'FAIL: 회원 읽기 격리'; end if;
  begin
    update public.vt_members set approved = true;
    raise exception 'FAIL: 본인 승인';
  exception when insufficient_privilege then null; end;
  begin
    perform public.vt_list_members();
    raise exception 'FAIL: 비관리자 목록 조회';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.vt_documents values ('22222222-2222-4222-8222-222222222222', 'forged', '{}');
    raise exception 'FAIL: 타인 데이터 삽입';
  exception when insufficient_privilege then null; end;
  if not public.vt_lock('learner', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') then raise exception 'FAIL: 잠금 획득'; end if;
  if public.vt_lock('learner', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb') then raise exception 'FAIL: 동시 잠금'; end if;
  perform public.vt_unlock('learner', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
  if public.vt_lock('learner', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb') then raise exception 'FAIL: 타 토큰 잠금 해제'; end if;
  perform public.vt_unlock('learner', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  -- AI 호출 기록은 본인 행 추가만 허용한다. 정답이 든 기록을 회원이 다시 읽지 못한다.
  insert into public.vt_ai_calls(id, user_id, run_id, feature, provider, task, schema_name, status, request, output, input_tokens, output_tokens, cost_usd, started_at, duration_ms)
    values ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', '11111111-1111-4111-8111-111111111111', 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'practice_question', 'openrouter', 'text', 'concept_practice', 'ok', '{"body":{}}', '{"correctOptionId":"o"}', 10, 5, 0.0001, now(), 12);
  insert into public.vt_ai_runs(id, user_id, feature, status, result, started_at, finished_at)
    values ('dddddddd-dddd-4ddd-8ddd-dddddddddddd', '11111111-1111-4111-8111-111111111111', 'practice_question', 'done', '{"correctOptionIds":["o"]}', now(), now());
  begin
    insert into public.vt_ai_calls(id, user_id, provider, task, schema_name, status, request, started_at, duration_ms)
      values ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', '22222222-2222-4222-8222-222222222222', 'openrouter', 'text', 'forged', 'ok', '{}', now(), 0);
    raise exception 'FAIL: 타인 AI 기록 삽입';
  exception when insufficient_privilege then null; end;
  begin
    perform count(*) from public.vt_ai_calls;
    raise exception 'FAIL: AI 호출 기록 조회';
  exception when insufficient_privilege then null; end;
  begin
    perform count(*) from public.vt_ai_run_usage;
    raise exception 'FAIL: AI 사용량 보기 조회';
  exception when insufficient_privilege then null; end;
  begin
    update public.vt_ai_runs set status = 'error';
    raise exception 'FAIL: AI 실행 기록 수정';
  exception when insufficient_privilege then null; end;
  -- 사용 현황은 관리자만 부르고, 집계 보조 함수는 회원이 직접 부르지 못한다.
  begin
    perform public.vt_admin_usage(30, 'UTC');
    raise exception 'FAIL: 비관리자 사용 현황 조회';
  exception when insufficient_privilege then null; end;
  begin
    perform public.vt_usage_time('2026-01-01');
    raise exception 'FAIL: 집계 보조 함수 실행';
  exception when insufficient_privilege then null; end;
end $$;
select set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', true);
do $$ begin
  if (select count(*) from public.vt_documents) <> 0 then raise exception 'FAIL: 관리자 타인 문서 조회'; end if;
  if (select count(*) from public.vt_events) <> 0 then raise exception 'FAIL: 관리자 타인 원장 조회'; end if;
  if (select count(*) from public.vt_list_members()) <> 2 then raise exception 'FAIL: 관리자 회원 목록'; end if;
  perform public.vt_update_member('11111111-1111-4111-8111-111111111111', true, array['account-a']);
  begin
    perform public.vt_update_member('22222222-2222-4222-8222-222222222222', true, array['account-a']);
    raise exception 'FAIL: 계정 중복 배정 허용';
  exception when raise_exception then
    if sqlerrm <> '이미 연결된 계정입니다' then raise; end if;
  end;
end $$;
-- 관리자의 사용 현황: 횟수·날짜만 돌려주고 답·정오답·AI 결과물은 넣지 않는다. 표의 RLS는 그대로다.
do $$ declare usage jsonb; alice jsonb; bob jsonb; begin
  usage := public.vt_admin_usage(7, 'Asia/Seoul');
  select m into alice from jsonb_array_elements(usage->'members') m where m->>'email' = 'alice@example.test';
  select m into bob from jsonb_array_elements(usage->'members') m where m->>'email' = 'bob@example.test';
  if jsonb_array_length(usage->'members') <> 2 or (usage->>'days')::int <> 7 or usage->>'timeZone' <> 'Asia/Seoul' then raise exception 'FAIL: 사용 현황 범위'; end if;
  if (alice->>'questions')::int <> 1 or (alice->>'quizzes')::int <> 1 or (alice->>'views')::int <> 0 then raise exception 'FAIL: 사용 현황 학습 활동'; end if;
  if (alice->'runs'->>'practice_question')::int <> 1 or (alice->>'aiCalls')::int <> 1 or (alice->>'costUsd')::numeric <> 0.0001 then raise exception 'FAIL: 사용 현황 AI 작업'; end if;
  if (alice->>'activeDays')::int <> 1 or (alice->'perDay'->>(usage->>'to'))::int <> 3 or alice->>'lastActiveAt' is null then raise exception 'FAIL: 사용 현황 활동한 날'; end if;
  if (alice->>'savedConcepts')::int <> 2 or (alice->>'savedSessions')::int <> 1 or (alice->>'savedRepoWikis')::int <> 0 then raise exception 'FAIL: 사용 현황 저장한 결과물'; end if;
  if (bob->>'activeDays')::int <> 0 or bob->'perDay' <> '{}'::jsonb or bob->>'lastActiveAt' is not null then raise exception 'FAIL: 활동 없는 회원'; end if;
  if usage::text ~ 'correctOption|synthetic-private-answer|incorrect|synthetic/|s1\.json' then raise exception 'FAIL: 사용 현황에 내용 노출'; end if;
  if (public.vt_admin_usage(100000, 'no/such-zone')->>'days')::int <> 366 or public.vt_admin_usage(null, null)->>'timeZone' <> 'UTC' then raise exception 'FAIL: 사용 현황 입력 보정'; end if;
  if (select count(*) from public.vt_events) <> 0 then raise exception 'FAIL: 사용 현황 뒤 관리자 타인 원장 조회'; end if;
end $$;
select set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
do $$ begin
  if not (select approved from public.vt_members) then raise exception 'FAIL: 승인 반영'; end if;
end $$;
rollback;
select 'PASS: 회원·승인·RLS·쓰기 잠금·AI 호출 기록·관리자 사용 현황';
