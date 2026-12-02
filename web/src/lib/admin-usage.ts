import type { AdminUsageReport, MemberUsage } from '@vibe-teacher/shared';

/** 회원이 끝까지 마친 AI 작업 수 (기능을 가리지 않음) */
export function runTotal(m: MemberUsage): number {
  return Object.values(m.runs).reduce((sum, n) => sum + n, 0);
}

/**
 * 집계에 넣을 회원 고르기. 받은 집계를 브라우저에서 거르는 것이라 서버 요청·권한과 무관하다.
 * 관리자 제외와 회원별 빼기는 따로 기억한다 (나중에 관리자가 늘어도 관리자 제외가 그대로 적용되게).
 */
export interface MemberFilter { hideAdmins: boolean; excluded: string[] }
export const NO_MEMBER_FILTER: MemberFilter = { hideAdmins: false, excluded: [] };

export function isIncluded(m: Pick<MemberUsage, 'userId' | 'isAdmin'>, filter: MemberFilter): boolean {
  return !(filter.hideAdmins && m.isAdmin) && !filter.excluded.includes(m.userId);
}

export function filterMembers(members: readonly MemberUsage[], filter: MemberFilter): MemberUsage[] {
  return members.filter((m) => isIncluded(m, filter));
}

const FILTER_KEY = 'vibe-teacher:admin-usage-members';
const MAX_EXCLUDED = 2000;

/** 저장해 둔 고르기를 읽는다. 저장소를 못 쓰거나 모양이 다르면 모두 넣은 상태로 시작한다 */
export function readMemberFilter(storage?: Pick<Storage, 'getItem'>): MemberFilter {
  try {
    // 저장소가 막힌 브라우저는 localStorage 를 읽는 것만으로 오류가 나므로 try 안에서 꺼낸다
    const raw: unknown = JSON.parse((storage ?? globalThis.localStorage)?.getItem(FILTER_KEY) ?? 'null');
    if (!raw || typeof raw !== 'object') return NO_MEMBER_FILTER;
    const { hideAdmins, excluded } = raw as { hideAdmins?: unknown; excluded?: unknown };
    const ids = Array.isArray(excluded) ? excluded.filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 64) : [];
    return { hideAdmins: hideAdmins === true, excluded: [...new Set(ids)].slice(0, MAX_EXCLUDED) };
  } catch {
    return NO_MEMBER_FILTER;
  }
}

/** 이 브라우저에만 기억한다 (회원 ID 와 켜고 끈 값뿐). 저장이 막혀 있어도 지금 화면에는 적용된다 */
export function writeMemberFilter(filter: MemberFilter, storage?: Pick<Storage, 'setItem'>): void {
  try {
    (storage ?? globalThis.localStorage)?.setItem(FILTER_KEY, JSON.stringify({ hideAdmins: filter.hideAdmins, excluded: filter.excluded.slice(0, MAX_EXCLUDED) }));
  } catch {
    /* 저장이 차단돼도 현재 화면에는 적용한다 */
  }
}

/** 화면 위쪽 숫자 타일 */
export function usageTotals(report: AdminUsageReport) {
  const t = { members: report.members.length, active: 0, runs: 0, questions: 0, quizzes: 0, views: 0, costUsd: 0 };
  for (const m of report.members) {
    if (m.activeDays > 0) t.active += 1;
    t.runs += runTotal(m);
    t.questions += m.questions;
    t.quizzes += m.quizzes;
    t.views += m.views;
    t.costUsd += m.costUsd;
  }
  return t;
}

/** 날짜별로 활동이 한 번이라도 있던 회원 수 (길이는 기간의 날 수) */
export function dailyActiveMembers(report: AdminUsageReport): number[] {
  return Array.from({ length: report.days }, (_, i) => report.members.reduce((n, m) => n + ((m.daily[i] ?? 0) > 0 ? 1 : 0), 0));
}

export interface FeatureTotal { feature: string; runs: number; members: number }

/** 기능별로 마친 AI 작업 수와 그 기능을 쓴 회원 수. 많이 쓴 순서 */
export function featureTotals(report: AdminUsageReport): FeatureTotal[] {
  const by = new Map<string, FeatureTotal>();
  for (const m of report.members) {
    for (const [feature, runs] of Object.entries(m.runs)) {
      const row = by.get(feature) ?? { feature, runs: 0, members: 0 };
      row.runs += runs;
      row.members += 1;
      by.set(feature, row);
    }
  }
  return [...by.values()].sort((a, b) => b.runs - a.runs || b.members - a.members || a.feature.localeCompare(b.feature));
}

