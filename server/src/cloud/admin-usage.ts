import { z } from 'zod';
import { usageDates, type AdminUsageDays, type AdminUsageReport, type MemberUsage } from '@vibe-teacher/shared';
import { CloudError, type CloudClient } from './client';

const count = z.number().int().nonnegative();
const stamp = z.string().max(64).nullable();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const FEATURE = /^[a-z][a-z_]{0,39}$/;
/** 기능 이름은 회원이 쓴 글자에서 온다. 화면에 싣는 종류 수를 제한한다 */
const MAX_FEATURES = 40;

/** vt_admin_usage 가 돌려주는 모양. 형식이 다르면 화면에 넘기지 않는다 */
const RawMemberSchema = z.object({
  userId: z.string().max(64), email: z.string().max(320), approved: z.boolean(), isAdmin: z.boolean(),
  joinedAt: stamp, lastSignInAt: stamp, lastActiveAt: stamp,
  activeDays: count, perDay: z.record(z.string(), count), runs: z.record(z.string(), count), failedRuns: count,
  sessions: count, projects: count, questions: count, quizzes: count, views: count,
  aiCalls: count, tokens: count, costUsd: z.number().nonnegative(),
  savedSessions: count, savedRepoWikis: count, savedConcepts: count,
});
const RawReportSchema = z.object({
  from: day, to: day, days: z.number().int().min(1).max(366), timeZone: z.string().min(1).max(64), generatedAt: z.string().max(64),
  members: z.array(RawMemberSchema),
});

const SETUP_HINT = '사용 현황에 필요한 SQL 함수가 Supabase에 없습니다. 관리자가 npm run accounts:setup 을 실행하거나 supabase/migrations/202612010001_admin_usage.sql 을 SQL Editor에서 실행하세요';

/** 브라우저가 알려 준 시간대. 날짜를 나누는 데만 쓰며, 모르는 값이면 UTC 로 둔다 */
export function usageTimeZone(value: string | undefined): string {
  if (!value || !/^[A-Za-z0-9_+\-/]{1,64}$/.test(value)) return 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return value;
  } catch {
    return 'UTC';
  }
}

/** SQL 함수의 응답을 검사하고, 날짜별 활동을 기간 길이의 배열로 편다 */
export function toAdminUsageReport(raw: unknown): AdminUsageReport {
  const parsed = RawReportSchema.safeParse(raw);
  if (!parsed.success) throw new CloudError(502, 'usage_invalid', '사용 현황 응답을 읽지 못했습니다. 관리자 사용 현황 마이그레이션이 최신인지 확인하세요');
  const { members, ...range } = parsed.data;
  const dates = usageDates(range.from, range.days);
  return {
    ...range,
    members: members.map(({ perDay, runs, savedSessions, savedRepoWikis, savedConcepts, ...m }): MemberUsage => ({
      ...m,
      daily: dates.map((date) => perDay[date] ?? 0),
      runs: Object.fromEntries(Object.entries(runs).filter(([feature, n]) => FEATURE.test(feature) && n > 0).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, MAX_FEATURES)),
      saved: { sessions: savedSessions, repoWikis: savedRepoWikis, concepts: savedConcepts },
    })),
  };
}

/**
 * 관리자 본인 토큰으로 집계 함수를 부른다. 관리자 여부는 SQL 함수가 다시 검사하고,
 * 함수는 횟수·날짜만 돌려준다 (표의 RLS 는 그대로라 다른 회원의 행을 직접 읽지 못한다).
 */
export async function loadAdminUsage(client: CloudClient, days: AdminUsageDays, timeZone: string): Promise<AdminUsageReport> {
  let raw: unknown;
  try {
    raw = await client.rpc('vt_admin_usage', { period_days: days, time_zone: timeZone });
  } catch (err) {
    if (err instanceof CloudError && err.code === 'cloud_function_missing') throw new CloudError(503, 'usage_not_ready', SETUP_HINT);
    throw err;
  }
  return toAdminUsageReport(raw);
}
