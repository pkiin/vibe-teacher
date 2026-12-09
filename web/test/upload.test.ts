import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import type { Account, AuthMeResponse, Project, UploadStatusResponse } from '@vibe-teacher/shared';
import { AccountCard } from '../src/components/AccountCard';
import { Layout } from '../src/components/Layout';
import { RepoLinkPanel } from '../src/components/RepoLinkPanel';
import { ko } from '../src/i18n/ko';
import { fmtBytes, planUpload, uploadGroup, type PickedFile } from '../src/lib/upload';
import { expandZips } from '../src/lib/zip';
import { zipOf } from '../../shared/test/zip-helper';
import { UploadLocations, UploadPage } from '../src/pages/UploadPage';
import { AccountsPage } from '../src/pages/AccountsPage';
import { ProjectsPage } from '../src/pages/ProjectsPage';

const MB = 1024 * 1024;
const state = vi.hoisted(() => ({ me: null as unknown as AuthMeResponse, status: null as unknown as UploadStatusResponse | null }));
vi.mock('../src/context/AuthContext', () => ({ useAuth: () => ({ me: state.me, refresh: async () => {}, logout: async () => {} }) }));
vi.mock('../src/hooks/useApi', () => ({ useApi: (path: string | null) => ({ data: path === '/api/uploads' ? state.status : path === '/api/accounts' ? [] : null, error: null, loading: false, reload: () => {} }) }));
vi.mock('../src/components/SettingsPopover', () => ({ SettingsPopover: () => null }));

const member = { mode: 'supabase', authenticated: true, deployment: 'shared', approved: true, reader: { readerLevel: 'non-dev', chosen: true } } as unknown as AuthMeResponse;
const status = (over: Partial<UploadStatusResponse> = {}): UploadStatusResponse => ({ enabled: true, accountId: 'acc-upload', usedBytes: 3 * MB, fileCount: 4, limits: { maxFileBytes: 64 * MB, maxTotalBytes: 500 * MB, maxRepoZipBytes: 100 * MB }, ...over });
const render = (node: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(MemoryRouter, null, node));
const f = (path: string, size = 100) => ({ path, size });

describe('고른 폴더에서 올릴 기록 추리기', () => {
  it('대화 기록만 남기고 관계없는 파일·빈 파일·너무 큰 파일을 뺀다', () => {
    const plan = planUpload([
      f('projects/-Users-me-app/s1.jsonl', 2000), f('projects/-Users-me-app/s1/subagents/agent-a.jsonl'), f('projects/-Users-me-app/s1/subagents/agent-a.meta.json'),
      f('projects/-Users-me-app/s1/subagents/agent-zz.meta.json'), f('projects/-Users-me-app/s1/tool-results/out.txt'), f('projects/-Users-me-app/empty.jsonl', 0),
      f('projects/-Users-me-other/s2.jsonl'), f('projects/-Users-me-other/huge.jsonl', 70 * MB), f('projects/-Users-me-app/s1.jsonl', 2000), f('.claude/settings.json'),
    ], 64 * MB);
    expect(plan.items.map((i) => i.path)).toEqual([
      'projects/-Users-me-app/s1.jsonl', 'projects/-Users-me-app/s1/subagents/agent-a.jsonl', 'projects/-Users-me-app/s1/subagents/agent-a.meta.json', 'projects/-Users-me-other/s2.jsonl',
    ]);
    expect(plan.groups).toEqual([{ name: 'projects/-Users-me-app', count: 3, bytes: 2200 }, { name: 'projects/-Users-me-other', count: 1, bytes: 100 }]);
    expect(plan.tooLarge).toBe(1);
    // 대화 기록이 아닌 것 2개, 빈 파일, 같은 경로, 짝이 없는 설명 파일
    expect(plan.ignored).toBe(5);
  });

  it('VS Code 는 대화가 있는 작업 공간의 workspace.json 만 함께 올린다', () => {
    const plan = planUpload([
      f('workspaceStorage/ws1/chatSessions/a.json'), f('workspaceStorage/ws1/workspace.json'), f('workspaceStorage/ws1/state.vscdb', 9 * MB),
      f('workspaceStorage/ws2/workspace.json'), f('workspaceStorage/ws1/chatSessions/shard.jsonl'), f('workspace.json'),
    ], 64 * MB);
    expect(plan.items.map((i) => `${i.kind}:${i.path}`)).toEqual(['chat:workspaceStorage/ws1/chatSessions/a.json', 'workspace:workspaceStorage/ws1/workspace.json']);
    expect(plan.groups).toEqual([{ name: 'workspaceStorage/ws1', count: 2, bytes: 200 }]);
  });

  it('폴더 이름과 크기를 읽기 쉽게 보여 준다', () => {
    expect(uploadGroup('session-state/abc/events.jsonl')).toBe('session-state');
    expect(uploadGroup('sessions/2026/09/01/rollout-x.jsonl')).toBe('09/01');
    expect(uploadGroup('C:\\Users\\me\\.claude\\projects\\-app\\s.jsonl')).toBe('projects/-app');
    expect(uploadGroup('s.jsonl')).toBe('(고른 파일)');
    expect([fmtBytes(512), fmtBytes(20 * 1024), fmtBytes(3.24 * MB), fmtBytes(64 * MB), fmtBytes(1536 * MB)]).toEqual(['512B', '20KB', '3.2MB', '64MB', '1.5GB']);
  });
});

