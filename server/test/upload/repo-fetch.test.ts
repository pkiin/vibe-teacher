import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { parseRepoUrl, type RepoRef } from '@vibe-teacher/shared';
import { archiveUrl, fetchRepoArchive, repoEntryPath, RepoFetchError } from '../../src/upload/repo-fetch';
import { pax, tarGz, tarOf, type TarItem } from './tar-helper';

const repo = (url: string): RepoRef => {
  const parsed = parseRepoUrl(url);
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.repo;
};

async function listFiles(dir: string, base = dir): Promise<string[]> {
  const out: string[] = [];
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await listFiles(full, base)));
    else out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out.sort();
}

const ITEMS: TarItem[] = [
  { path: 'pax_global_header', type: 'g', data: pax({ comment: 'b'.repeat(40) }) },
  { path: 'app-main/', type: '5' },
  { path: 'app-main/README.md', data: '# 합성 앱\n', mtime: 1_700_000_000 },
  { path: 'app-main/src/index.ts', data: 'export const x = 1;\n' },
  { path: 'app-main/.env', data: 'SECRET=never-written\n' },
  { path: 'app-main/.env.example', data: 'API_URL=\n' },
  { path: 'app-main/deploy/server.pem', data: 'PRIVATE' },
  { path: 'app-main/node_modules/pkg/index.js', data: 'module.exports = 1' },
  { path: 'app-main/link.ts', type: '2', link: '/etc/passwd' },
  { path: 'app-main/../../escape.ts', data: 'escape' },
  { path: '/abs/escape.ts', data: 'escape' },
  { path: 'app-main/sub/../../up.ts', data: 'escape' },
  { path: 'app-main/big.bin', data: Buffer.alloc(4000, 7) },
];

function serving(body: Buffer, seen: string[] = [], status = 200): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0]) => {
    seen.push(String(input));
    return new Response(status === 200 ? new Uint8Array(body) : 'nope', { status });
  }) as typeof fetch;
}

describe('repository archive paths', () => {
  it('drops the archive root and refuses paths that would leave the folder or hold secrets', () => {
    expect(repoEntryPath('app-main/src/a.ts')).toEqual(['src', 'a.ts']);
    expect(repoEntryPath('app-main/.env.example')).toEqual(['.env.example']);
    for (const bad of ['app-main', 'app-main/', '/abs/a.ts', 'app-main/../a.ts', 'app-main/a/../../b.ts', 'app-main\\a.ts', 'app-main/.env', 'app-main/.env.local', 'app-main/keys/id_rsa',
      'app-main/x.pem', 'app-main/node_modules/a/b.js', 'app-main/.git/config', 'app-main/a\u0000b', 'app-main/con:.ts', 'app-main/trailing./a.ts', `app-main/${'d/'.repeat(25)}a.ts`]) {
      expect(repoEntryPath(bad), bad).toBeNull();
    }
  });

  it('builds archive addresses only for the fixed hosts', () => {
    expect(archiveUrl(repo('https://github.com/octo/app'), undefined)).toBe('https://codeload.github.com/octo/app/tar.gz/HEAD');
    expect(archiveUrl(repo('https://github.com/octo/app'), 'feature/a b')).toBe('https://codeload.github.com/octo/app/tar.gz/feature/a%20b');
    expect(archiveUrl(repo('https://gitlab.com/group/sub/app'), 'main')).toBe('https://gitlab.com/api/v4/projects/group%2Fsub%2Fapp/repository/archive.tar.gz?sha=main');
    // 토큰이 있으면 GitHub 는 인증 헤더를 받는 API 주소로 요청한다
    expect(archiveUrl(repo('https://github.com/octo/app'), undefined, true)).toBe('https://api.github.com/repos/octo/app/tarball');
    expect(archiveUrl(repo('https://github.com/octo/app'), 'feature/a b', true)).toBe('https://api.github.com/repos/octo/app/tarball/feature/a%20b');
    expect(archiveUrl(repo('https://gitlab.com/group/sub/app'), 'main', true)).toBe('https://gitlab.com/api/v4/projects/group%2Fsub%2Fapp/repository/archive.tar.gz?sha=main');
  });
});

