/** 관리자 사용 현황에서 고를 수 있는 기간(일, 오늘 포함) */
export const ADMIN_USAGE_DAYS = [7, 30, 90] as const;
export type AdminUsageDays = (typeof ADMIN_USAGE_DAYS)[number];

/**
 * 회원 한 명의 사용 요약. 횟수와 날짜만 담는다.
 * 질문·답·문제·프롬프트·프로젝트 이름·세션 키·개념 이름·정답 여부는 넣지 않는다.
 */
export interface MemberUsage {
  userId: string;
  email: string;
  approved: boolean;
  isAdmin: boolean;
  joinedAt: string | null;
  lastSignInAt: string | null;
  /** 기간과 무관한 마지막 활동 시각 (AI 작업·AI 호출·학습 활동 중 가장 최근) */
  lastActiveAt: string | null;
  /** 기간 안에서 활동(AI 작업 또는 학습 활동)이 하루에 한 번이라도 있던 날 수 */
  activeDays: number;
  /** 날짜별 활동 수. from 부터 하루씩, 길이는 days */
  daily: number[];
  /** 끝까지 마친 AI 작업 수 (기능 이름 → 횟수) */
  runs: Record<string, number>;
  failedRuns: number;
  /** AI 작업을 돌린 서로 다른 세션·프로젝트 수 */
  sessions: number;
  projects: number;
  /** 도움 패널 질문 수 */
  questions: number;
  /** 답했거나 모르겠다고 한 연습 문제 수 */
  quizzes: number;
  /** 설명을 펼쳐 본 횟수 */
  views: number;
  aiCalls: number;
  tokens: number;
  costUsd: number;
  /** 지금까지 저장한 결과물 수 (기간과 무관) */
  saved: { sessions: number; repoWikis: number; concepts: number };
}

export interface AdminUsageReport {
  /** 기간의 첫날·마지막 날 (timeZone 기준 YYYY-MM-DD) */
  from: string;
  to: string;
  days: number;
  timeZone: string;
  generatedAt: string;
  members: MemberUsage[];
}

/** from(YYYY-MM-DD)부터 하루씩 days 개의 날짜. 달력 계산만 하며 시간대와 무관하다 */
export function usageDates(from: string, days: number): string[] {
  const [y = 1970, m = 1, d = 1] = from.split('-').map(Number);
  return Array.from({ length: days }, (_, i) => new Date(Date.UTC(y, m - 1, d + i)).toISOString().slice(0, 10));
}