describe('zip 으로 묶은 대화 기록', () => {
  /** 브라우저에서 고른 파일처럼 만든다 */
  const picked = (name: string, bytes: Buffer, path = name): PickedFile => {
    const file = new File([new Uint8Array(bytes)], name);
    return { file, path, size: file.size, blob: async () => file };
  };
  const session = `${JSON.stringify({ type: 'user', sessionId: 's1', uuid: 'u1', message: { role: 'user', content: '합성 대화' } })}\n`.repeat(40);

  it('직접 고른 zip 을 그 안의 파일 목록으로 바꾸고, 올릴 때 하나씩 푼다', async () => {
    const zip = zipOf([
      { path: 'projects/' },
      { path: 'projects/-Users-me-app/s1.jsonl', data: session },
      { path: 'projects/-Users-me-app/s1/subagents/agent-a.jsonl', data: 'sub\n', store: true },
      { path: 'projects/-Users-me-app/notes.txt', data: 'x' },
      { path: 'projects/-Users-me-app/locked.jsonl', data: 'x', encrypted: true },
      { path: 'projects/-Users-me-app/link.jsonl', data: '/etc/passwd', unixMode: 0o120777, store: true },
      { path: '__MACOSX/projects/-Users-me-app/._s1.jsonl', data: 'resource fork' },
    ]);
    const other = picked('extra.jsonl', Buffer.from('{}\n'));
    const { files, failed } = await expandZips([picked('claude-projects.zip', zip), other]);
    expect(failed).toEqual([]);
    // 폴더·링크·암호가 걸린 항목은 목록에 넣지 않고, 같이 고른 다른 파일은 그대로 둔다
    expect(files.map((f) => f.path)).toEqual(['projects/-Users-me-app/s1.jsonl', 'projects/-Users-me-app/s1/subagents/agent-a.jsonl', 'projects/-Users-me-app/notes.txt', '__MACOSX/projects/-Users-me-app/._s1.jsonl', 'extra.jsonl']);
    expect(files[0]!.size).toBe(Buffer.byteLength(session));
    // 풀린 경로로 폴더를 골랐을 때와 똑같이 추린다 (관계없는 파일·macOS 꾸러미 정보는 뺀다)
    const plan = planUpload(files, 64 * MB);
    expect(plan.items.map((i) => i.path)).toEqual(['extra.jsonl', 'projects/-Users-me-app/s1.jsonl', 'projects/-Users-me-app/s1/subagents/agent-a.jsonl']);
    expect(plan.ignored).toBe(2);
    expect(await (await files[0]!.blob()).text()).toBe(session);
    expect(await (await files[1]!.blob()).text()).toBe('sub\n');
  });

  it('폴더 안에 섞여 있던 zip 은 풀지 않고, 읽지 못한 zip 은 이름을 알린다', async () => {
    const zip = zipOf([{ path: 'p/s.jsonl', data: session }]);
    const inFolder = await expandZips([picked('backup.zip', zip, 'projects/backup.zip')]);
    expect(inFolder.files.map((f) => f.path)).toEqual(['projects/backup.zip']);
    expect(planUpload(inFolder.files, 64 * MB).items).toEqual([]);

    const broken = await expandZips([picked('broken.zip', Buffer.from('<html>not a zip</html>'.repeat(10))), picked('ok.ZIP', zip)]);
    expect(broken.failed).toEqual(['broken.zip']);
    expect(broken.files.map((f) => f.path)).toEqual(['p/s.jsonl']);
  });

  it('목록에 적힌 크기보다 큰 내용은 풀다가 멈춘다', async () => {
    const lying = zipOf([{ path: 'p/bomb.jsonl', data: Buffer.alloc(2_000_000, 0x61), claimSize: 100 }, { path: 'p/raw.jsonl', data: Buffer.alloc(5000, 0x62), store: true, claimSize: 100 }]);
    const { files } = await expandZips([picked('lying.zip', lying)]);
    expect(files.map((f) => f.size)).toEqual([100, 100]);
    await expect(files[0]!.blob()).rejects.toThrow(/크기가 목록과 달라요/);
    await expect(files[1]!.blob()).rejects.toThrow(/크기가 목록과 달라요/);
  });
});

