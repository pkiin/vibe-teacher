import fsp from 'node:fs/promises';
import https from 'node:https';
import path from 'node:path';
import { pipeline, Readable } from 'node:stream';
import { createGunzip } from 'node:zlib';
import { REPO_TOKEN_PATTERN, repoTokenHost, type RepoRef } from '@vibe-teacher/shared';
import { readTar, TarError, type TarEntry } from '../lib/tar';

/**
 * 저장소의 압축 파일(tar.gz)을 받아 폴더에 푼다. git 을 실행하지 않는다.
 * - 요청은 정해진 호스트(codeload.github.com · api.github.com · gitlab.com)로만 보내고, 다른 호스트로 넘기는 응답은 따르지 않는다.
 * - 비공개 저장소는 사용자가 준 액세스 토큰을 처음 요청한 호스트에만 보낸다. 토큰은 저장하지 않고 오류·로그에도 넣지 않는다.
 * - 압축 크기·푼 크기·파일 수·파일 하나 크기에 상한이 있다.
 * - 링크·장치 파일은 만들지 않고, 저장소 밖을 가리키는 경로와 비밀 파일(.env·키)은 쓰지 않는다.
 * 받아 온 파일은 실행하지 않으며, 읽는 쪽(repo/scan.ts · repo/source.ts)의 규칙이 그대로 적용된다.
 */

export interface RepoFetchLimits {
  /** 받는 압축 파일의 최대 크기 */
  maxArchiveBytes: number;
  /** 풀어 둘 파일의 합계 */
  maxTreeBytes: number;
  maxFiles: number;
  /** 이보다 큰 파일은 풀지 않는다 (목록에도 없음) */
  maxFileBytes: number;
  timeoutMs: number;
}

export const REPO_FETCH_LIMITS: RepoFetchLimits = {
  maxArchiveBytes: 100 * 1024 * 1024,
  maxTreeBytes: 150 * 1024 * 1024,
  maxFiles: 8000,
  maxFileBytes: 1024 * 1024,
  timeoutMs: 90_000,
};

export interface FetchedRepo {
  /** 받아 온 브랜치·태그·커밋 (주소에 없었으면 생략 = 기본 브랜치) */
  ref?: string;
  head?: string;
  files: number;
  bytes: number;
  skipped: number;
}

/** 사용자에게 그대로 보여 줄 수 있는 실패 사유 */
export class RepoFetchError extends Error {}

const ALLOWED_HOSTS = new Set(['codeload.github.com', 'github.com', 'api.github.com', 'gitlab.com']);
// 저장소 스캔이 건너뛰는 폴더는 풀지도 않는다 (repo/scan.ts 의 SKIP_DIRS 와 같은 뜻)
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'out', '.next', '.nuxt', '.cache', 'coverage', '__pycache__', '.venv', 'venv', 'target', 'vendor']);
const SECRET_FILE = /^(\.env(\..+)?|.*\.(pem|key|p12|pfx|jks|keystore)|id_rsa.*|id_ed25519.*|credentials.*|secrets?\..*)$/i;
const ENV_EXAMPLE = /^\.env\.(example|sample|template|dist)$/i;
const MAX_DEPTH = 20;
/** 압축을 푼 흐름 전체의 상한 (풀지 않고 건너뛰는 파일까지 포함) */
const UNPACK_FACTOR = 8;

const encodeRef = (ref: string) => ref.split('/').map(encodeURIComponent).join('/');

/**
 * 토큰이 있으면 GitHub 는 REST API 주소로 요청한다. 인증 헤더는 api.github.com 이 받고,
 * 그 응답이 잠깐만 쓸 수 있는 내려받기 주소(codeload.github.com)로 넘겨 준다 (실제 호출에서 확인).
 * GitLab 은 토큰이 있어도 같은 주소다.
 */
export function archiveUrl(repo: RepoRef, ref: string | undefined, withToken = false): string {
  if (repo.host === 'github') {
    const repoPath = repo.path.split('/').map(encodeURIComponent).join('/');
    if (withToken) return `https://api.github.com/repos/${repoPath}/tarball${ref ? `/${encodeRef(ref)}` : ''}`;
    return `https://codeload.github.com/${repoPath}/tar.gz/${ref ? encodeRef(ref) : 'HEAD'}`;
  }
  return `https://gitlab.com/api/v4/projects/${encodeURIComponent(repo.path)}/repository/archive.tar.gz${ref ? `?sha=${encodeURIComponent(ref)}` : ''}`;
}

