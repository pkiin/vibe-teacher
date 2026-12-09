import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { ADMIN_USAGE_DAYS, usageDates, type AdminUsageDays, type AdminUsageReport, type MemberUsage } from '@vibe-teacher/shared';
import { api } from '../api/client';
import { Breadcrumb } from '../components/Layout';
import { ErrorBox, fmtDate, Loading } from '../components/Notice';
import { ActivityStrip, DailyColumns, FeatureBars, featureLabel, LevelLegend } from '../components/UsageCharts';
import { useAuth } from '../context/AuthContext';
import { ko } from '../i18n/ko';
import { dailyActiveMembers, featureTotals, filterMembers, longDay, NO_MEMBER_FILTER, readMemberFilter, runTotal, sortMembers, usageTotals, usd, writeMemberFilter, type MemberFilter, type UsageSort, type UsageSortKey } from '../lib/admin-usage';

const t = ko.adminUsage;
const num = (n: number) => n.toLocaleString('ko-KR');
const crumbs = <Breadcrumb items={[{ label: ko.nav.admin, to: '/admin' }, { label: t.nav }]} />;

/** 날짜를 나눌 기준 시간대. 알 수 없으면 서버가 UTC 로 둔다 */
function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

/** 관리자 메뉴 '사용 현황' (/admin/usage). 서버도 관리자 여부를 다시 검사한다 */
export function AdminUsagePage() {
  const { me } = useAuth();
  if (me?.mode !== 'supabase' || !me.isAdmin) return <div className="page">{crumbs}<p className="notice">{t.forbidden}</p></div>;
  return <UsageDashboard ssh={me.deployment === 'ssh'} />;
}