describe('기록 올리기 화면', () => {
  it('위쪽 메뉴가 아니라 내 프로젝트 화면 안의 버튼으로, 올릴 수 있는 사람에게만 보인다', () => {
    state.me = member;
    expect(render(createElement(AccountsPage))).not.toContain('href="/upload"');
    expect(render(createElement(ProjectsPage))).not.toContain('href="/upload"');
    state.me = { ...member, canUpload: true };
    for (const page of [AccountsPage, ProjectsPage]) {
      const html = render(createElement(page));
      expect(html).toContain('href="/upload"');
      expect(html).toContain(ko.nav.upload);
    }
    // 위쪽 메뉴에는 두지 않는다
    expect(render(createElement(Layout, null, createElement('p', null, '본문')))).not.toContain('href="/upload"');
  });

  it('도구별 기록 폴더를 운영체제에 맞게 안내한다', () => {
    const win = render(createElement(UploadLocations, { initialOs: 'windows' }));
    expect(win).toContain('%USERPROFILE%\\.claude\\projects');
    expect(win).toContain(ko.upload.hidden.windows!);
    const mac = render(createElement(UploadLocations, { initialOs: 'mac' }));
    expect(mac).toContain('~/.codex/sessions');
    expect(mac).toContain('Cmd+Shift+G');
    for (const name of Object.values(ko.provider)) expect(mac).toContain(name);
  });

  it('고르기 버튼, 저장 위치 안내, 올려 둔 용량과 지우기를 보여 준다', () => {
    state.me = { ...member, canUpload: true };
    state.status = status();
    const html = render(createElement(UploadPage));
    for (const text of [ko.upload.pickFolder, ko.upload.pickFiles, ko.upload.privacy, ko.upload.deleteAll, ko.upload.usage('3.0MB', '500MB'), ko.upload.fileLimit('64MB')]) expect(html, text).toContain(text);
    expect(html).toContain('href="/accounts/acc-upload"');
    // 파일 고르기는 zip 도 받고, 고르기 칸은 화면에서만 가려 키보드로 닿을 수 있다
    expect(html).toContain('accept=".jsonl,.json,.zip"');
    expect(html).toContain('zip');
    expect(html).not.toMatch(/<input[^>]*type="file"[^>]*hidden=""/);
  });

  it('올릴 수 없으면 이유를 알리고 고르기 버튼을 숨기되, 이미 올린 기록은 지울 수 있다', () => {
    state.status = status({ enabled: false, reason: '관리자 승인 후 기록을 올릴 수 있어요' });
    const html = render(createElement(UploadPage));
    expect(html).toContain('관리자 승인 후 기록을 올릴 수 있어요');
    expect(html).not.toContain(ko.upload.pickFolder);
    expect(html).toContain(ko.upload.deleteAll);
    state.status = status({ enabled: false, reason: 'x', fileCount: 0, usedBytes: 0 });
    expect(render(createElement(UploadPage))).not.toContain(ko.upload.deleteAll);
  });
});

