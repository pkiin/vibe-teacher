import { describe, expect, it } from 'vitest';
import { loadAdminUsage, toAdminUsageReport, usageTimeZone } from '../src/cloud/admin-usage';
import { CloudClient, CloudError, type CloudConfig } from '../src/cloud/client';

const config: CloudConfig = { url: 'https://example.supabase.co', key: 'sb_publishable_test', deployment: 'shared', secure: true };

/** vt_admin_usage 가 돌려주는 모양의 합성 회원 */
function rawMember(over: Record<string, unknown> = {}) {
  return {
    userId: '11111111-1111-4111-8111-111111111111', email: 'alice@example.test', approved: true, isAdmin: false,
    joinedAt: '2026-11-01T00:00:00+00:00', lastSignInAt: null, lastActiveAt: null,
    activeDays: 0, perDay: {}, runs: {}, failedRuns: 0, sessions: 0, projects: 0, questions: 0, quizzes: 0, views: 0,
    aiCalls: 0, tokens: 0, costUsd: 0, savedSessions: 0, savedRepoWikis: 0, savedConcepts: 0, ...over,
  };
}
const rawReport = (members: unknown[], over: Record<string, unknown> = {}) => ({ from: '2026-11-29', to: '2026-12-02', days: 4, timeZone: 'Asia/Seoul', generatedAt: '2026-12-02T00:00:00+00:00', members, ...over });

describe('관리자 사용 현황 응답', () => {
  it('날짜별 활동을 달이 바뀌어도 기간 길이의 배열로 펴고 기간 밖 날짜는 버린다', () => {
    const report = toAdminUsageReport(rawReport([rawMember({ activeDays: 2, perDay: { '2026-11-30': 2, '2026-12-01': 5, '2026-10-01': 9 } })]));
    expect(report.members[0]!.daily).toEqual([0, 2, 5, 0]);
    expect(report).toMatchObject({ from: '2026-11-29', to: '2026-12-02', days: 4, timeZone: 'Asia/Seoul' });
    expect(report.members[0]).not.toHaveProperty('perDay');
  });

  it('기능 이름은 정해진 모양만 많이 쓴 순서로 싣고 종류 수를 제한한다', () => {
    const many = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`feature_${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}`, i + 1]));
    const runs = toAdminUsageReport(rawReport([rawMember({ runs: { ...many, '<script>': 99, _private: 99, session_wiki: 500, unused: 0 } })])).members[0]!.runs;
    expect(Object.keys(runs)).toHaveLength(40);
    expect(Object.keys(runs)[0]).toBe('session_wiki');
    expect(runs).not.toHaveProperty('<script>');
    expect(runs).not.toHaveProperty('_private');
    expect(runs).not.toHaveProperty('unused');
  });

  it('형식이 다른 응답은 내용을 싣지 않은 오류로 바꾼다', () => {
    for (const bad of [null, [], rawReport([rawMember({ questions: -1 })]), rawReport([rawMember({ costUsd: 'free' })]), rawReport([], { from: '어제' }), rawReport([rawMember({ email: undefined })])]) {
      expect(() => toAdminUsageReport(bad)).toThrowError(expect.objectContaining({ status: 502, code: 'usage_invalid' }) as CloudError);
    }
  });

  it('시간대는 브라우저가 알려 준 이름만 받고 나머지는 UTC 로 둔다', () => {
    expect(usageTimeZone('Asia/Seoul')).toBe('Asia/Seoul');
    expect(usageTimeZone('America/Argentina/Buenos_Aires')).toBe('America/Argentina/Buenos_Aires');
    for (const bad of [undefined, '', 'Nowhere/City', "UTC'; drop table vt_members; --", '../etc/passwd', 'a'.repeat(65)]) expect(usageTimeZone(bad)).toBe('UTC');
  });

  it('함수가 없으면 준비 방법을 안내하고 다른 실패는 그대로 전한다', async () => {
    const client = (status: number) => new CloudClient(config, 'admin-token', (async () => Response.json({ message: 'private-sql-detail' }, { status })) as typeof fetch);
    await expect(loadAdminUsage(client(404), 30, 'UTC')).rejects.toMatchObject({ status: 503, code: 'usage_not_ready', message: expect.stringContaining('accounts:setup') });
    await expect(loadAdminUsage(client(403), 30, 'UTC')).rejects.toMatchObject({ code: 'cloud_unauthorized' });
    await expect(loadAdminUsage(client(500), 30, 'UTC')).rejects.toMatchObject({ code: 'cloud_storage_error', message: expect.not.stringContaining('private-sql-detail') });
  });
});