describe('repository archive download', () => {
  it('writes only safe regular files and reports the commit', async () => {
    // 다른 시험이 같은 임시 폴더를 함께 쓰므로, 밖에 쓴 것이 없는지는 이 시험만의 폴더에서 본다
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'vt-fetch-'));
    const dest = path.join(outside, 'tree');
    await fs.mkdir(dest);
    const seen: string[] = [];
    const result = await fetchRepoArchive(repo('https://github.com/octo/app'), dest, { fetch: serving(tarGz(ITEMS), seen), limits: { maxFileBytes: 1000 } });
    expect(seen).toEqual(['https://codeload.github.com/octo/app/tar.gz/HEAD']);
    expect(await listFiles(dest)).toEqual(['.env.example', 'README.md', 'src/index.ts']);
    expect(result).toMatchObject({ head: 'b'.repeat(40), files: 3 });
    expect(result.skipped).toBeGreaterThanOrEqual(6);
    expect(result.ref).toBeUndefined();
    // 압축 파일의 수정 시각을 그대로 써서 같은 커밋을 다시 받아도 저장소 지문이 바뀌지 않는다
    expect(Math.round((await fs.stat(path.join(dest, 'README.md'))).mtimeMs)).toBe(1_700_000_000_000);
    expect(await fs.readdir(outside)).toEqual(['tree']);
    if (process.platform !== 'win32') expect((await fs.stat(path.join(dest, 'README.md'))).mode & 0o077).toBe(0);
  });

  it('tries the branch candidates in order and reports missing repositories plainly', async () => {
    const dest = await fs.mkdtemp(path.join(os.tmpdir(), 'vt-fetch-'));
    const seen: string[] = [];
    const body = tarGz(ITEMS);
    const fake = (async (input: Parameters<typeof fetch>[0]) => {
      seen.push(String(input));
      return String(input).endsWith('/feature') ? new Response(new Uint8Array(body)) : new Response('not found', { status: 404 });
    }) as typeof fetch;
    const result = await fetchRepoArchive(repo('https://github.com/octo/app/tree/feature/src'), dest, { fetch: fake });
    expect(seen).toEqual(['https://codeload.github.com/octo/app/tar.gz/feature/src', 'https://codeload.github.com/octo/app/tar.gz/feature']);
    expect(result.ref).toBe('feature');
    await expect(fetchRepoArchive(repo('https://github.com/octo/missing'), dest, { fetch: serving(body, [], 404) })).rejects.toThrow(/찾지 못했어요/);
    await expect(fetchRepoArchive(repo('https://github.com/octo/private'), dest, { fetch: serving(body, [], 403) })).rejects.toBeInstanceOf(RepoFetchError);
  });

  it('sends no credentials and does not narrow the accepted type', async () => {
    const dest = await fs.mkdtemp(path.join(os.tmpdir(), 'vt-fetch-'));
    const inits: RequestInit[] = [];
    const fake = (async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => { inits.push(init ?? {}); return new Response(new Uint8Array(tarGz(ITEMS))); }) as typeof fetch;
    await fetchRepoArchive(repo('https://gitlab.com/group/app'), dest, { fetch: fake });
    const headers = new Headers(inits[0]?.headers);
    expect(headers.get('accept')).toBe('*/*');
    expect(headers.has('authorization') || headers.has('cookie')).toBe(false);
    expect(inits[0]?.redirect).toBe('manual');
  });

  describe('private repositories with an access token', () => {
    // 합성 값: 형식만 맞춘 가짜 토큰
    const GH_TOKEN = 'github_pat_SYNTHETIC0token0for0tests';
    const GL_TOKEN = 'glpat-SYNTHETIC0token0for0tests';
    type Call = { url: string; auth: string | null };
    const recording = (calls: Call[], answer: (url: URL) => Response): typeof fetch => (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      calls.push({ url: String(input), auth: new Headers(init?.headers).get('authorization') });
      return answer(new URL(String(input)));
    }) as typeof fetch;

    it('sends the GitHub token to the API host only, never to the address it is handed on to', async () => {
      const dest = await fs.mkdtemp(path.join(os.tmpdir(), 'vt-fetch-'));
      const calls: Call[] = [];
      const fake = recording(calls, (url) => url.hostname === 'api.github.com'
        ? new Response(null, { status: 302, headers: { location: 'https://codeload.github.com/octo/secret/legacy.tar.gz/refs/heads/main?token=TEMPORARY' } })
        : new Response(new Uint8Array(tarGz(ITEMS))));
      const result = await fetchRepoArchive(repo('https://github.com/octo/secret'), dest, { fetch: fake, token: GH_TOKEN, limits: { maxFileBytes: 1000 } });
      expect(calls).toEqual([
        { url: 'https://api.github.com/repos/octo/secret/tarball', auth: `Bearer ${GH_TOKEN}` },
        { url: 'https://codeload.github.com/octo/secret/legacy.tar.gz/refs/heads/main?token=TEMPORARY', auth: null },
      ]);
      expect(result.files).toBe(3);
      // 토큰은 결과에도, 받아 둔 파일에도 남지 않는다
      expect(JSON.stringify(result)).not.toContain(GH_TOKEN);
      for (const file of await listFiles(dest)) expect(await fs.readFile(path.join(dest, file), 'utf8')).not.toContain(GH_TOKEN);
    });

    it('sends the GitLab token with the archive request and keeps it on the same host only', async () => {
      const dest = await fs.mkdtemp(path.join(os.tmpdir(), 'vt-fetch-'));
      const calls: Call[] = [];
      await fetchRepoArchive(repo('https://gitlab.com/group/secret/-/tree/main'), dest, { fetch: recording(calls, () => new Response(new Uint8Array(tarGz(ITEMS)))), token: GL_TOKEN });
      expect(calls).toEqual([{ url: 'https://gitlab.com/api/v4/projects/group%2Fsecret/repository/archive.tar.gz?sha=main', auth: `Bearer ${GL_TOKEN}` }]);

      // 같은 호스트 안에서 넘기면(이름이 바뀐 프로젝트) 토큰을 유지하고, 허용하지 않는 호스트로는 요청 자체를 보내지 않는다
      const moved: Call[] = [];
      const dest2 = await fs.mkdtemp(path.join(os.tmpdir(), 'vt-fetch-'));
      await fetchRepoArchive(repo('https://gitlab.com/group/secret'), dest2, { token: GL_TOKEN, fetch: recording(moved, (url) => url.pathname.includes('group%2Fsecret')
        ? new Response(null, { status: 301, headers: { location: 'https://gitlab.com/api/v4/projects/42/repository/archive.tar.gz' } })
        : new Response(new Uint8Array(tarGz(ITEMS)))) });
      expect(moved.map((c) => c.auth)).toEqual([`Bearer ${GL_TOKEN}`, `Bearer ${GL_TOKEN}`]);

      const away: Call[] = [];
      await expect(fetchRepoArchive(repo('https://gitlab.com/group/secret'), dest2, { token: GL_TOKEN, fetch: recording(away, () => new Response(null, { status: 302, headers: { location: 'https://evil.example/collect' } })) })).rejects.toThrow(/다른 주소/);
      expect(away).toHaveLength(1);
    });

    it('tries branch candidates through the API and explains token failures without echoing the token', async () => {
      const dest = await fs.mkdtemp(path.join(os.tmpdir(), 'vt-fetch-'));
      const calls: Call[] = [];
      // 실제 GitHub 처럼: API 는 없는 브랜치도 일단 넘겨 주고, 넘겨받은 주소가 404 로 답한다
      const fake = recording(calls, (url) => url.hostname === 'api.github.com'
        ? new Response(null, { status: 302, headers: { location: `https://codeload.github.com/octo/secret/legacy.tar.gz/${url.pathname.split('/tarball/')[1]}?token=T` } })
        : url.pathname.endsWith('/feature') ? new Response(new Uint8Array(tarGz(ITEMS))) : new Response('nope', { status: 404 }));
      const result = await fetchRepoArchive(repo('https://github.com/octo/secret/tree/feature/src'), dest, { fetch: fake, token: GH_TOKEN });
      expect(result.ref).toBe('feature');
      expect(calls.filter((c) => c.auth).map((c) => c.url)).toEqual(['https://api.github.com/repos/octo/secret/tarball/feature/src', 'https://api.github.com/repos/octo/secret/tarball/feature']);

      const failing = async (status: number, headers: Record<string, string> = {}, token: string | null = GH_TOKEN) => {
        try {
          await fetchRepoArchive(repo('https://github.com/octo/secret'), dest, { fetch: (async () => new Response(`{"message":"${GH_TOKEN}"}`, { status, headers })) as typeof fetch, ...(token ? { token } : {}) });
        } catch (err) {
          expect(err).toBeInstanceOf(RepoFetchError);
          expect((err as Error).message).not.toContain(GH_TOKEN);
          return (err as Error).message;
        }
        throw new Error('실패해야 한다');
      };
      expect(await failing(401)).toMatch(/토큰이 맞지 않거나 만료/);
      expect(await failing(403)).toMatch(/이 토큰으로는/);
      expect(await failing(403, { 'x-ratelimit-remaining': '0' })).toMatch(/잠시 막았어요/);
      expect(await failing(404)).toMatch(/토큰이 이 저장소를 읽을 수 있는지/);
      // 토큰 없이 받지 못하면 비공개 저장소일 수 있다고 알린다
      expect(await failing(404, {}, null)).toMatch(/비공개 저장소라면 액세스 토큰/);
      expect(await failing(403, {}, null)).toMatch(/비공개 저장소라면 액세스 토큰/);
    });

    it('refuses malformed tokens and tokens made for the other host before sending anything', async () => {
      const dest = await fs.mkdtemp(path.join(os.tmpdir(), 'vt-fetch-'));
      const calls: Call[] = [];
      const fake = recording(calls, () => new Response(new Uint8Array(tarGz(ITEMS))));
      // 줄바꿈이 섞인 값은 요청 헤더를 하나 더 끼워 넣으려는 시도다
      for (const bad of ['', 'short', 'has space inside token', 'injected-token\r\nx-evil: 1', 'tab\tinside-token', '한글이들어간토큰값입니다', 'a'.repeat(400)]) {
        await expect(fetchRepoArchive(repo('https://github.com/octo/secret'), dest, { fetch: fake, token: bad }), JSON.stringify(bad)).rejects.toThrow(/토큰 형식/);
      }
      await expect(fetchRepoArchive(repo('https://gitlab.com/group/secret'), dest, { fetch: fake, token: GH_TOKEN })).rejects.toThrow(/GitHub 에서 만든 토큰/);
      await expect(fetchRepoArchive(repo('https://github.com/octo/secret'), dest, { fetch: fake, token: GL_TOKEN })).rejects.toThrow(/GitLab 에서 만든 토큰/);
      expect(calls).toEqual([]);
    });
  });

  it('does not follow a redirect to another host', async () => {
    const dest = await fs.mkdtemp(path.join(os.tmpdir(), 'vt-fetch-'));
    const seen: string[] = [];
    const fake = (async (input: Parameters<typeof fetch>[0]) => {
      seen.push(String(input));
      return new Response(null, { status: 302, headers: { location: 'https://169.254.169.254/latest/meta-data' } });
    }) as typeof fetch;
    await expect(fetchRepoArchive(repo('https://github.com/octo/app'), dest, { fetch: fake })).rejects.toThrow(/다른 주소/);
    expect(seen).toHaveLength(1);
  });

  it('stops at the size limits and rejects broken archives', async () => {
    const dest = await fs.mkdtemp(path.join(os.tmpdir(), 'vt-fetch-'));
    const many: TarItem[] = [{ path: 'r/', type: '5' }, ...Array.from({ length: 30 }, (_, i) => ({ path: `r/f${i}.ts`, data: 'x'.repeat(400) }))];
    const limited = await fetchRepoArchive(repo('https://github.com/octo/app'), dest, { fetch: serving(tarGz(many)), limits: { maxFiles: 5 } });
    expect(limited).toMatchObject({ files: 5, skipped: 25 });
    expect(await listFiles(dest)).toHaveLength(5);

    const dest2 = await fs.mkdtemp(path.join(os.tmpdir(), 'vt-fetch-'));
    const byBytes = await fetchRepoArchive(repo('https://github.com/octo/app'), dest2, { fetch: serving(tarGz(many)), limits: { maxTreeBytes: 1000 } });
    expect(byBytes.files).toBe(2);

    const dest3 = await fs.mkdtemp(path.join(os.tmpdir(), 'vt-fetch-'));
    const huge = gzipSync(tarOf([{ path: 'r/zero.bin', data: Buffer.alloc(3_000_000) }]));
    await expect(fetchRepoArchive(repo('https://github.com/octo/app'), dest3, { fetch: serving(huge), limits: { maxArchiveBytes: 1000 } })).rejects.toThrow(/너무 커요/);
    // 압축이 잘 되는 큰 파일(압축 폭탄)은 푼 크기 상한에서 멈춘다
    await expect(fetchRepoArchive(repo('https://github.com/octo/app'), dest3, { fetch: serving(huge), limits: { maxArchiveBytes: 100_000 } })).rejects.toThrow(/너무 커요/);
    await expect(fetchRepoArchive(repo('https://github.com/octo/app'), dest3, { fetch: serving(Buffer.from('<html>not gzip</html>')) })).rejects.toThrow(/읽지 못했어요/);
    await expect(fetchRepoArchive(repo('https://github.com/octo/app'), dest3, { fetch: serving(gzipSync(Buffer.from('plain text, not tar'.repeat(60)))) })).rejects.toThrow(/읽지 못했어요/);
    await expect(fetchRepoArchive(repo('https://github.com/octo/app'), dest3, { fetch: serving(tarGz([{ path: 'r/.env', data: 'A=1' }])) })).rejects.toThrow(/찾지 못했어요/);
    expect(await listFiles(dest3)).toEqual([]);
  });
});