describe('저장소 연결', () => {
  const project = (over: Partial<Project> = {}): Project => ({ id: 'p1', accountId: 'acc-upload', rootPath: 'C:\\Users\\me\\app', name: 'app', exists: false, providers: ['claude-code'], sessionCount: 1, origin: 'upload', ...over });

  it('올린 본인에게 주소 입력 칸을, 연결한 뒤에는 받은 정보와 다시 받기·끊기를 보여 준다', () => {
    state.status = status();
    const empty = render(createElement(RepoLinkPanel, { project: project(), onChange: () => {} }));
    expect(empty).toContain(ko.upload.repo.need);
    expect(empty).toContain(ko.upload.repo.placeholder);
    expect(empty).toContain(ko.upload.repo.link);
    const linked = render(createElement(RepoLinkPanel, { project: project({ exists: true, repo: { url: 'https://github.com/octo/app', host: 'github', ref: 'main', head: 'a'.repeat(40), fetchedAt: '2026-09-02T10:00:00.000Z', files: 12, bytes: 3000, skipped: 2 } }), onChange: () => {} }));
    for (const text of [ko.upload.repo.linked, 'https://github.com/octo/app', 'aaaaaaaaaaaa', ko.upload.repo.refresh, ko.upload.repo.unlink, ko.upload.repo.skipped(2)]) expect(linked, text).toContain(text);
    expect(linked).toContain('rel="noreferrer noopener"');
    expect(linked).not.toContain('a'.repeat(13));
    // 공개 저장소로 받은 연결에는 토큰 안내가 없다
    expect(linked).not.toContain(ko.upload.repo.tokenUsed);
    expect(linked).not.toContain('type="password"');
  });

  it('비공개 저장소는 주소 아래에서 토큰을 받고, 저장하지 않는다는 점과 코드가 가는 곳을 알린다', () => {
    state.status = status();
    const empty = render(createElement(RepoLinkPanel, { project: project(), onChange: () => {} }));
    for (const text of [ko.upload.repo.privateTitle, ko.upload.repo.tokenLabel, ko.upload.repo.tokenGithub, ko.upload.repo.tokenGitlab, ko.upload.repo.tokenNote, ko.upload.repo.privateNote]) expect(empty, text).toContain(text);
    // 토큰 칸은 글자를 가리고, 브라우저가 기억했다가 채워 넣지 않게 한다
    expect(empty).toMatch(/<input type="password"[^>]*autoComplete="off"/i);
    expect(ko.upload.repo.tokenNote).toContain('저장하지 않아요');
    expect(ko.upload.repo.privateNote).toContain('AI');

    const linked = render(createElement(RepoLinkPanel, { project: project({ exists: true, repo: { url: 'https://github.com/octo/secret', host: 'github', fetchedAt: '2026-09-02T10:00:00.000Z', files: 3, bytes: 300, skipped: 0, tokenUsed: true } }), onChange: () => {} }));
    for (const text of [ko.upload.repo.tokenUsed, ko.upload.repo.privateNote, ko.upload.repo.refresh]) expect(linked, text).toContain(text);
    // 다시 받기를 누르기 전에는 토큰 칸을 보이지 않는다
    expect(linked).not.toContain('type="password"');
  });

  it('주소 대신 코드 zip 파일을 올릴 수 있고, 올린 뒤에는 파일 이름과 새 zip 올리기를 보여 준다', () => {
    state.status = status();
    const empty = render(createElement(RepoLinkPanel, { project: project(), onChange: () => {} }));
    for (const text of [ko.upload.repo.zipTitle, ko.upload.repo.zipPick, ko.upload.repo.zipHelp('100MB')]) expect(empty, text).toContain(text);
    expect(empty).toContain('accept=".zip,application/zip"');

    const zipped = render(createElement(RepoLinkPanel, { project: project({ exists: true, repo: { archiveName: 'my-app <main>.zip', fetchedAt: '2026-09-02T10:00:00.000Z', files: 7, bytes: 900, skipped: 1 } }), onChange: () => {} }));
    for (const text of [ko.upload.repo.linked, ko.upload.repo.zipUsed, ko.upload.repo.zipAgain, ko.upload.repo.afterZip, ko.upload.repo.unlink, ko.upload.repo.skipped(1)]) expect(zipped, text).toContain(text);
    // 파일 이름은 글자로만 보이고, 주소가 없으니 링크와 '다시 받기'는 없다
    expect(zipped).toContain('my-app &lt;main&gt;.zip');
    expect(zipped).not.toContain('<a href');
    expect(zipped).not.toContain(`>${ko.upload.repo.refresh}<`);
  });

  it('서버에 있는 프로젝트와 다른 사람이 올린 프로젝트에는 보이지 않는다', () => {
    state.status = status();
    expect(render(createElement(RepoLinkPanel, { project: project({ origin: undefined }), onChange: () => {} }))).toBe('');
    expect(render(createElement(RepoLinkPanel, { project: project({ accountId: 'someone-else' }), onChange: () => {} }))).toBe('');
  });

  it('올린 기록 계정 카드는 서버 경로 대신 안내를 보여 준다', () => {
    const account = { id: 'acc-upload', username: '올린 기록', homePath: '', isCurrent: false, readable: 'ok', sourceCount: 1, sessionCount: 2, projectCount: 1, kind: 'upload' } as Account;
    const html = render(createElement(AccountCard, { account }));
    expect(html).toContain(ko.upload.pill);
    expect(html).toContain(ko.upload.accountNote);
  });
});
