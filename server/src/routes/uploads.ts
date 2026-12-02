import { randomBytes } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { parseRepoUrl, RepoLinkRefreshRequestSchema, RepoLinkRequestSchema, type Project, type ProjectRepoLink, type RepoRef, type UploadStatusResponse } from '@vibe-teacher/shared';
import { uploadAccountId, uploadAccountLabel, uploadOwnerKey } from '../upload/owner';
import { fetchRepoArchive, RepoFetchError, type FetchedRepo } from '../upload/repo-fetch';
import { extractRepoZip, repoZipLimit } from '../upload/repo-zip';
import { UploadQuotaError, type UploadStore } from '../upload/store';
import { currentUser, HttpError, notFound, parseBody, requireJson, type AppDeps, type AppEnv } from './deps';

/**
 * 파일 본문은 application/octet-stream 으로만 받는다. 다른 사이트의 폼·단순 요청은 이 형식을 보낼 수 없고
 * (CORS preflight 가 필요한데 이 서버는 허용하지 않는다) 그래서 requireJson 과 같은 방식으로 CSRF 를 막는다.
 */
const requireOctetStream: MiddlewareHandler = async (c, next) => {
  if (!/^application\/octet-stream\b/i.test(c.req.header('content-type') ?? '')) throw new HttpError(415, 'unsupported_media_type', '파일 본문은 application/octet-stream 으로 보내야 합니다');
  return next();
};

function ownerOf(c: Context<AppEnv>) {
  const user = currentUser(c);
  const key = uploadOwnerKey(user);
  return { user, owner: { key, label: uploadAccountLabel(user) }, accountId: uploadAccountId(key) };
}

/** 올린 zip 파일의 이름은 보여 주기만 한다. 경로·제어 문자를 떼고 길이를 줄인다 (파일 위치로 쓰지 않는다) */
function archiveLabel(raw: string | undefined): string {
  const name = (raw ?? '').replace(/[\x00-\x1f\x7f]/g, '').split(/[\\/]/).pop()?.trim().slice(0, 120);
  return name || 'code.zip';
}

function storeOf(deps: AppDeps): UploadStore {
  if (!deps.uploads) throw new HttpError(404, 'not_found', '없는 API 경로입니다');
  return deps.uploads;
}

/** 새로 올리거나 저장소를 받아 오는 일은 승인·설정을 따른다. 지우는 일은 언제나 본인이 할 수 있다 */
function requireUpload(c: Context<AppEnv>, deps: AppDeps) {
  const uploads = storeOf(deps);
  const who = ownerOf(c);
  const gate = deps.auth.canUpload(who.user);
  if (!gate.ok) throw new HttpError(403, 'upload_unavailable', gate.reason ?? '기록을 올릴 수 없어요');
  return { uploads, ...who };
}

/** /api/uploads — 내 컴퓨터의 대화 기록 파일을 올리고 지운다 */
export function uploadsRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  app.get('/', async (c) => {
    const { user, owner, accountId } = ownerOf(c);
    const gate = deps.uploads ? deps.auth.canUpload(user) : { ok: false, reason: '이 서버에서는 기록 올리기를 쓰지 않아요' };
    const limits = deps.uploads?.limits();
    const usage = deps.uploads ? await deps.uploads.usage(owner.key) : { bytes: 0, files: 0 };
    const body: UploadStatusResponse = {
      enabled: gate.ok, ...(gate.ok ? {} : { reason: gate.reason }), accountId, usedBytes: usage.bytes, fileCount: usage.files,
      limits: { maxFileBytes: limits?.maxFileBytes ?? 0, maxTotalBytes: limits?.maxTotalBytes ?? 0, maxRepoZipBytes: limits ? repoZipLimit(limits.maxRepoBytes) : 0 },
    };
    return c.json(body);
  });

  app.post('/files', requireOctetStream, async (c) => {
    const { uploads, owner } = requireUpload(c, deps);
    const relative = c.req.query('path') ?? '';
    if (!relative || relative.length > 1000) throw new HttpError(422, 'invalid_query', '파일 경로를 확인해 주세요');
    const limits = uploads.limits();
    // 크기를 미리 알려 준 큰 파일은 받기 전에 건너뛴다 (알려 주지 않은 경우에도 받는 중에 상한에서 멈춘다)
    if (Number(c.req.header('content-length') ?? 0) > limits.maxFileBytes) return c.json({ status: 'skipped', reason: `파일이 너무 커요 (최대 ${Math.floor(limits.maxFileBytes / 1024 / 1024)}MB)` });
    const body = c.req.raw.body;
    if (!body) return c.json({ status: 'skipped', reason: '빈 파일이에요' });
    try {
      return c.json(await uploads.saveFile(owner, relative, body as unknown as AsyncIterable<Uint8Array>));
    } catch (err) {
      if (err instanceof UploadQuotaError) throw new HttpError(413, 'upload_quota', err.message);
      throw err;
    }
  });

  // 여러 파일을 올린 뒤 한 번 불러 목록에 반영한다 (파일마다 전체를 다시 읽지 않도록)
  app.post('/refresh', requireJson, async (c) => {
    const { accountId } = requireUpload(c, deps);
    await deps.index.rescan();
    const account = deps.index.getAccount(accountId);
    return c.json({ accountId, sessions: account?.sessionCount ?? 0, projects: account?.projectCount ?? 0 });
  });

  app.delete('/sessions/:key', async (c) => {
    const uploads = storeOf(deps);
    const { owner, accountId } = ownerOf(c);
    await deps.index.ensureFresh();
    const summary = deps.index.getSummary(c.req.param('key'));
    // 다른 사람의 기록·서버에 있는 기록은 존재 여부를 숨긴다
    if (!summary || !summary.uploaded || summary.accountId !== accountId) throw notFound('세션');
    if (!(await uploads.deleteSession(owner.key, summary.provider, summary.filePath))) throw notFound('세션');
    await deps.index.rescan();
    return c.body(null, 204);
  });

  app.delete('/', async (c) => {
    const uploads = storeOf(deps);
    await uploads.deleteAll(ownerOf(c).owner.key);
    await deps.index.rescan();
    return c.body(null, 204);
  });

  return app;
}

