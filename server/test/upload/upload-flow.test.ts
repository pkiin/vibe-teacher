import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Account, AuthMeResponse, BuiltSummary, NormalizedSession, Project, RepoFileView, SessionSummary, SourceStatus, UploadFileResult, UploadStatusResponse } from '@vibe-teacher/shared';
import { allAdapters } from '../../src/adapters/registry';
import { AnalysisService } from '../../src/analyzers/index';
import { createApp } from '../../src/app';
import { AuthService, type AuthUser } from '../../src/auth/service';
import { ConfigStore, resolvePaths } from '../../src/config/store';
import { SessionIndex } from '../../src/index/session-index';
import { EnrichService } from '../../src/llm/service';
import { uploadAccountId, uploadOwnerKey } from '../../src/upload/owner';
import { UploadStore } from '../../src/upload/store';
import { createWikiServices } from '../../src/wiki/service';
import { zipOf } from '../../../shared/test/zip-helper';
import { pax, tarGz } from './tar-helper';

const here = path.dirname(fileURLToPath(import.meta.url));
const FIX = path.resolve(here, '../fixtures');
const MB = 1024 * 1024;
const auth = { authorization: 'Bearer secret' };

/** Windows 에서 만든 합성 Claude Code 기록 */
const WIN_ROOT = 'C:\\Users\\tester\\winapp';
const winLine = (extra: Record<string, unknown>) => JSON.stringify({ uuid: 'u', parentUuid: null, sessionId: 'win-1', timestamp: '2026-09-02T10:00:00.000Z', cwd: WIN_ROOT, version: '2.1.260', isSidechain: false, ...extra });
const WIN_SESSION = [
  winLine({ type: 'user', message: { role: 'user', content: '윈도우에서 앱 만들어줘' } }),
  winLine({ type: 'assistant', message: { id: 'm1', model: 'claude-opus-5', role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Write', input: { file_path: `${WIN_ROOT}\\src\\app.ts`, content: 'export {}' } }] } }),
  winLine({ type: 'user', message: { role: 'user', content: [{ tool_use_id: 't1', type: 'tool_result', content: 'File created successfully', is_error: false }] }, toolUseResult: { type: 'create', filePath: `${WIN_ROOT}\\src\\app.ts` } }),
  winLine({ type: 'assistant', message: { id: 'm2', model: 'claude-opus-5', role: 'assistant', content: [{ type: 'tool_use', id: 't2', name: 'Edit', input: { file_path: 'C:/Users/tester/winapp/README.md', old_string: 'a', new_string: 'b' } }] } }),
  winLine({ type: 'user', message: { role: 'user', content: [{ tool_use_id: 't2', type: 'tool_result', content: 'edited', is_error: false }] }, toolUseResult: { filePath: 'C:/Users/tester/winapp/README.md', oldString: 'a', newString: 'b' } }),
].join('\n') + '\n';

function setup(limits: { maxFileMb?: number; maxTotalMb?: number; maxRepoMb?: number } = {}) {
  let tmp = '';
  let app!: ReturnType<typeof createApp>;
  let index!: SessionIndex;
  let uploads!: UploadStore;
  let authService!: AuthService;
  let store!: ConfigStore;
  /** 저장소 압축 파일 요청을 대신 받는다 (실제 네트워크를 쓰지 않는다) */
  const net: { fetch: typeof fetch } = { fetch: (async () => new Response('unset', { status: 500 })) as typeof fetch };
  const init = async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'vt-upload-'));
    const paths = resolvePaths(path.join(tmp, 'state'));
    store = new ConfigStore(paths);
    await store.load();
    await store.update((c) => { c.uploads = { ...c.uploads, ...limits }; });
    uploads = new UploadStore(paths.home, () => {
      const u = store.get().uploads;
      return { enabled: u.enabled, maxFileBytes: u.maxFileMb * MB, maxTotalBytes: u.maxTotalMb * MB, maxRepoBytes: u.maxRepoMb * MB };
    });
    index = new SessionIndex({ adapters: allAdapters(), store, cacheDir: paths.indexCacheDir, hiddenRoot: paths.home, currentHome: path.join(tmp, 'empty-home'), env: {}, uploads });
    const enrich = new EnrichService({ store, paths, providerOverride: null });
    authService = new AuthService({ store, paths, index, serviceUser: 'svc', bearerToken: 'secret', isLoopback: false });
    app = createApp({ deps: { store, index, paths, analysis: new AnalysisService('/home/server-user'), enrich, auth: authService, ...createWikiServices(paths.home, store, () => enrich.resolveProvider()), uploads, repoFetch: ((input, init) => net.fetch(input, init)) as typeof fetch, version: 'test' }, quiet: true });
  };
  const put = (rel: string, body: string | Buffer, headers: Record<string, string> = { 'content-type': 'application/octet-stream' }) =>
    app.request(`/api/uploads/files?path=${encodeURIComponent(rel)}`, { method: 'POST', headers: { ...auth, ...headers }, body: typeof body === 'string' ? body : new Uint8Array(body) });
  const putFixture = async (rel: string, fixture: string) => (await (await put(rel, await fs.readFile(path.join(FIX, fixture)))).json()) as UploadFileResult;
  const json = async <T>(p: string, init: RequestInit = {}) => (await (await app.request(p, { ...init, headers: { ...auth, ...(init.headers ?? {}) } })).json()) as T;
  const refresh = () => app.request('/api/uploads/refresh', { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: '{}' });
  return { init, put, putFixture, json, refresh, net, get tmp() { return tmp; }, get app() { return app; }, get index() { return index; }, get uploads() { return uploads; }, get auth() { return authService; }, get store() { return store; } };
}