function UsageDashboard({ ssh }: { ssh: boolean }) {
  const [days, setDays] = useState<AdminUsageDays>(30);
  const [tick, setTick] = useState(0);
  const [report, setReport] = useState<AdminUsageReport | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [loading, setLoading] = useState(true);
  const reload = useCallback(() => setTick((n) => n + 1), []);
  // 집계에 넣을 회원: 받은 결과를 화면에서 거른다 (기간과 함께 아래 숫자·차트·표 전체에 적용)
  const [filter, setFilter] = useState<MemberFilter>(() => readMemberFilter());
  const [picking, setPicking] = useState(false);
  useEffect(() => writeMemberFilter(filter), [filter]);
  const shown = useMemo(() => (report ? { ...report, members: filterMembers(report.members, filter) } : null), [report, filter]);
  const exclude = useCallback((userId: string) => setFilter((cur) => (cur.excluded.includes(userId) ? cur : { ...cur, excluded: [...cur.excluded, userId] })), []);

  useEffect(() => {
    let live = true;
    setLoading(true);
    setError(null);
    // 기간을 바꾸는 동안에는 앞의 결과를 흐리게 남겨 화면이 출렁이지 않게 한다
    api<AdminUsageReport>(`/api/members/usage?days=${days}&tz=${encodeURIComponent(browserTimeZone())}`, tick ? { cache: 'no-store' } : {})
      .then((next) => { if (live) setReport(next); })
      .catch((e: Error) => { if (live) setError(e); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [days, tick]);

  return (
    <div className="page usage-page">
      {crumbs}
      <h1>{t.title}</h1>
      <p className="muted">{t.subtitle}</p>
      <div className="usage-filters">
        <div className="usage-period" role="group" aria-label={t.period}>
          {ADMIN_USAGE_DAYS.map((d) => (
            <button key={d} type="button" className={d === days ? 'tab active' : 'tab'} aria-pressed={d === days} onClick={() => setDays(d)}>{t.periodOption(d)}</button>
          ))}
        </div>
        <label className="usage-check"><input type="checkbox" checked={filter.hideAdmins} onChange={(e) => setFilter((cur) => ({ ...cur, hideAdmins: e.target.checked }))} />{t.filter.hideAdmins}</label>
        {report && shown && (
          <button type="button" className="btn btn-small" aria-expanded={picking} aria-controls="usage-member-picker" onClick={() => setPicking((v) => !v)}>{t.filter.pick(shown.members.length, report.members.length)}</button>
        )}
        {report && shown && shown.members.length !== report.members.length && <button type="button" className="link" onClick={() => setFilter(NO_MEMBER_FILTER)}>{t.filter.clear}</button>}
        <button type="button" className="btn btn-small usage-refresh" disabled={loading} onClick={reload}>{loading ? ko.common.loading : t.refresh}</button>
      </div>
      {report && picking && <MemberPicker id="usage-member-picker" members={report.members} filter={filter} onChange={setFilter} />}
      {report && <p className="usage-range meta-line muted small"><span>{t.range(report.from, report.to, report.timeZone)}</span><span>{t.generated(fmtDate(report.generatedAt))}</span></p>}
      {error && <ErrorBox error={error} onRetry={reload} />}
      {!report && loading && <Loading />}
      {report && shown && <div className={loading ? 'usage-body is-stale' : 'usage-body'} aria-busy={loading}><UsageReportView report={shown} total={report.members.length} ssh={ssh} onExclude={exclude} /></div>}
    </div>
  );
}

/** 이 수를 넘으면 회원 고르기에 찾기 칸을 보인다 */
const PICKER_SEARCH_FROM = 12;

/** 집계에 넣을 회원 고르기. 체크를 끈 회원은 숫자·차트·표에서 모두 빠진다 */
export function MemberPicker({ id, members, filter, onChange }: { id?: string; members: readonly MemberUsage[]; filter: MemberFilter; onChange: (next: MemberFilter) => void }) {
  const [query, setQuery] = useState('');
  const sorted = useMemo(() => [...members].sort((a, b) => a.email.localeCompare(b.email)), [members]);
  const q = query.trim().toLowerCase();
  const list = q ? sorted.filter((m) => m.email.toLowerCase().includes(q)) : sorted;
  const excluded = new Set(filter.excluded);
  // 찾기 칸에 글자가 있으면 찾은 회원에게만 적용한다
  const setAll = (include: boolean) => {
    const next = new Set(excluded);
    for (const m of list) {
      if (include) next.delete(m.userId);
      else next.add(m.userId);
    }
    onChange({ ...filter, excluded: [...next] });
  };
  const toggle = (userId: string, include: boolean) => {
    const next = new Set(excluded);
    if (include) next.delete(userId);
    else next.add(userId);
    onChange({ ...filter, excluded: [...next] });
  };
  return (
    <section id={id} className="usage-picker" aria-label={t.filter.panelTitle}>
      <div className="usage-picker-head">
        <strong>{t.filter.panelTitle}</strong>
        <button type="button" className="btn btn-small" onClick={() => setAll(true)}>{t.filter.all}</button>
        <button type="button" className="btn btn-small" onClick={() => setAll(false)}>{t.filter.none}</button>
        {members.length > PICKER_SEARCH_FROM && <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t.filter.search} aria-label={t.filter.search} />}
      </div>
      <p className="muted small">{t.filter.panelNote}</p>
      {!list.length && <p className="muted">{q ? t.filter.noMatch : t.table.empty}</p>}
      <ul className="usage-picker-list">
        {list.map((m) => {
          const byAdminRule = filter.hideAdmins && m.isAdmin;
          return (
            <li key={m.userId}>
              <label>
                <input type="checkbox" checked={!byAdminRule && !excluded.has(m.userId)} disabled={byAdminRule} onChange={(e) => toggle(m.userId, e.target.checked)} />
                <span>{m.email || m.userId}</span>
                {m.isAdmin && <span className="pill pill-gray">{byAdminRule ? t.filter.adminHidden : ko.login.admin}</span>}
              </label>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Tile({ label, value, unit, note }: { label: string; value: string; unit?: string; note?: string }) {
  return (
    <div className="stat-tile">
      <span className="stat-label">{label}</span>
      <span className="stat-value">{value}{unit && <span className="stat-unit">{unit}</span>}</span>
      {note && <span className="stat-note">{note}</span>}
    </div>
  );
}

/**
 * 받은 집계 하나를 그린다: 숫자 타일 → 날짜별·기능별 차트 → 회원별 표.
 * report 는 회원 고르기로 이미 거른 것이고, total 은 거르기 전 회원 수다 (같거나 없으면 모두 넣은 상태).
 */
export function UsageReportView({ report, ssh = false, total, onExclude }: { report: AdminUsageReport; ssh?: boolean; total?: number; onExclude?: (userId: string) => void }) {
  const picked = total !== undefined && total !== report.members.length;
  const dates = useMemo(() => usageDates(report.from, report.days), [report.from, report.days]);
  const totals = useMemo(() => usageTotals(report), [report]);
  const active = useMemo(() => dailyActiveMembers(report), [report]);
  const features = useMemo(() => featureTotals(report), [report]);
  return (
    <>
      <div className="stat-row">
        <Tile label={t.tiles.active} value={num(totals.active)} unit={t.tiles.people} note={t.tiles.activeNote(totals.members, picked)} />
        <Tile label={t.tiles.runs} value={num(totals.runs)} unit={t.tiles.times} note={t.tiles.runsNote} />
        <Tile label={t.tiles.questions} value={num(totals.questions)} unit={t.tiles.items} />
        <Tile label={t.tiles.quizzes} value={num(totals.quizzes)} unit={t.tiles.items} />
        <Tile label={t.tiles.cost} value={usd(totals.costUsd)} note={t.tiles.costNote} />
      </div>
      <div className="usage-charts card">
        <DailyColumns dates={dates} values={active} />
        <FeatureBars rows={features} />
      </div>
      <MemberTable report={report} dates={dates} ssh={ssh} picked={picked} onExclude={onExclude} />
    </>
  );
}

const COLUMNS: { key: UsageSortKey; label: string; numeric?: boolean }[] = [
  { key: 'email', label: t.table.member },
  { key: 'activeDays', label: t.table.activeDays, numeric: true },
  { key: 'runs', label: t.table.runs, numeric: true },
  { key: 'questions', label: t.table.questions, numeric: true },
  { key: 'quizzes', label: t.table.quizzes, numeric: true },
  { key: 'views', label: t.table.views, numeric: true },
  { key: 'costUsd', label: t.table.cost, numeric: true },
  { key: 'lastActiveAt', label: t.table.lastActive },
];

function MemberTable({ report, dates, ssh, picked, onExclude }: { report: AdminUsageReport; dates: string[]; ssh: boolean; picked: boolean; onExclude?: (userId: string) => void }) {
  const [sort, setSort] = useState<UsageSort>({ key: 'activeDays', desc: true });
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const members = useMemo(() => sortMembers(report.members, sort), [report.members, sort]);
  // 이름은 가나다순, 숫자·날짜는 큰 것부터 시작한다
  const pick = (key: UsageSortKey) => setSort((cur) => (cur.key === key ? { key, desc: !cur.desc } : { key, desc: key !== 'email' }));
  const toggle = (id: string) => setOpen((cur) => {
    const next = new Set(cur);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  const head = (c: (typeof COLUMNS)[number]) => (
    <th key={c.key} scope="col" className={c.numeric ? 'num' : undefined} aria-sort={sort.key === c.key ? (sort.desc ? 'descending' : 'ascending') : 'none'}>
      <button type="button" className="usage-sort" onClick={() => pick(c.key)}>
        {c.label}<span className="usage-sort-mark" aria-hidden="true">{sort.key === c.key ? (sort.desc ? '▼' : '▲') : ''}</span>
      </button>
    </th>
  );
  const [memberCol, daysCol, ...rest] = COLUMNS;
  return (
    <section className="usage-members card">
      <h2>{t.table.title}</h2>
      <p className="muted small">{t.table.note}</p>
      <LevelLegend />
      {!members.length && <p className="muted">{picked ? t.filter.emptySelection : t.table.empty}</p>}
      <div className="table-scroll">
        <table className="table usage-table">
          <thead>
            <tr>
              {memberCol && head(memberCol)}
              {daysCol && head(daysCol)}
              <th scope="col">{t.table.strip}</th>
              {rest.map(head)}
              <th scope="col"><span className="sr-only">{t.table.more}</span></th>
            </tr>
          </thead>
          <tbody>
            {members.map((m) => {
              const shown = open.has(m.userId);
              return (
                <Fragment key={m.userId}>
                  <tr className={shown ? 'is-open' : undefined}>
                    <th scope="row" className="usage-member">
                      <span className="usage-email">{m.email || m.userId}</span>
                      {m.isAdmin && <span className="pill pill-gray">{ko.login.admin}</span>}
                      {!m.approved && !ssh && <span className="pill pill-yellow">{t.table.pending}</span>}
                    </th>
                    <td className="num">{t.table.days(m.activeDays)}</td>
                    <td>{m.activeDays > 0 ? <ActivityStrip dates={dates} daily={m.daily} label={t.table.stripLabel(report.days, m.activeDays)} /> : <span className="muted small">{t.legend.none}</span>}</td>
                    <td className="num">{num(runTotal(m))}</td>
                    <td className="num">{num(m.questions)}</td>
                    <td className="num">{num(m.quizzes)}</td>
                    <td className="num">{num(m.views)}</td>
                    <td className="num">{usd(m.costUsd)}</td>
                    <td>{m.lastActiveAt ? <span title={fmtDate(m.lastActiveAt)}>{shortDate(m.lastActiveAt, report.to.slice(0, 4))}</span> : <span className="muted">{t.table.never}</span>}</td>
                    <td>
                      <button type="button" className="link" aria-expanded={shown} aria-controls={`usage-detail-${m.userId}`} aria-label={t.table.moreFor(m.email || m.userId)} onClick={() => toggle(m.userId)}>{shown ? t.table.less : t.table.more}</button>
                    </td>
                  </tr>
                  {shown && <tr className="usage-detail-row" id={`usage-detail-${m.userId}`}><td colSpan={COLUMNS.length + 2}><MemberDetail member={m} dates={dates} {...(onExclude ? { onExclude: () => { toggle(m.userId); onExclude(m.userId); } } : {})} /></td></tr>}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** 마지막 활동 날짜. 집계 기간과 같은 해면 월·일만 적어 표를 좁게 둔다 */
function shortDate(iso: string, year: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '-';
  return d.toLocaleDateString('ko-KR', String(d.getFullYear()) === year ? { month: 'numeric', day: 'numeric' } : { year: 'numeric', month: 'numeric', day: 'numeric' });
}

/** 회원 한 명의 자세한 숫자. 활동 띠의 날짜별 값을 글자로도 적는다 */
export function MemberDetail({ member: m, dates, onExclude }: { member: MemberUsage; dates: string[]; onExclude?: () => void }) {
  const d = t.detail;
  const runs = Object.entries(m.runs);
  const activeDates = dates.flatMap((date, i) => ((m.daily[i] ?? 0) > 0 ? [d.date(longDay(date), m.daily[i] ?? 0)] : []));
  const tokens = m.tokens.toLocaleString('ko-KR', { notation: 'compact', maximumFractionDigits: 1 });
  return (
    <dl className="usage-detail">
      <dt>{d.features}</dt>
      <dd className="meta-line">{runs.length ? runs.map(([feature, n]) => <span key={feature}>{featureLabel(feature)} {num(n)}</span>) : <span className="muted">{d.noRuns}</span>}</dd>
      <dt>{d.ai}</dt>
      <dd>{d.aiLine(m.aiCalls, tokens, m.failedRuns)}</dd>
      <dt>{d.scope}</dt>
      <dd>{d.scopeLine(m.sessions, m.projects)}</dd>
      <dt>{d.saved}</dt>
      <dd>{d.savedLine(m.saved.sessions, m.saved.repoWikis, m.saved.concepts)}</dd>
      <dt>{d.account}</dt>
      <dd className="meta-line">{m.joinedAt && <span>{d.joined(fmtDate(m.joinedAt))}</span>}{m.lastSignInAt && <span>{d.signIn(fmtDate(m.lastSignInAt))}</span>}{!m.joinedAt && !m.lastSignInAt && '-'}</dd>
      <dt>{d.dates}</dt>
      <dd>{activeDates.length ? activeDates.join(', ') : <span className="muted">{d.noDates}</span>}</dd>
      {onExclude && <><dt>{t.filter.detailLabel}</dt><dd><button type="button" className="btn btn-small" onClick={onExclude}>{t.filter.excludeOne}</button></dd></>}
    </dl>
  );
}