/**
 * /api/projects/:id/repo-link · repo-archive — 올린 기록 프로젝트에 코드를 붙인다.
 * 저장소 주소를 받아 압축 파일을 내려받거나(repo-link), 사용자가 올린 코드 zip 파일을 푼다(repo-archive).
 * 어느 쪽이든 서버에 풀어 둔 사본만 읽는다.
 * 비공개 저장소는 요청 본문으로 액세스 토큰을 함께 받는다. 토큰은 받아 오는 요청에만 쓰고
 * 저장소 연결 기록·응답·로그 어디에도 남기지 않는다 (다시 받을 때는 다시 받는다).
 */
export function repoLinkRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  const ownProject = async (c: Context<AppEnv>): Promise<Project> => {
    await deps.index.ensureFresh();
    const p = deps.index.getProject(c.req.param('id') ?? '');
    // 저장소 연결은 올린 본인만 한다 (모든 계정을 보는 관리자도 다른 사람 프로젝트에는 연결하지 않는다)
    if (!p || p.origin !== 'upload' || p.accountId !== ownerOf(c).accountId) throw notFound('프로젝트');
    return p;
  };

  /** 코드가 어디서 왔는지 (주소로 받았는지, zip 으로 올렸는지) */
  type CopySource = Pick<ProjectRepoLink, 'url' | 'host' | 'ref' | 'head' | 'tokenUsed' | 'archiveName'>;

  /**
   * 새 사본을 임시 폴더에 만든 뒤 통째로 바꾼다. 만들다 실패하면 받아 둔 것을 그대로 둔다.
   * fill 이 던진 RepoFetchError 는 사용자에게 보여 줄 사유이고, 그 밖의 오류는 failed 문구로 알린다.
   */
  const replaceTree = async (c: Context<AppEnv>, project: Project, failed: { status: 500 | 502; log: string; message: string }, fill: (tmp: string, uploads: UploadStore) => Promise<{ fetched: FetchedRepo; source: CopySource }>): Promise<Project> => {
    const { uploads, owner } = requireUpload(c, deps);
    const tree = deps.index.repoRoot(project);
    const suffix = randomBytes(6).toString('hex');
    const tmp = `${tree}.tmp-${suffix}`;
    await uploads.lock(`repo:${owner.key}`, async () => {
      try {
        await fsp.mkdir(tmp, { recursive: true, mode: 0o700 });
        const { fetched, source } = await fill(tmp, uploads);
        const old = `${tree}.old-${suffix}`;
        const hadTree = await fsp.rename(tree, old).then(() => true, () => false);
        await fsp.rename(tmp, tree);
        if (hadTree) await fsp.rm(old, { recursive: true, force: true });
        const saved: ProjectRepoLink = { ...source, fetchedAt: new Date().toISOString(), files: fetched.files, bytes: fetched.bytes, skipped: fetched.skipped };
        await uploads.setLink(owner.key, project.id, saved);
      } catch (err) {
        await fsp.rm(tmp, { recursive: true, force: true });
        if (err instanceof RepoFetchError) throw new HttpError(422, 'repo_fetch_failed', err.message);
        console.error(`[uploads] ${failed.log}: ${(err as Error).message}`);
        throw new HttpError(failed.status, 'repo_fetch_failed', failed.message);
      }
    });
    await deps.index.rescan();
    const updated = deps.index.getProject(project.id);
    if (!updated) throw notFound('프로젝트');
    return updated;
  };

  const link = (c: Context<AppEnv>, project: Project, repo: RepoRef, token: string | undefined): Promise<Project> =>
    replaceTree(c, project, { status: 502, log: `저장소를 받아 오지 못했습니다 (${repo.host})`, message: '저장소를 받아 오지 못했어요. 잠시 뒤 다시 시도해 주세요' }, async (tmp, uploads) => {
      const fetched = await fetchRepoArchive(repo, tmp, { limits: { maxTreeBytes: uploads.limits().maxRepoBytes }, ...(token ? { token } : {}), ...(deps.repoFetch ? { fetch: deps.repoFetch } : {}) });
      // 토큰 자체는 남기지 않고, 다시 받을 때 토큰이 필요하다는 사실만 남긴다
      return { fetched, source: { url: repo.url, host: repo.host, ...(fetched.ref ? { ref: fetched.ref } : {}), ...(fetched.head ? { head: fetched.head } : {}), ...(token ? { tokenUsed: true } : {}) } };
    });

  app.put('/:id/repo-link', requireJson, async (c) => {
    const project = await ownProject(c);
    const { url, token } = await parseBody(c, RepoLinkRequestSchema);
    const parsed = parseRepoUrl(url);
    if (!parsed.ok) throw new HttpError(422, 'invalid_repo_url', parsed.reason);
    return c.json(await link(c, project, parsed.repo, token));
  });

  // 같은 주소에서 최신 내용을 다시 받는다
  app.post('/:id/repo-link/refresh', requireJson, async (c) => {
    const project = await ownProject(c);
    const { token } = await parseBody(c, RepoLinkRefreshRequestSchema);
    if (project.repo && !project.repo.url) throw new HttpError(409, 'no_repo_link', 'zip 파일로 올린 코드예요. 바뀐 코드는 새 zip 파일로 올려 주세요');
    const parsed = project.repo?.url ? parseRepoUrl(project.repo.url) : null;
    if (!project.repo || !parsed?.ok) throw new HttpError(409, 'no_repo_link', '먼저 저장소 주소를 연결해 주세요');
    // 토큰은 저장하지 않으므로, 토큰으로 받은 저장소는 호스트에 묻기 전에 다시 넣어 달라고 알린다
    if (project.repo.tokenUsed && !token) throw new HttpError(422, 'repo_token_required', '액세스 토큰으로 받은 저장소예요. 토큰은 저장하지 않으니 다시 받을 때 토큰을 다시 넣어 주세요');
    return c.json(await link(c, project, { ...parsed.repo, refs: project.repo.ref ? [project.repo.ref] : [] }, token));
  });

  /**
   * 주소 대신 코드 zip 파일을 올린다 (GitHub 의 Download ZIP, 프로젝트 폴더를 압축한 파일).
   * 기록 파일처럼 application/octet-stream 본문으로만 받고, 임시 파일에 크기 상한까지 쓴 뒤 푼다.
   * 이미 있는 사본(주소로 받은 것 포함)은 새로 푼 것으로 통째로 바뀐다.
   */
  app.put('/:id/repo-archive', requireOctetStream, async (c) => {
    const project = await ownProject(c);
    const { uploads, owner } = requireUpload(c, deps);
    const max = repoZipLimit(uploads.limits().maxRepoBytes);
    const tooLarge = () => new HttpError(413, 'repo_archive_too_large', `zip 파일이 너무 커요 (최대 ${Math.floor(max / 1024 / 1024)}MB). node_modules·.git 폴더를 빼고 다시 압축해 주세요`);
    if (Number(c.req.header('content-length') ?? 0) > max) throw tooLarge();
    const body = c.req.raw.body;
    if (!body) throw new HttpError(422, 'invalid_body', 'zip 파일이 비어 있어요');
    const received = await uploads.receiveTemp(owner, body as unknown as AsyncIterable<Uint8Array>, max);
    if (!received) throw tooLarge();
    try {
      const archiveName = archiveLabel(c.req.query('name'));
      return c.json(await replaceTree(c, project, { status: 500, log: '올린 zip 파일을 풀지 못했습니다', message: 'zip 파일을 풀지 못했어요. 잠시 뒤 다시 시도해 주세요' }, async (tmp) => ({
        fetched: await extractRepoZip(received.path, tmp, { limits: { maxTreeBytes: uploads.limits().maxRepoBytes } }),
        source: { archiveName },
      })));
    } finally {
      await fsp.rm(received.path, { force: true });
    }
  });

  app.delete('/:id/repo-link', async (c) => {
    const project = await ownProject(c);
    const uploads = storeOf(deps);
    const { owner } = ownerOf(c);
    await uploads.lock(`repo:${owner.key}`, async () => {
      await fsp.rm(path.dirname(deps.index.repoRoot(project)), { recursive: true, force: true });
      await uploads.setLink(owner.key, project.id, null);
    });
    await deps.index.rescan();
    return c.body(null, 204);
  });

  return app;
}