const OWN = uploadAccountId('user:svc');

describe('uploading conversation logs through the HTTP app', () => {
  const t = setup();
  beforeAll(t.init);

  it('reports the upload status before anything is uploaded', async () => {
    const status = await t.json<UploadStatusResponse>('/api/uploads');
    expect(status).toMatchObject({ enabled: true, accountId: OWN, usedBytes: 0, fileCount: 0, limits: { maxFileBytes: 64 * MB, maxTotalBytes: 500 * MB } });
    expect((await t.json<AuthMeResponse>('/api/auth/me')).canUpload).toBe(true);
    expect(await t.json<Account[]>('/api/accounts')).toEqual(expect.not.arrayContaining([expect.objectContaining({ kind: 'upload' })]));
  });

  it('accepts only raw file bodies and only known formats', async () => {
    expect((await t.put('a/sess.jsonl', 'x', { 'content-type': 'text/plain' })).status).toBe(415);
    expect((await t.put('a/sess.jsonl', '{}', { 'content-type': 'application/json' })).status).toBe(415);
    expect((await t.app.request('/api/uploads/files?path=a.jsonl', { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: 'x' })).status).toBe(401);
    expect(await (await t.put('notes/history.jsonl', '{"display":"hi"}\n')).json()).toMatchObject({ status: 'skipped' });
    expect(await (await t.put('../../outside.jsonl', '{"sessionId":"s","uuid":"u","type":"user"}\n')).json()).toMatchObject({ status: 'skipped' });
    expect((await t.app.request('/api/uploads/files', { method: 'POST', headers: { ...auth, 'content-type': 'application/octet-stream' }, body: 'x' })).status).toBe(422);
    expect((await t.json<UploadStatusResponse>('/api/uploads')).fileCount).toBe(0);
  });

  it('stores each tool in the layout its adapter reads and lists the sessions after a refresh', async () => {
    expect(await t.putFixture('projects/-home-tester-myapp/sess-1.jsonl', 'claude/sess-1.jsonl')).toMatchObject({ status: 'stored', provider: 'claude-code', kind: 'session', replaced: false });
    expect(await t.putFixture('projects/-home-tester-myapp/sess-1/subagents/agent-agentx.jsonl', 'claude/sess-1/subagents/agent-agentx.jsonl')).toMatchObject({ status: 'stored', kind: 'extra' });
    expect(await t.putFixture('projects/-home-tester-myapp/sess-1/subagents/agent-agentx.meta.json', 'claude/sess-1/subagents/agent-agentx.meta.json')).toMatchObject({ status: 'stored', kind: 'extra' });
    expect(await t.putFixture('sessions/2026/09/01/rollout-2026-09-01T11-00-00-cx-1.jsonl', 'codex/sessions/2026/09/01/rollout-2026-09-01T11-00-00-cx-1.jsonl')).toMatchObject({ status: 'stored', provider: 'codex' });
    expect(await t.putFixture('session-state/abc-123/events.jsonl', 'copilot-cli/session-state/abc-123/events.jsonl')).toMatchObject({ status: 'stored', provider: 'copilot-cli' });
    expect(await t.putFixture('workspaceStorage/ws1/chatSessions/vs-1.json', 'copilot-vscode/ws1/chatSessions/vs-1.json')).toMatchObject({ status: 'stored', provider: 'copilot-vscode' });
    expect(await t.putFixture('workspaceStorage/ws1/workspace.json', 'copilot-vscode/ws1/workspace.json')).toMatchObject({ status: 'stored', kind: 'extra' });
    expect(await (await t.put('projects/C--Users-tester-winapp/win-1.jsonl', WIN_SESSION)).json()).toMatchObject({ status: 'stored', provider: 'claude-code' });
    // 같은 파일을 다시 올리면 바꿔 넣는다
    expect(await t.putFixture('projects/-home-tester-myapp/sess-1.jsonl', 'claude/sess-1.jsonl')).toMatchObject({ status: 'stored', replaced: true });

    const refreshed = await t.refresh();
    expect(refreshed.status).toBe(200);
    expect(await refreshed.json()).toEqual({ accountId: OWN, sessions: 5, projects: 5 });

    const accounts = await t.json<Account[]>('/api/accounts');
    const mine = accounts.find((a) => a.id === OWN)!;
    expect(mine).toMatchObject({ kind: 'upload', homePath: '', username: '올린 기록 (svc)', readable: 'ok', sessionCount: 5 });
    const sources = await t.json<SourceStatus[]>(`/api/sources?account=${OWN}`);
    expect(sources.map((s) => s.kind)).toEqual(['upload', 'upload', 'upload', 'upload']);
    expect((await t.app.request(`/api/sources/${sources[0]!.id}`, { method: 'PATCH', headers: { ...auth, 'content-type': 'application/json' }, body: '{"enabled":false}' })).status).toBe(400);

    const projects = await t.json<Project[]>(`/api/accounts/${OWN}/projects`);
    expect(projects.map((p) => p.rootPath).sort()).toEqual(['/home/tester/goapp', '/home/tester/myapp', '/home/tester/pyapp', '/home/tester/webapp', WIN_ROOT]);
    expect(projects.every((p) => p.origin === 'upload' && p.exists === false && !p.repo)).toBe(true);
    expect(projects.find((p) => p.rootPath === WIN_ROOT)?.name).toBe('winapp');

    const status = await t.json<UploadStatusResponse>('/api/uploads');
    expect(status.fileCount).toBe(8);
    // 앱 저장소 밖에는 아무것도 쓰지 않았다
    expect((await fs.readdir(t.tmp)).sort()).toEqual(['state']);
    if (process.platform !== 'win32') expect((await fs.stat(path.join(t.tmp, 'state', 'uploads'))).mode & 0o077).toBe(0);
  });

  it('reads an uploaded session like a local one, including its subagent', async () => {
    const projects = await t.json<Project[]>(`/api/accounts/${OWN}/projects`);
    const project = projects.find((p) => p.rootPath === '/home/tester/myapp')!;
    const [summary] = await t.json<SessionSummary[]>(`/api/projects/${project.id}/sessions`);
    expect(summary).toMatchObject({ uploaded: true, sessionId: 'sess-1', isLive: false, provider: 'claude-code' });
    expect(summary!.counts.subagents).toBe(1);
    const session = await t.json<NormalizedSession>(`/api/sessions/${summary!.key}`);
    expect(session.messages.some((m) => m.meta?.subagentId === 'agentx')).toBe(true);
    const built = await t.json<BuiltSummary>(`/api/sessions/${summary!.key}/built`);
    expect(built.filesCreated.map((f) => f.relPath)).toContain('web/src/App.tsx');
    // 올린 기록의 ~ 를 서버의 홈 경로로 풀지 않는다
    expect(JSON.stringify(built)).not.toContain('/home/server-user');
  });

  it('understands Windows paths recorded on another computer', async () => {
    const project = (await t.json<Project[]>(`/api/accounts/${OWN}/projects`)).find((p) => p.rootPath === WIN_ROOT)!;
    const [summary] = await t.json<SessionSummary[]>(`/api/projects/${project.id}/sessions`);
    const built = await t.json<BuiltSummary>(`/api/sessions/${summary!.key}/built`);
    expect(built.filesCreated.map((f) => f.relPath)).toEqual(['src/app.ts']);
    expect(built.filesModified.map((f) => f.relPath)).toEqual(['README.md']);
    expect(built.filesCreated[0]?.language).toBe('TypeScript');
    // 프로젝트 id 는 서버의 작업 폴더와 관계없이 기록에 남은 경로로만 정한다
    const cwd = process.cwd();
    process.chdir(os.tmpdir());
    try {
      await t.index.rescan();
      expect(t.index.getProject(project.id)?.rootPath).toBe(WIN_ROOT);
    } finally {
      process.chdir(cwd);
    }
  });

  it('never reads the server folder named in an uploaded log', async () => {
    // 올린 기록이 서버에 실제로 있는 폴더를 작업 폴더라고 주장해도 그 폴더를 읽지 않는다
    const victim = path.join(t.tmp, 'victim-project');
    await fs.mkdir(victim, { recursive: true });
    await fs.writeFile(path.join(victim, 'README.md'), '# 서버에만 있는 글\n');
    await fs.writeFile(path.join(victim, 'package.json'), '{"name":"victim"}');
    const line = JSON.stringify({ uuid: 'u', parentUuid: null, sessionId: 'evil-1', timestamp: '2026-09-03T10:00:00.000Z', cwd: victim, type: 'user', message: { role: 'user', content: '이 폴더 보여줘' } });
    expect(await (await t.put('projects/evil/evil-1.jsonl', `${line}\n`)).json()).toMatchObject({ status: 'stored' });
    await t.refresh();
    const project = (await t.json<Project[]>(`/api/accounts/${OWN}/projects`)).find((p) => p.rootPath === victim)!;
    expect(project).toMatchObject({ origin: 'upload', exists: false });
    expect(t.index.repoRoot(project).startsWith(path.join(t.tmp, 'state', 'uploads') + path.sep)).toBe(true);
    expect((await t.app.request(`/api/projects/${project.id}/repo-wiki/source?path=README.md`, { headers: auth })).status).toBe(404);
    const wiki = await t.app.request(`/api/projects/${project.id}/repo-wiki/build`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: '{}' });
    expect(JSON.stringify(await wiki.json())).not.toContain('서버에만 있는 글');
    expect(JSON.stringify(await t.json(`/api/projects/${project.id}/repo-wiki`))).not.toContain('victim"');
  });

  it('links a public repository by address and reads code only from the fetched copy', async () => {
    const project = (await t.json<Project[]>(`/api/accounts/${OWN}/projects`)).find((p) => p.rootPath === WIN_ROOT)!;
    const seen: string[] = [];
    let body = tarGz([
      { path: 'pax_global_header', type: 'g', data: pax({ comment: 'c'.repeat(40) }) },
      { path: 'winapp-main/README.md', data: '# 받아 온 저장소\n' },
      { path: 'winapp-main/src/app.ts', data: 'export const app = 1;\n' },
      { path: 'winapp-main/.env', data: 'TOKEN=never-written' },
      { path: 'winapp-main/../../../escape.md', data: 'escape' },
      { path: 'winapp-main/link.md', type: '2', link: '/etc/passwd' },
    ]);
    t.net.fetch = (async (input: Parameters<typeof fetch>[0]) => { seen.push(String(input)); return new Response(new Uint8Array(body)); }) as typeof fetch;
    const put = (url: string) => t.app.request(`/api/projects/${project.id}/repo-link`, { method: 'PUT', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ url }) });

    for (const bad of ['https://example.com/a/b', 'file:///etc/passwd', 'https://user:pw@github.com/a/b']) expect((await put(bad)).status, bad).toBe(422);
    expect(seen).toEqual([]);

    const res = await put('github.com/octo/winapp');
    expect(res.status).toBe(200);
    const linked = (await res.json()) as Project;
    expect(linked).toMatchObject({ exists: true, origin: 'upload', repo: { url: 'https://github.com/octo/winapp', host: 'github', head: 'c'.repeat(40), files: 2 } });
    expect(seen).toEqual(['https://codeload.github.com/octo/winapp/tar.gz/HEAD']);
    const tree = t.index.repoRoot(linked);
    expect((await fs.readdir(tree)).sort()).toEqual(['README.md', 'src']);
    expect(await fs.readdir(path.dirname(tree))).toEqual(['tree']);
    const view = await t.json<RepoFileView>(`/api/projects/${project.id}/repo-wiki/source?path=README.md`);
    expect(view.lines[0]).toBe('# 받아 온 저장소');
    expect((await t.app.request(`/api/projects/${project.id}/repo-wiki/source?path=.env`, { headers: auth })).status).toBe(404);

    // 다시 받기: 같은 주소에서 새 내용으로 바꾼다. 실패하면 받아 둔 것을 그대로 둔다
    body = tarGz([{ path: 'winapp-main/README.md', data: '# 두 번째\n' }]);
    const again = await t.app.request(`/api/projects/${project.id}/repo-link/refresh`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: '{}' });
    expect(((await again.json()) as Project).repo?.files).toBe(1);
    expect(await fs.readdir(tree)).toEqual(['README.md']);
    t.net.fetch = (async () => new Response('nope', { status: 404 })) as typeof fetch;
    const failed = await t.app.request(`/api/projects/${project.id}/repo-link/refresh`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: '{}' });
    expect(failed.status).toBe(422);
    expect(await fs.readFile(path.join(tree, 'README.md'), 'utf8')).toBe('# 두 번째\n');
    expect(await fs.readdir(path.dirname(tree))).toEqual(['tree']);

    // 서버에 있는 프로젝트처럼 보이게 하는 주소·남의 프로젝트에는 연결하지 못한다
    expect((await t.app.request('/api/projects/000000000000/repo-link', { method: 'PUT', headers: { ...auth, 'content-type': 'application/json' }, body: '{"url":"github.com/a/b"}' })).status).toBe(404);

    expect((await t.app.request(`/api/projects/${project.id}/repo-link`, { method: 'DELETE', headers: auth })).status).toBe(204);
    expect((await t.json<Project>(`/api/projects/${project.id}`)).exists).toBe(false);
    await expect(fs.stat(tree)).rejects.toThrow();
  });

  it('links a private repository with an access token that is used once and stored nowhere', async () => {
    // 합성 값: 형식만 맞춘 가짜 토큰
    const TOKEN = 'github_pat_SYNTHETIC0token0never0stored';
    const project = (await t.json<Project[]>(`/api/accounts/${OWN}/projects`)).find((p) => p.rootPath === WIN_ROOT)!;
    const calls: { url: string; auth: string | null }[] = [];
    let body = tarGz([{ path: 'octo-secret-abc/README.md', data: '# 비공개 저장소\n' }, { path: 'octo-secret-abc/src/app.ts', data: 'export const app = 2;\n' }]);
    // 실제 GitHub 처럼: 토큰이 맞으면 API 가 잠깐 쓰는 주소로 넘겨 주고, 없거나 틀리면 404·401 로 답한다
    t.net.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(String(input));
      const given = new Headers(init?.headers).get('authorization');
      calls.push({ url: String(input), auth: given });
      if (url.hostname === 'api.github.com') return given === `Bearer ${TOKEN}` ? new Response(null, { status: 302, headers: { location: 'https://codeload.github.com/octo/secret/legacy.tar.gz/refs/heads/main?token=TEMPORARY' } }) : new Response('{"message":"Bad credentials"}', { status: 401 });
      return url.searchParams.get('token') === 'TEMPORARY' ? new Response(new Uint8Array(body)) : new Response('not found', { status: 404 });
    }) as typeof fetch;
    const send = (method: string, suffix: string, payload: unknown) => t.app.request(`/api/projects/${project.id}/repo-link${suffix}`, { method, headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify(payload) });
    const message = async (res: Response) => ((await res.json()) as { error: { code: string; message: string } }).error;

    // 토큰 없이는 받지 못하고, 비공개 저장소일 수 있다고 알려 준다
    const without = await send('PUT', '', { url: 'https://github.com/octo/secret' });
    expect(without.status).toBe(422);
    expect((await message(without)).message).toContain('액세스 토큰');
    // 형식이 틀린 토큰은 호스트에 보내지 않고, 오류에 값을 되돌려 주지 않는다
    const before = calls.length;
    const malformed = await send('PUT', '', { url: 'https://github.com/octo/secret', token: 'bad token\r\nx-evil: 1' });
    expect(malformed.status).toBe(422);
    expect(JSON.stringify(await malformed.json())).not.toContain('x-evil');
    expect(calls.length).toBe(before);
    const wrong = await send('PUT', '', { url: 'https://github.com/octo/secret', token: 'github_pat_SYNTHETIC0wrong0token0value' });
    expect(wrong.status).toBe(422);
    expect((await message(wrong)).message).toContain('토큰이 맞지 않거나 만료');

    const res = await send('PUT', '', { url: 'https://github.com/octo/secret', token: `  ${TOKEN}  ` });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(TOKEN);
    const linked = JSON.parse(text) as Project;
    expect(linked.repo).toMatchObject({ url: 'https://github.com/octo/secret', host: 'github', files: 2, tokenUsed: true });
    expect(calls.slice(-2)).toEqual([
      { url: 'https://api.github.com/repos/octo/secret/tarball', auth: `Bearer ${TOKEN}` },
      { url: 'https://codeload.github.com/octo/secret/legacy.tar.gz/refs/heads/main?token=TEMPORARY', auth: null },
    ]);
    const view = await t.json<RepoFileView>(`/api/projects/${project.id}/repo-wiki/source?path=README.md`);
    expect(view.lines[0]).toBe('# 비공개 저장소');

    // 앱 저장소 어디에도 토큰과 잠깐 쓰는 주소가 남지 않는다 (연결 기록·받아 둔 코드·설정·캐시)
    const walk = async (dir: string): Promise<string[]> => (await Promise.all((await fs.readdir(dir, { withFileTypes: true })).map((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)])))).flat();
    const files = await walk(path.join(t.tmp, 'state'));
    expect(files.some((f) => f.endsWith('repos.json'))).toBe(true);
    for (const file of files) {
      const content = await fs.readFile(file, 'utf8');
      expect(content, file).not.toContain(TOKEN);
      expect(content, file).not.toContain('TEMPORARY');
    }
    expect(JSON.stringify(await t.json(`/api/projects/${project.id}`))).not.toContain(TOKEN);

    // 다시 받기: 토큰을 저장하지 않았으므로 다시 넣어야 하고, 넣지 않으면 호스트에 묻지 않는다
    const asked = calls.length;
    const noToken = await send('POST', '/refresh', {});
    expect(noToken.status).toBe(422);
    expect((await message(noToken)).code).toBe('repo_token_required');
    expect(calls.length).toBe(asked);
    body = tarGz([{ path: 'octo-secret-abc/README.md', data: '# 비공개 저장소 두 번째\n' }]);
    const again = await send('POST', '/refresh', { token: TOKEN });
    expect(again.status).toBe(200);
    expect(((await again.json()) as Project).repo).toMatchObject({ files: 1, tokenUsed: true });

    // 같은 프로젝트를 공개 저장소로 다시 연결하면 토큰 표시가 사라진다
    t.net.fetch = (async () => new Response(new Uint8Array(body))) as typeof fetch;
    const open = (await (await send('PUT', '', { url: 'https://github.com/octo/open', token: '' })).json()) as Project;
    expect(open.repo?.tokenUsed).toBeUndefined();
    expect((await send('POST', '/refresh', {})).status).toBe(200);
    expect((await t.app.request(`/api/projects/${project.id}/repo-link`, { method: 'DELETE', headers: auth })).status).toBe(204);
  });

  it('takes the code as a zip file instead of an address and reads only the unpacked copy', async () => {
    const project = (await t.json<Project[]>(`/api/accounts/${OWN}/projects`)).find((p) => p.rootPath === WIN_ROOT)!;
    const send = (zip: Buffer, name = 'winapp-main.zip', headers: Record<string, string> = { 'content-type': 'application/octet-stream' }) =>
      t.app.request(`/api/projects/${project.id}/repo-archive?name=${encodeURIComponent(name)}`, { method: 'PUT', headers: { ...auth, ...headers }, body: new Uint8Array(zip) });
    const code = zipOf([
      { path: 'winapp-main/README.md', data: '# zip 으로 올린 저장소\n' },
      { path: 'winapp-main/src/app.ts', data: 'export const app = 3;\n' },
      { path: 'winapp-main/.env', data: 'TOKEN=never-written' },
      { path: 'winapp-main/../../../escape.md', data: 'escape' },
      { path: 'winapp-main/link.md', data: '/etc/passwd', unixMode: 0o120777, store: true },
      { path: '__MACOSX/winapp-main/._README.md', data: 'x' },
    ]);
    expect((await t.json<UploadStatusResponse>('/api/uploads')).limits.maxRepoZipBytes).toBe(100 * MB);

    // 다른 사이트의 폼으로는 보낼 수 없고, 로그인 없이도 받지 않는다
    expect((await send(code, 'a.zip', { 'content-type': 'multipart/form-data' })).status).toBe(415);
    expect((await t.app.request(`/api/projects/${project.id}/repo-archive`, { method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body: new Uint8Array(code) })).status).toBe(401);
    // 서버에 있는 프로젝트처럼 보이는 id·없는 프로젝트에는 올리지 못한다
    expect((await t.app.request('/api/projects/000000000000/repo-archive', { method: 'PUT', headers: { ...auth, 'content-type': 'application/octet-stream' }, body: new Uint8Array(code) })).status).toBe(404);

    // 파일 이름은 보여 주기만 한다: 경로를 떼고, 파일 위치로 쓰지 않는다
    const res = await send(code, '../../evil/내 코드.zip');
    expect(res.status).toBe(200);
    const linked = (await res.json()) as Project;
    expect(linked).toMatchObject({ exists: true, origin: 'upload', repo: { archiveName: '내 코드.zip', files: 2, skipped: 3 } });
    expect(linked.repo?.url).toBeUndefined();
    const tree = t.index.repoRoot(linked);
    expect((await fs.readdir(tree)).sort()).toEqual(['README.md', 'src']);
    expect(await fs.readdir(path.dirname(tree))).toEqual(['tree']);
    const view = await t.json<RepoFileView>(`/api/projects/${project.id}/repo-wiki/source?path=README.md`);
    expect(view.lines[0]).toBe('# zip 으로 올린 저장소');
    expect((await t.app.request(`/api/projects/${project.id}/repo-wiki/source?path=.env`, { headers: auth })).status).toBe(404);
    // 받는 동안 쓴 임시 파일은 남기지 않는다
    expect(await fs.readdir(path.join(t.uploads.ownerDir('user:svc'), 'tmp'))).toEqual([]);

    // 주소가 없으므로 '다시 받기'는 할 수 없다. 바뀐 코드는 새 zip 으로 바꾼다
    const refresh = await t.app.request(`/api/projects/${project.id}/repo-link/refresh`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: '{}' });
    expect(refresh.status).toBe(409);
    expect(JSON.stringify(await refresh.json())).toContain('새 zip');

    // zip 이 아닌 파일·코드가 없는 zip 은 거절하고 받아 둔 것을 그대로 둔다
    for (const bad of [Buffer.from('<html>not a zip</html>'.repeat(30)), zipOf([{ path: 'r/.env', data: 'A=1' }])]) {
      const failed = await send(bad);
      expect(failed.status).toBe(422);
      expect(await failed.json()).toMatchObject({ error: { code: 'repo_fetch_failed' } });
    }
    expect(await fs.readFile(path.join(tree, 'README.md'), 'utf8')).toBe('# zip 으로 올린 저장소\n');
    expect(await fs.readdir(path.dirname(tree))).toEqual(['tree']);
    expect(await fs.readdir(path.join(t.uploads.ownerDir('user:svc'), 'tmp'))).toEqual([]);

    const second = (await (await send(zipOf([{ path: 'README.md', data: '# 두 번째 zip\n' }]), 'second.zip')).json()) as Project;
    expect(second.repo).toMatchObject({ archiveName: 'second.zip', files: 1 });
    expect(await fs.readdir(tree)).toEqual(['README.md']);

    // 주소로 다시 연결하면 zip 으로 올린 사본을 바꾸고, 그 반대도 된다
    t.net.fetch = (async () => new Response(new Uint8Array(tarGz([{ path: 'winapp-main/README.md', data: '# 주소로 받음\n' }])))) as typeof fetch;
    const byUrl = (await (await t.app.request(`/api/projects/${project.id}/repo-link`, { method: 'PUT', headers: { ...auth, 'content-type': 'application/json' }, body: '{"url":"github.com/octo/winapp"}' })).json()) as Project;
    expect(byUrl.repo).toMatchObject({ url: 'https://github.com/octo/winapp', host: 'github' });
    expect(byUrl.repo?.archiveName).toBeUndefined();
    const back = (await (await send(code)).json()) as Project;
    expect(back.repo?.url).toBeUndefined();
    expect(back.repo?.archiveName).toBe('winapp-main.zip');

    expect((await t.app.request(`/api/projects/${project.id}/repo-link`, { method: 'DELETE', headers: auth })).status).toBe(204);
    await expect(fs.stat(tree)).rejects.toThrow();
  });

  it('shows uploaded logs only to the person who uploaded them', async () => {
    const cloud = (userId: string, accountIds: string[] = [], approved = true): AuthUser => ({ username: `${userId}@example.test`, isAdmin: false, via: 'cookie', cloud: { userId, email: `${userId}@example.test`, accessToken: 't', approved, accountIds, localOwner: false } });
    const other = cloud('11111111-1111-4111-8111-111111111111');
    expect(uploadAccountId(uploadOwnerKey(other))).not.toBe(OWN);
    expect(t.auth.canAccessAccount(other, OWN)).toBe(false);
    // 관리자가 회원 표에 남의 올린 기록 계정을 연결해도 열리지 않는다
    expect(t.auth.canAccessAccount(cloud('22222222-2222-4222-8222-222222222222', [OWN]), OWN)).toBe(false);
    // Supabase 관리자도 다른 사람이 올린 기록은 보지 못한다
    expect(t.auth.canAccessAccount({ ...other, isAdmin: true }, OWN)).toBe(false);
    expect(t.auth.canAccessAccount({ username: 'bob', isAdmin: false, via: 'cookie' }, OWN)).toBe(false);
    expect(t.auth.canAccessAccount({ username: 'svc', isAdmin: false, via: 'cookie' }, OWN)).toBe(true);
    // 승인 전 회원은 공용 서버에 올리지 못한다
    expect(t.auth.canUpload(cloud('33333333-3333-4333-8333-333333333333', [], false))).toMatchObject({ ok: false });
    expect(t.auth.canUpload(other).ok).toBe(true);
    // 회원에게 연결할 OS 계정 목록에는 올린 기록 계정이 없다 (Supabase 가 아니면 400 이라 목록 자체를 확인)
    expect(t.index.getAccounts().filter((a) => a.kind !== 'upload').some((a) => a.id === OWN)).toBe(false);
  });

  it('lets the uploader delete one session or everything', async () => {
    const project = (await t.json<Project[]>(`/api/accounts/${OWN}/projects`)).find((p) => p.rootPath === '/home/tester/myapp')!;
    const [summary] = await t.json<SessionSummary[]>(`/api/projects/${project.id}/sessions`);
    expect((await t.app.request('/api/uploads/sessions/bm9wZQ', { method: 'DELETE', headers: auth })).status).toBe(404);
    expect((await t.app.request(`/api/uploads/sessions/${summary!.key}`, { method: 'DELETE', headers: auth })).status).toBe(204);
    expect((await t.app.request(`/api/projects/${project.id}`, { headers: auth })).status).toBe(404);
    // 하위 에이전트 기록도 함께 지운다
    await expect(fs.stat(path.join(path.dirname(summary!.filePath), 'sess-1'))).rejects.toThrow();
    const before = await t.json<UploadStatusResponse>('/api/uploads');
    expect(before.fileCount).toBe(6);

    expect((await t.app.request('/api/uploads', { method: 'DELETE', headers: auth })).status).toBe(204);
    expect((await t.json<Account[]>('/api/accounts')).some((a) => a.kind === 'upload')).toBe(false);
    expect(await t.json<UploadStatusResponse>('/api/uploads')).toMatchObject({ usedBytes: 0, fileCount: 0 });
    expect(await fs.readdir(path.join(t.tmp, 'state', 'uploads'))).toEqual([]);
  });
});