/** 하루 활동 수 → 칸의 진하기 단계. 기간·회원과 무관한 고정 기준이라 서로 비교할 수 있다 */
export const LEVEL_STARTS = [1, 3, 6, 11] as const;
export function activityLevel(actions: number): 0 | 1 | 2 | 3 | 4 {
  if (actions >= 11) return 4;
  if (actions >= 6) return 3;
  if (actions >= 3) return 2;
  return actions >= 1 ? 1 : 0;
}

export type UsageSortKey = 'email' | 'activeDays' | 'runs' | 'questions' | 'quizzes' | 'views' | 'costUsd' | 'lastActiveAt';
export interface UsageSort { key: UsageSortKey; desc: boolean }

const sortValue: Record<Exclude<UsageSortKey, 'email' | 'lastActiveAt'>, (m: MemberUsage) => number> = {
  activeDays: (m) => m.activeDays,
  runs: runTotal,
  questions: (m) => m.questions,
  quizzes: (m) => m.quizzes,
  views: (m) => m.views,
  costUsd: (m) => m.costUsd,
};

const actions = (m: MemberUsage) => m.daily.reduce((sum, n) => sum + n, 0);

/** 표 정렬. 값이 같으면 활동한 날 → 활동 수 → 이메일 순서로 정해 눌러도 줄이 뒤섞이지 않게 한다 */
export function sortMembers(members: readonly MemberUsage[], sort: UsageSort): MemberUsage[] {
  const dir = sort.desc ? -1 : 1;
  const tie = (a: MemberUsage, b: MemberUsage) => b.activeDays - a.activeDays || actions(b) - actions(a) || a.email.localeCompare(b.email);
  return [...members].sort((a, b) => {
    let diff: number;
    if (sort.key === 'email') diff = a.email.localeCompare(b.email);
    // 활동 기록이 없는 회원은 방향과 관계없이 아래에 둔다
    else if (sort.key === 'lastActiveAt') {
      if (!a.lastActiveAt || !b.lastActiveAt) return a.lastActiveAt ? -1 : b.lastActiveAt ? 1 : tie(a, b);
      diff = Date.parse(a.lastActiveAt) - Date.parse(b.lastActiveAt);
    } else diff = sortValue[sort.key](a) - sortValue[sort.key](b);
    return diff * dir || tie(a, b);
  });
}

/** 세로축: 0부터 눈금 3~4개로 끝나는 깔끔한 최댓값 (사람 수·횟수라 정수 눈금) */
export function countAxis(max: number): { top: number; ticks: number[] } {
  if (max <= 4) {
    const top = Math.max(1, Math.ceil(max));
    return { top, ticks: Array.from({ length: top + 1 }, (_, i) => i) };
  }
  const rough = max / 3;
  const pow = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((k) => k * pow).find((s) => s >= rough) ?? 10 * pow;
  const top = Math.ceil(max / step) * step;
  return { top, ticks: Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step) };
}

/** 가로축에 날짜를 적을 칸. 마지막 날에서 거꾸로 일정한 간격으로 고른다 */
export function dateTicks(days: number): number[] {
  const step = days <= 10 ? 1 : days <= 31 ? 7 : 14;
  const ticks: number[] = [];
  for (let i = days - 1; i >= 0; i -= step) ticks.unshift(i);
  return ticks;
}

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];
const parts = (date: string) => date.split('-').map(Number) as [number, number, number];

/** YYYY-MM-DD → 11/3 (축 눈금) */
export function shortDay(date: string): string {
  const [, m, d] = parts(date);
  return `${m}/${d}`;
}

/** YYYY-MM-DD → 11월 3일 (화). 달력 날짜 그대로라 보는 사람의 시간대와 무관하다 */
export function longDay(date: string): string {
  const [y, m, d] = parts(date);
  return `${m}월 ${d}일 (${WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]})`;
}

/** AI 요금 (달러). 1센트보다 작은 값을 0으로 보이지 않게 한다 */
export function usd(value: number): string {
  if (value <= 0) return '$0';
  if (value < 0.01) return '<$0.01';
  return `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
