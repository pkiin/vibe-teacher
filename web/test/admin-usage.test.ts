import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { usageDates, type AdminUsageReport, type MemberUsage } from '@vibe-teacher/shared';
import { UsageReportView, MemberDetail, MemberPicker } from '../src/pages/AdminUsagePage';
import { activityLevel, countAxis, dailyActiveMembers, dateTicks, featureTotals, filterMembers, longDay, NO_MEMBER_FILTER, readMemberFilter, shortDay, sortMembers, usageTotals, usd, writeMemberFilter } from '../src/lib/admin-usage';

/** 합성 회원 (실제 이메일·사용자 ID 아님) */
function member(email: string, over: Partial<MemberUsage> = {}): MemberUsage {
  return {
    userId: `id-${email}`, email, approved: true, isAdmin: false, joinedAt: '2026-11-01T00:00:00+00:00', lastSignInAt: null, lastActiveAt: null,
    activeDays: 0, daily: [0, 0, 0, 0, 0, 0, 0], runs: {}, failedRuns: 0, sessions: 0, projects: 0, questions: 0, quizzes: 0, views: 0,
    aiCalls: 0, tokens: 0, costUsd: 0, saved: { sessions: 0, repoWikis: 0, concepts: 0 }, ...over,
  };
}

const report: AdminUsageReport = {
  from: '2026-11-25', to: '2026-12-01', days: 7, timeZone: 'Asia/Seoul', generatedAt: '2026-12-01T03:00:00+00:00',
  members: [
    member('quiet@example.test', { approved: false }),
    member('busy@example.test', { activeDays: 3, daily: [4, 0, 0, 12, 0, 0, 1], runs: { session_wiki: 3, help_answer: 2 }, failedRuns: 1, sessions: 2, projects: 1, questions: 2, quizzes: 5, views: 4, aiCalls: 9, tokens: 12_345, costUsd: 0.5, lastActiveAt: '2026-12-01T01:00:00+00:00', saved: { sessions: 3, repoWikis: 1, concepts: 12 } }),
    member('steady@example.test', { isAdmin: true, activeDays: 2, daily: [1, 0, 0, 2, 0, 0, 0], runs: { session_wiki: 1, made_up_feature: 1, constructor: 1 }, questions: 1, costUsd: 0.004, lastActiveAt: '2026-11-28T01:00:00+00:00' }),
  ],
};

