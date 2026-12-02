import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { learnerIdFor } from '../learner/service';
import { FeatureAnalysisService } from '../repo/feature';
import { RepoWikiService } from '../repo/service';
import { UsageGuideService } from '../repo/usage';
import { repoFileView } from '../repo/source';
import { WikiStorage } from '../storage/store';
import { assertAccount, currentUser, HttpError, notFound, parseBody, requireJson, type AppDeps, type AppEnv } from './deps';

const TextSchema = z.object({ force: z.boolean().default(false) });

/** /api/projects/:id/repo-wiki — 저장소 단위 위키 (사용자 중심 / 기능·동작 중심). 문장은 읽는 사람 수준별 */
export function repoRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const storage = deps.storage ?? new WikiStorage(deps.paths.home, (id) => deps.index.getProjectIds(id));
  const service = new RepoWikiService({ storage, store: deps.store, index: deps.index, analysis: deps.analysis, wiki: deps.wiki, enrich: deps.enrich });
  const features = new FeatureAnalysisService({ storage, store: deps.store, index: deps.index, enrich: deps.enrich, repo: service });
  const usage = new UsageGuideService({ storage, store: deps.store, index: deps.index, enrich: deps.enrich, repo: service });

  const project = async (c: Context<AppEnv>) => {
    await deps.index.ensureFresh();
    const p = deps.index.getProject(c.req.param('id') ?? '');
    if (!p) throw notFound('프로젝트');
    assertAccount(c, deps, p.accountId, '프로젝트');
    return p;
  };
  const level = (c: Context<AppEnv>) => deps.prefs.level(learnerIdFor(currentUser(c).username));
  const allowed = (c: Context<AppEnv>) => deps.auth.canEnrich(currentUser(c));

  app.get('/:id/repo-wiki/source', async (c) => {
    const p = await project(c);
    const query = z.object({ path: z.string().min(1).max(1000), line: z.coerce.number().int().min(1).max(1_000_000).default(1) }).safeParse(c.req.query());
    if (!query.success) throw new HttpError(422, 'invalid_query', '파일 경로와 줄 번호를 확인해 주세요');
    const source = await repoFileView(deps.index.repoRoot(p), query.data.path, query.data.line);
    if (!source) throw notFound('근거 파일');
    c.header('Cache-Control', 'no-store');
    return c.json(source);
  });

  app.get('/:id/repo-wiki', async (c) => c.json(await service.get(await project(c), await level(c), allowed(c))));
  app.get('/:id/repo-wiki/ai/preview', async (c) => c.json(await service.preview(await project(c), await level(c), allowed(c))));
  app.post('/:id/repo-wiki/build', requireJson, async (c) => {
    const res = await service.build(await project(c), await level(c), allowed(c));
    return c.json(res, res.status === 'done' ? 200 : 202);
  });
  // 지금 판의 문장을 내 수준으로 쓴다 (화면이 GET 결과의 text.canGenerate 를 보고 자동으로 부른다)
  app.post('/:id/repo-wiki/text', requireJson, async (c) => {
    const p = await project(c);
    const { force } = await parseBody(c, TextSchema);
    const res = await service.writeText(p, await level(c), allowed(c), force);
    return c.json(res, res.status === 'done' ? 200 : 202);
  });

  const jobFor = async (c: Context<AppEnv>) => {
    const p = await project(c);
    const job = service.jobs.get(c.req.param('jobId') ?? '');
    if (!job || !job.sessionKey.startsWith(`repo:${p.id}:`)) throw notFound('작업');
    return job;
  };
  app.get('/:id/repo-wiki/jobs/:jobId', async (c) => c.json(await jobFor(c)));
  app.delete('/:id/repo-wiki/jobs/:jobId', async (c) => c.json(service.jobs.cancel((await jobFor(c)).id)));

  // 주요 기능별 페이지. GET 은 AI 를 부르지 않고, 자세한 분석은 POST 로만 시작한다
  app.get('/:id/repo-wiki/features', async (c) => c.json(await features.list(await project(c), await level(c))));
  app.get('/:id/repo-wiki/features/:featureId', async (c) => {
    const res = await features.get(await project(c), c.req.param('featureId'), await level(c), allowed(c));
    if (!res) throw notFound('주요 기능');
    return c.json(res);
  });
  app.get('/:id/repo-wiki/features/:featureId/preview', async (c) => c.json(await features.preview(await project(c), c.req.param('featureId'), await level(c), allowed(c))));
  app.post('/:id/repo-wiki/features/:featureId/analyze', requireJson, async (c) => {
    const p = await project(c);
    const featureId = c.req.param('featureId');
    const res = await features.analyze(p, featureId, await level(c), allowed(c));
    return c.json(res, 202);
  });
  const featureJob = async (c: Context<AppEnv>) => {
    const p = await project(c);
    const job = features.jobs.get(c.req.param('jobId') ?? '');
    if (!job || !job.sessionKey.startsWith(`feature:${p.id}:`)) throw notFound('작업');
    return job;
  };
  app.get('/:id/repo-wiki/feature-jobs/:jobId', async (c) => c.json(await featureJob(c)));
  app.delete('/:id/repo-wiki/feature-jobs/:jobId', async (c) => c.json(features.jobs.cancel((await featureJob(c)).id)));

  // 어떻게 사용하나요? (쓰는 사람 입장의 사용 방법). GET 은 저장한 것만 돌려주고, 분석은 POST 로만 시작한다
  app.get('/:id/repo-wiki/usage', async (c) => c.json(await usage.get(await project(c), await level(c), allowed(c))));
  app.get('/:id/repo-wiki/usage/preview', async (c) => c.json(await usage.preview(await project(c), await level(c), allowed(c))));
  app.post('/:id/repo-wiki/usage/analyze', requireJson, async (c) => c.json(await usage.analyze(await project(c), await level(c), allowed(c)), 202));
  const usageJob = async (c: Context<AppEnv>) => {
    const p = await project(c);
    const job = usage.jobs.get(c.req.param('jobId') ?? '');
    if (!job || !job.sessionKey.startsWith(`usage:${p.id}:`)) throw notFound('작업');
    return job;
  };
  app.get('/:id/repo-wiki/usage-jobs/:jobId', async (c) => c.json(await usageJob(c)));
  app.delete('/:id/repo-wiki/usage-jobs/:jobId', async (c) => c.json(usage.jobs.cancel((await usageJob(c)).id)));
  return app;
}
