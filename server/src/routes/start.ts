import path from 'node:path';
import { Hono } from 'hono';
import { ADMIN_USAGE_DAYS, MemberUpdateSchema, OnboardingRequestSchema, type AdminUsageDays, type OnboardingProfile } from '@vibe-teacher/shared';
import { loadAdminUsage, usageTimeZone } from '../cloud/admin-usage';
import { learnerIdFor } from '../learner/service';
import { WikiStorage } from '../storage/store';
import { currentUser, HttpError, parseBody, requireAdmin, requireJson, type AppDeps, type AppEnv } from './deps';

export function startRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const storage = deps.storage ?? new WikiStorage(deps.paths.home);
  const file = (username: string) => path.join(storage.learnerDir(learnerIdFor(username)), 'onboarding.json');
  app.get('/onboarding', async (c) => c.json({ profile: await storage.readJson<OnboardingProfile>(file(currentUser(c).username)) }));
  app.put('/onboarding', requireJson, async (c) => {
    const body = await parseBody(c, OnboardingRequestSchema);
    const profile: OnboardingProfile = { ...body, updatedAt: new Date().toISOString() };
    await storage.lock(`onboarding:${currentUser(c).username}`, () => storage.writeJson(file(currentUser(c).username), profile));
    return c.json({ profile });
  });
  return app;
}

export function membersRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use('*', requireJson);
  const adminClient = (user: ReturnType<typeof currentUser>) => {
    if (!user.cloud || !deps.auth.cloud) throw new HttpError(400, 'bad_request', 'Supabase 로그인에서 사용하는 기능입니다');
    return deps.auth.cloud.client(user.cloud.accessToken);
  };
  app.get('/', async (c) => c.json(await adminClient(requireAdmin(c)).rpc('vt_list_members', {})));
  app.get('/accounts', async (c) => {
    adminClient(requireAdmin(c));
    await deps.index.ensureFresh();
    // 올린 기록 계정은 올린 본인만 본다. 회원에게 연결할 OS 계정 목록에 싣지 않는다
    return c.json(deps.index.getAccounts().filter((a) => a.kind !== 'upload'));
  });
  // 사용 현황: 회원별 활동 횟수와 날짜만 돌려준다. 내용(질문·답·프로젝트 이름)은 SQL 함수가 싣지 않는다
  app.get('/usage', async (c) => {
    const client = adminClient(requireAdmin(c));
    const days = Number(c.req.query('days') ?? 30);
    if (!(ADMIN_USAGE_DAYS as readonly number[]).includes(days)) throw new HttpError(422, 'invalid_query', `days 는 ${ADMIN_USAGE_DAYS.join('·')} 중 하나여야 합니다`);
    return c.json(await loadAdminUsage(client, days as AdminUsageDays, usageTimeZone(c.req.query('tz'))));
  });
  app.put('/', async (c) => {
    const client = adminClient(requireAdmin(c));
    const req = await parseBody(c, MemberUpdateSchema);
    await client.rpc('vt_update_member', { target_user: req.userId, allow_ai: req.approved, accounts: req.accountIds });
    return c.body(null, 204);
  });
  return app;
}