describe('관리자 사용 현황 집계', () => {
  it('타일 숫자, 날짜별 활동한 회원, 기능별 작업을 회원 목록에서 계산한다', () => {
    expect(usageTotals(report)).toEqual({ members: 3, active: 2, runs: 8, questions: 3, quizzes: 5, views: 4, costUsd: 0.504 });
    expect(dailyActiveMembers(report)).toEqual([2, 0, 0, 2, 0, 0, 1]);
    expect(featureTotals(report)).toEqual([
      { feature: 'session_wiki', runs: 4, members: 2 },
      { feature: 'help_answer', runs: 2, members: 1 },
      { feature: 'constructor', runs: 1, members: 1 },
      { feature: 'made_up_feature', runs: 1, members: 1 },
    ]);
  });

  it('활동 단계는 고정 기준이고, 축 눈금은 정수이며, 날짜는 달력 그대로 적는다', () => {
    expect([0, 1, 2, 3, 5, 6, 10, 11, 400].map(activityLevel)).toEqual([0, 1, 1, 2, 2, 3, 3, 4, 4]);
    expect(countAxis(0)).toEqual({ top: 1, ticks: [0, 1] });
    expect(countAxis(3)).toEqual({ top: 3, ticks: [0, 1, 2, 3] });
    expect(countAxis(7)).toEqual({ top: 10, ticks: [0, 5, 10] });
    expect(countAxis(23)).toEqual({ top: 30, ticks: [0, 10, 20, 30] });
    expect(countAxis(140)).toEqual({ top: 150, ticks: [0, 50, 100, 150] });
    expect(dateTicks(7)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(dateTicks(30)).toEqual([1, 8, 15, 22, 29]);
    expect(dateTicks(90).at(-1)).toBe(89);
    expect(usageDates('2026-11-29', 4)).toEqual(['2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02']);
    expect([shortDay('2026-12-01'), longDay('2026-12-01')]).toEqual(['12/1', '12월 1일 (화)']);
    expect([usd(0), usd(0.004), usd(0.5), usd(1234.5)]).toEqual(['$0', '<$0.01', '$0.50', '$1,234.50']);
  });

  it('고른 기준으로 줄을 세우고 활동 기록이 없는 회원은 마지막 활동 순서에서 아래에 둔다', () => {
    const emails = (key: Parameters<typeof sortMembers>[1]['key'], desc: boolean) => sortMembers(report.members, { key, desc }).map((m) => m.email.split('@')[0]);
    expect(emails('activeDays', true)).toEqual(['busy', 'steady', 'quiet']);
    expect(emails('activeDays', false)).toEqual(['quiet', 'steady', 'busy']);
    expect(emails('email', false)).toEqual(['busy', 'quiet', 'steady']);
    expect(emails('costUsd', true)).toEqual(['busy', 'steady', 'quiet']);
    expect(emails('lastActiveAt', true)).toEqual(['busy', 'steady', 'quiet']);
    expect(emails('lastActiveAt', false)).toEqual(['steady', 'busy', 'quiet']);
    // 값이 같은 줄은 활동한 날이 많은 회원이 먼저다
    expect(emails('views', false)).toEqual(['steady', 'quiet', 'busy']);
  });
});

describe('집계에 넣을 회원 고르기', () => {
  const emails = (filter: Parameters<typeof filterMembers>[1]) => filterMembers(report.members, filter).map((m) => m.email.split('@')[0]);

  it('관리자 제외와 회원별 빼기를 따로 적용하고 숫자는 남은 회원으로 다시 센다', () => {
    expect(emails(NO_MEMBER_FILTER)).toEqual(['quiet', 'busy', 'steady']);
    expect(emails({ hideAdmins: true, excluded: [] })).toEqual(['quiet', 'busy']);
    expect(emails({ hideAdmins: false, excluded: ['id-busy@example.test', 'id-gone@example.test'] })).toEqual(['quiet', 'steady']);
    expect(emails({ hideAdmins: true, excluded: ['id-quiet@example.test', 'id-busy@example.test'] })).toEqual([]);
    const withoutAdmin = { ...report, members: filterMembers(report.members, { hideAdmins: true, excluded: [] }) };
    expect(usageTotals(withoutAdmin)).toMatchObject({ members: 2, active: 1, runs: 5, questions: 2 });
    expect(dailyActiveMembers(withoutAdmin)).toEqual([1, 0, 0, 1, 0, 0, 1]);
  });

  it('고른 내용은 브라우저에 기억하고, 읽을 수 없거나 모양이 다르면 모두 넣은 상태로 시작한다', () => {
    const saved = new Map<string, string>();
    const storage = { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => void saved.set(key, value) };
    expect(readMemberFilter(storage)).toEqual(NO_MEMBER_FILTER);
    writeMemberFilter({ hideAdmins: true, excluded: ['id-a', 'id-b'] }, storage);
    expect(readMemberFilter(storage)).toEqual({ hideAdmins: true, excluded: ['id-a', 'id-b'] });
    const key = [...saved.keys()][0]!;
    saved.set(key, JSON.stringify({ hideAdmins: 'yes', excluded: ['id-a', 7, '', 'id-a', 'x'.repeat(65)] }));
    expect(readMemberFilter(storage)).toEqual({ hideAdmins: false, excluded: ['id-a'] });
    saved.set(key, '{깨진 값');
    expect(readMemberFilter(storage)).toEqual(NO_MEMBER_FILTER);
    const blocked = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
    expect(readMemberFilter(blocked)).toEqual(NO_MEMBER_FILTER);
    expect(() => writeMemberFilter({ hideAdmins: true, excluded: [] }, blocked)).not.toThrow();
  });

  it('고르기 패널은 뺀 회원의 체크를 끄고 관리자 제외로 빠진 회원은 따로 알린다', () => {
    const html = renderToStaticMarkup(createElement(MemberPicker, { members: report.members, filter: { hideAdmins: true, excluded: ['id-quiet@example.test'] }, onChange: () => {} }));
    const box = (email: string) => new RegExp(`<input type="checkbox"([^>]*)/><span>${email}</span>`).exec(html)?.[1] ?? 'missing';
    expect(box('busy@example.test')).toContain('checked');
    expect(box('quiet@example.test')).not.toContain('checked');
    expect(box('steady@example.test')).toContain('disabled');
    expect(box('steady@example.test')).not.toContain('checked');
    expect(html).toContain('관리자 제외로 빠짐');
    expect(html).toContain('모두 넣기');
    // 회원이 적으면 찾기 칸을 두지 않는다
    expect(html).not.toContain('type="search"');
  });

  it('거른 집계는 고른 회원 수를 알리고, 모두 빼면 다시 넣는 방법을 안내한다', () => {
    const some = renderToStaticMarkup(createElement(UsageReportView, { report: { ...report, members: report.members.slice(0, 2) }, total: 3 }));
    expect(some).toContain('고른 2명 중');
    expect(some).not.toContain('steady@example.test');
    const none = renderToStaticMarkup(createElement(UsageReportView, { report: { ...report, members: [] }, total: 3 }));
    expect(none).toContain('집계에 넣은 회원이 없습니다');
    expect(renderToStaticMarkup(createElement(UsageReportView, { report, total: 3 }))).toContain('전체 3명 중');
  });
});

describe('관리자 사용 현황 화면', () => {
  const html = renderToStaticMarkup(createElement(UsageReportView, { report }));

  it('숫자 타일과 두 차트, 표로 보기를 보여 준다', () => {
    expect(html).toContain('활동한 회원');
    expect(html).toContain('전체 3명 중');
    expect(html).toContain('$0.50');
    expect(html).toContain('날짜별 활동한 회원');
    expect(html).toContain('표로 보기');
    expect(html).toContain('11월 28일 (토)');
    // 기능 이름은 한국어로, 모르는 기능은 기타로 적는다
    expect(html).toContain('세션 분석 문서');
    expect(html).toContain('4회 · 2명');
    expect(html).toContain('기타');
    expect(html).not.toContain('made_up_feature');
    // 문구 표에 없는 이름(객체의 기본 속성 이름 포함)은 모두 기타다
    expect(html.match(/<span class="viz-rank-name">기타<\/span>/g)).toHaveLength(2);
    expect(html).not.toContain('native code');
    expect(html).not.toContain('undefined');
  });

  it('회원 줄은 활동한 날이 많은 순서이고 활동 띠는 단계와 설명을 함께 가진다', () => {
    expect(html.indexOf('busy@example.test')).toBeLessThan(html.indexOf('steady@example.test'));
    expect(html.indexOf('steady@example.test')).toBeLessThan(html.indexOf('quiet@example.test'));
    expect(html).toMatch(/aria-sort="descending"[^>]*>\s*<button[^>]*>활동한 날/);
    expect(html).toContain('aria-label="최근 7일 중 3일 활동"');
    expect(html).toContain('viz-level-4');
    expect(html).toContain('하루 11회 이상');
    expect(html).toContain('승인 대기');
    expect(html).toContain('aria-expanded="false"');
    // SSH 터널 서버는 승인이 자동이라 승인 대기를 보이지 않는다
    expect(renderToStaticMarkup(createElement(UsageReportView, { report, ssh: true }))).not.toContain('승인 대기');
  });

  it('자세히에는 기능별 횟수와 활동한 날짜를 글자로 적는다', () => {
    const busy = report.members[1]!;
    const detail = renderToStaticMarkup(createElement(MemberDetail, { member: busy, dates: usageDates(report.from, report.days) }));
    expect(detail).toContain('세션 분석 문서 3');
    expect(detail).toContain('호출 9회');
    expect(detail).toContain('끝내지 못한 작업 1회');
    expect(detail).toContain('세션 분석 3개 · 레포 위키 1개 · 접한 개념 12개');
    expect(detail).toContain('11월 25일 (수) 4회, 11월 28일 (토) 12회, 12월 1일 (화) 1회');
    // 빼기 버튼은 화면이 넘겨줄 때만 보인다
    expect(detail).not.toContain('이 회원을 집계에서 빼기');
    expect(renderToStaticMarkup(createElement(MemberDetail, { member: busy, dates: usageDates(report.from, report.days), onExclude: () => {} }))).toContain('이 회원을 집계에서 빼기');
  });

  it('활동이 없는 기간에도 표와 안내를 그린다', () => {
    const empty = renderToStaticMarkup(createElement(UsageReportView, { report: { ...report, members: [member('quiet@example.test')] } }));
    expect(empty).toContain('이 기간에는 활동 기록이 없어요.');
    expect(empty).toContain('이 기간에 마친 AI 작업이 없어요.');
    expect(empty).toContain('기록 없음');
  });
});