/** 저장소 안 상대 경로 조각으로 써도 되는지 본다 (tar·zip 공통). 풀지 않을 경로면 null */
export function safeRepoParts(parts: string[]): string[] | null {
  if (!parts.length || parts.length > MAX_DEPTH) return null;
  if (parts.some((part) => !part || part === '.' || part === '..' || part.length > 255 || /[\\/:*?"<>|\x00-\x1f\x7f]/.test(part) || /[. ]$/.test(part))) return null;
  if (parts.slice(0, -1).some((part) => SKIP_DIRS.has(part))) return null;
  const name = parts.at(-1)!;
  if (SECRET_FILE.test(name) && !ENV_EXAMPLE.test(name)) return null;
  return parts;
}

/** 압축 파일 안 경로 → 저장소 안 상대 경로 조각. 풀지 않을 경로면 null */
export function repoEntryPath(entryPath: string): string[] | null {
  if (!entryPath || entryPath.length > 2000 || entryPath.includes('\\') || /[\x00-\x1f\x7f]/.test(entryPath) || entryPath.startsWith('/')) return null;
  // 첫 조각은 압축 파일의 최상위 폴더(저장소-커밋)다
  return safeRepoParts(entryPath.split('/').filter(Boolean).slice(1));
}

/**
 * 저장소 사본에 파일 하나를 쓴다 (폴더 0700·파일 0600). parts 는 safeRepoParts 를 통과한 조각이어야 한다.
 * 이 파일 시스템에 만들 수 없는 이름이나 이미 있는 이름이면 false 를 돌려주고 전체를 막지 않는다.
 */
export async function writeRepoFile(destDir: string, parts: string[], data: Uint8Array, mtimeMs: number, madeDirs: Set<string>): Promise<boolean> {
  const target = path.join(destDir, ...parts);
  const dir = path.dirname(target);
  try {
    if (!madeDirs.has(dir)) {
      await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
      madeDirs.add(dir);
    }
    // wx: 같은 경로가 두 번 나오면(대소문자만 다른 이름 등) 먼저 쓴 것을 둔다
    await fsp.writeFile(target, data, { mode: 0o600, flag: 'wx' });
    if (mtimeMs > 0) await fsp.utimes(target, mtimeMs / 1000, mtimeMs / 1000);
    return true;
  } catch {
    return false;
  }
}

async function* limited(source: AsyncIterable<Uint8Array>, max: number, message: string): AsyncGenerator<Uint8Array> {
  let total = 0;
  for await (const chunk of source) {
    total += chunk.length;
    if (total > max) throw new RepoFetchError(message);
    yield chunk;
  }
}

interface ArchiveResponse {
  status: number;
  header(name: string): string | null;
  body: AsyncIterable<Uint8Array> | null;
  cancel(): void;
}

const REQUEST_HEADERS: Record<string, string> = { accept: '*/*', 'user-agent': 'vibe-teacher' };

/**
 * 기본 요청은 node:https 로 직접 보낸다. Node 의 fetch 는 `Sec-Fetch-Mode: cors` 를 항상 붙이는데,
 * GitLab 은 그 헤더가 있는 압축 파일 요청을 다른 사이트의 삽입(핫링크)으로 보고 406 으로 거절한다 (실제 호출에서 확인).
 * 쿠키는 보내지 않고, 다른 주소로 넘기는 응답은 따라가지 않고 그대로 돌려준다 (어디까지 따라갈지는 request 가 정한다).
 */
function httpsGet(url: string, headers: Record<string, string>, signal: AbortSignal): Promise<ArchiveResponse> {
  return new Promise((resolve, reject) => {
    const req = https.request(url, { method: 'GET', headers, signal }, (res) => {
      const header = (name: string) => {
        const value = res.headers[name.toLowerCase()];
        return Array.isArray(value) ? value[0] ?? null : value ?? null;
      };
      resolve({ status: res.statusCode ?? 0, header, body: res, cancel: () => res.destroy() });
    });
    req.on('error', reject);
    req.end();
  });
}

/** 시험에서 넣는 fetch 를 같은 모양으로 맞춘다 */
async function fetchGet(fetchImpl: typeof fetch, url: string, headers: Record<string, string>, signal: AbortSignal): Promise<ArchiveResponse> {
  const res = await fetchImpl(url, { redirect: 'manual', signal, headers });
  return { status: res.status, header: (name) => res.headers.get(name), body: res.body as unknown as AsyncIterable<Uint8Array> | null, cancel: () => void res.body?.cancel().catch(() => {}) };
}

/**
 * 넘겨받은 주소에는 호스트가 잠깐 쓰라고 붙인 값이 들어 있을 수 있으므로(GitHub 의 비공개 저장소 내려받기 주소)
 * 주소를 오류 문구·로그에 넣지 않는다.
 */
async function request(url: string, token: string | undefined, fetchImpl: typeof fetch | undefined, signal: AbortSignal): Promise<ArchiveResponse> {
  const first = new URL(url).hostname;
  let current = url;
  for (let hop = 0; hop < 4; hop++) {
    const target = new URL(current);
    if (target.protocol !== 'https:' || !ALLOWED_HOSTS.has(target.hostname) || target.port) throw new RepoFetchError('저장소 호스트가 다른 주소로 넘겨서 받아 오지 않았어요');
    // 토큰은 처음 요청한 호스트에만 보낸다. 다른 호스트로 넘어간 요청에는 붙이지 않는다
    const headers = token && target.hostname === first ? { ...REQUEST_HEADERS, authorization: `Bearer ${token}` } : REQUEST_HEADERS;
    const res = fetchImpl ? await fetchGet(fetchImpl, current, headers, signal) : await httpsGet(current, headers, signal);
    if (res.status >= 300 && res.status < 400) {
      const location = res.header('location');
      res.cancel();
      if (!location) throw new RepoFetchError('저장소를 받아 오지 못했어요');
      current = new URL(location, current).toString();
      continue;
    }
    return res;
  }
  throw new RepoFetchError('저장소를 받아 오지 못했어요');
}

/** 호스트는 권한이 없는 비공개 저장소도 '없음'(404)으로 답하므로, 토큰을 넣었는지에 따라 다음에 할 일을 다르게 알린다 */
function failure(res: ArchiveResponse | null, withToken: boolean): RepoFetchError {
  const status = res?.status ?? 0;
  if (status === 429 || (status === 403 && res?.header('x-ratelimit-remaining') === '0')) return new RepoFetchError('저장소 호스트가 요청을 잠시 막았어요. 조금 뒤에 다시 시도해 주세요');
  if (withToken) {
    if (status === 401) return new RepoFetchError('액세스 토큰이 맞지 않거나 만료됐어요. 토큰을 확인해 주세요');
    if (status === 403) return new RepoFetchError('이 토큰으로는 저장소를 읽을 수 없어요. 토큰에 이 저장소를 읽는 권한이 있는지 확인해 주세요 (조직 저장소는 토큰의 SSO 승인이 필요할 수 있어요)');
    if (status === 404) return new RepoFetchError('저장소를 찾지 못했어요. 주소가 맞는지, 토큰이 이 저장소를 읽을 수 있는지 확인해 주세요');
  } else {
    if (status === 404) return new RepoFetchError('저장소를 찾지 못했어요. 주소가 맞는지 확인해 주세요. 비공개 저장소라면 액세스 토큰을 함께 넣어 주세요');
    if (status === 401 || status === 403) return new RepoFetchError('저장소에 접근할 수 없어요. 비공개 저장소라면 액세스 토큰을 함께 넣어 주세요');
  }
  return new RepoFetchError(`저장소를 받아 오지 못했어요 (HTTP ${status})`);
}

/**
 * destDir 는 비어 있는 새 폴더여야 한다. 실패하면 부르는 쪽이 폴더를 지운다.
 * token 은 비공개 저장소를 받을 때만 넣는다. 이 함수 안에서만 쓰고 결과·오류에 넣지 않는다.
 * fetch 는 시험용이다 (넣지 않으면 node:https 로 요청한다).
 */
export async function fetchRepoArchive(repo: RepoRef, destDir: string, opts: { token?: string; fetch?: typeof fetch; limits?: Partial<RepoFetchLimits>; signal?: AbortSignal } = {}): Promise<FetchedRepo> {
  const limits = { ...REPO_FETCH_LIMITS, ...opts.limits };
  const fetchImpl = opts.fetch;
  const token = opts.token;
  if (token !== undefined) {
    // 헤더에 그대로 실리는 값이므로 부르는 쪽의 검사와 별개로 여기서도 글자 규칙을 본다
    if (!REPO_TOKEN_PATTERN.test(token)) throw new RepoFetchError('액세스 토큰 형식을 확인해 주세요');
    const made = repoTokenHost(token);
    if (made && made !== repo.host) throw new RepoFetchError(made === 'github' ? 'GitHub 에서 만든 토큰으로 보여요. GitLab 저장소에는 GitLab 에서 만든 토큰을 넣어 주세요' : 'GitLab 에서 만든 토큰으로 보여요. GitHub 저장소에는 GitHub 에서 만든 토큰을 넣어 주세요');
  }
  const timeout = AbortSignal.timeout(limits.timeoutMs);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  const candidates: (string | undefined)[] = repo.refs.length ? repo.refs : [undefined];

  try {
    let res: ArchiveResponse | null = null;
    let used: string | undefined;
    for (const ref of candidates) {
      res = await request(archiveUrl(repo, ref, !!token), token, fetchImpl, signal);
      used = ref;
      if (res.status !== 404) break;
      res.cancel();
    }
    if (!res || res.status !== 200 || !res.body) {
      res?.cancel();
      throw failure(res, !!token);
    }
    const declared = Number(res.header('content-length') ?? 0);
    const tooBig = `저장소가 너무 커요 (압축 파일 최대 ${Math.floor(limits.maxArchiveBytes / 1024 / 1024)}MB)`;
    if (declared > limits.maxArchiveBytes) {
      res.cancel();
      throw new RepoFetchError(tooBig);
    }

    const gunzip = createGunzip();
    pipeline(Readable.from(limited(res.body, limits.maxArchiveBytes, tooBig)), gunzip, () => {});
    let head: string | undefined;
    let files = 0;
    let bytes = 0;
    let skipped = 0;
    const madeDirs = new Set<string>();
    const targets = new Map<TarEntry, string[]>();
    try {
      await readTar(limited(gunzip, limits.maxArchiveBytes * UNPACK_FACTOR, '저장소를 풀었을 때 크기가 너무 커요'), {
        onGlobal: (fields) => {
          if (/^[0-9a-f]{40}$/.test(fields.comment ?? '')) head = fields.comment;
        },
        want: (entry) => {
          const parts = repoEntryPath(entry.path);
          if (!parts || entry.size > limits.maxFileBytes || files >= limits.maxFiles || bytes + entry.size > limits.maxTreeBytes) {
            skipped += 1;
            return false;
          }
          targets.set(entry, parts);
          files += 1;
          bytes += entry.size;
          return true;
        },
        onFile: async (entry, data) => {
          const parts = targets.get(entry)!;
          targets.delete(entry);
          if (!(await writeRepoFile(destDir, parts, data, entry.mtimeMs, madeDirs))) {
            // 이 파일 시스템에 만들 수 없는 이름 하나가 전체를 막지 않게 한다
            files -= 1;
            bytes -= entry.size;
            skipped += 1;
          }
        },
      });
    } finally {
      gunzip.destroy();
    }
    if (!files) throw new RepoFetchError('저장소에서 읽을 수 있는 파일을 찾지 못했어요');
    return { ...(used ? { ref: used } : {}), ...(head ? { head } : {}), files, bytes, skipped };
  } catch (err) {
    if (err instanceof RepoFetchError) throw err;
    if (err instanceof TarError) throw new RepoFetchError('받은 압축 파일을 읽지 못했어요. 잠시 뒤 다시 시도해 주세요');
    const e = err as { name?: string; code?: string };
    if (opts.signal?.aborted) throw err;
    if (e.name === 'TimeoutError' || e.name === 'AbortError') throw new RepoFetchError('저장소를 받는 데 시간이 너무 오래 걸렸어요. 잠시 뒤 다시 시도해 주세요');
    if (e.code === 'Z_DATA_ERROR' || e.code === 'Z_BUF_ERROR') throw new RepoFetchError('받은 압축 파일을 읽지 못했어요. 잠시 뒤 다시 시도해 주세요');
    throw new RepoFetchError('저장소 호스트에 연결하지 못했어요. 잠시 뒤 다시 시도해 주세요');
  }
}