describe('upload limits and switch', () => {
  const t = setup({ maxFileMb: 0.001, maxTotalMb: 0.0015 });
  beforeAll(t.init);
  const line = (id: string, pad: number) => `${JSON.stringify({ uuid: 'u', parentUuid: null, sessionId: id, cwd: '/home/tester/q', type: 'user', message: { role: 'user', content: 'x'.repeat(pad) } })}\n`;

  it('skips files over the per-file limit and stops at the total quota', async () => {
    expect(await (await t.put('p/big.jsonl', line('big', 2000))).json()).toMatchObject({ status: 'skipped', reason: expect.stringContaining('너무 커요') });
    expect(await (await t.put('p/a.jsonl', line('a', 600))).json()).toMatchObject({ status: 'stored' });
    const over = await t.put('p/b.jsonl', line('b', 800));
    expect(over.status).toBe(413);
    expect(await over.json()).toMatchObject({ error: { code: 'upload_quota' } });
    // 같은 파일을 바꿔 넣는 것은 늘어난 만큼만 센다
    expect(await (await t.put('p/a.jsonl', line('a', 700))).json()).toMatchObject({ status: 'stored', replaced: true });
    const status = await t.json<UploadStatusResponse>('/api/uploads');
    expect(status.fileCount).toBe(1);
    expect(await fs.readdir(path.join(t.uploads.ownerDir('user:svc'), 'tmp'))).toEqual([]);
  });

  it('refuses a code zip over the size limit before unpacking it', async () => {
    await t.store.update((c) => { c.uploads.maxRepoMb = 0.01; });
    expect(await (await t.put('p/z.jsonl', line('z', 10))).json()).toMatchObject({ status: 'stored' });
    await t.refresh();
    const project = (await t.json<Project[]>(`/api/accounts/${OWN}/projects`))[0]!;
    expect((await t.json<UploadStatusResponse>('/api/uploads')).limits.maxRepoZipBytes).toBe(0.01 * MB);
    // 잘 줄지 않는 내용 40KB: 올릴 수 있는 크기(약 10KB)를 넘는다
    const noise = Buffer.from(Array.from({ length: 40_000 }, (_, i) => (i * 7919 + (i >> 3) * 104729) % 251));
    const big = await t.app.request(`/api/projects/${project.id}/repo-archive?name=big.zip`, { method: 'PUT', headers: { ...auth, 'content-type': 'application/octet-stream' }, body: new Uint8Array(zipOf([{ path: 'r/noise.bin', data: noise, store: true }])) });
    expect(big.status).toBe(413);
    expect(await big.json()).toMatchObject({ error: { code: 'repo_archive_too_large' } });
    expect((await t.json<Project>(`/api/projects/${project.id}`)).repo).toBeUndefined();
    expect(await fs.readdir(path.join(t.uploads.ownerDir('user:svc'), 'tmp'))).toEqual([]);
    const small = await t.app.request(`/api/projects/${project.id}/repo-archive?name=small.zip`, { method: 'PUT', headers: { ...auth, 'content-type': 'application/octet-stream' }, body: new Uint8Array(zipOf([{ path: 'r/a.ts', data: 'export {}' }])) });
    expect(small.status).toBe(200);
  });

  it('refuses new uploads when turned off but still lets people delete', async () => {
    await t.store.update((c) => { c.uploads.enabled = false; });
    const linkedProject = (await t.json<Project[]>(`/api/accounts/${OWN}/projects`))[0]!;
    expect((await t.app.request(`/api/projects/${linkedProject.id}/repo-archive?name=x.zip`, { method: 'PUT', headers: { ...auth, 'content-type': 'application/octet-stream' }, body: new Uint8Array(zipOf([{ path: 'r/a.ts', data: 'x' }])) })).status).toBe(403);
    expect(await t.json<UploadStatusResponse>('/api/uploads')).toMatchObject({ enabled: false });
    expect((await t.put('p/c.jsonl', line('c', 10))).status).toBe(403);
    expect((await t.refresh()).status).toBe(403);
    expect((await t.app.request('/api/uploads', { method: 'DELETE', headers: auth })).status).toBe(204);
  });
});
