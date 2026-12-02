import { z } from 'zod';
import type { Provider } from './domain';

/**
 * 직접 올리는 대화 기록과 저장소 주소 연결.
 * 서버에 기록·저장소 폴더가 없는 사람이 자기 컴퓨터의 기록 파일을 올리고, 저장소 주소를 알려 주면
 * 서버에 있는 기록과 같은 화면(세션 분석·레포 위키)을 쓸 수 있게 한다.
 * 비공개 저장소는 주소와 함께 액세스 토큰을 받는다. 토큰은 그 요청에만 쓰고 어디에도 저장하지 않는다.
 */

export interface UploadLimits {
  /** 파일 하나의 최대 크기 */
  maxFileBytes: number;
  /** 한 사람이 올려 둘 수 있는 기록의 합계 */
  maxTotalBytes: number;
  /** 저장소 코드를 zip 파일로 올릴 때 그 파일의 최대 크기 */
  maxRepoZipBytes: number;
}

export interface UploadStatusResponse {
  /** 지금 이 사용자가 올릴 수 있는지. 못 올리면 reason 에 이유 */
  enabled: boolean;
  reason?: string;
  /** 올린 기록이 모이는 계정 id. 아직 올린 것이 없으면 계정 목록에는 보이지 않는다 */
  accountId: string;
  usedBytes: number;
  fileCount: number;
  limits: UploadLimits;
}

/** 파일 하나를 올린 결과. 알 수 없는 형식은 오류가 아니라 건너뜀으로 알린다 (폴더째 올릴 때 나머지가 계속 올라가도록) */
export type UploadFileResult =
  | { status: 'stored'; provider: Provider; kind: 'session' | 'extra'; bytes: number; replaced: boolean }
  | { status: 'skipped'; reason: string };

/**
 * 비공개 저장소를 받을 때 쓰는 액세스 토큰의 글자 규칙 (RFC 6750 의 b64token).
 * 요청 헤더에 그대로 실리므로 공백·줄바꿈·제어 문자가 섞인 값은 받지 않는다.
 */
export const REPO_TOKEN_PATTERN = /^[A-Za-z0-9._~+/-]{8,255}={0,8}$/;

/** 빈 값은 토큰 없음(공개 저장소)으로 본다. 오류 문구에 값을 넣지 않는다 */
const RepoTokenSchema = z.string().trim().max(300).refine((value) => !value || REPO_TOKEN_PATTERN.test(value), '액세스 토큰 형식을 확인해 주세요').transform((value) => value || undefined).optional();

export const RepoLinkRequestSchema = z.object({ url: z.string().trim().min(1).max(500), token: RepoTokenSchema });
export type RepoLinkRequest = z.infer<typeof RepoLinkRequestSchema>;
/** 다시 받기. 토큰으로 받은 저장소는 토큰을 다시 보내야 한다 */
export const RepoLinkRefreshRequestSchema = z.object({ token: RepoTokenSchema });

/** 다른 호스트의 토큰을 잘못 붙여 넣었는지 접두사로 알아본다 (그 토큰을 엉뚱한 호스트로 보내지 않도록) */
export function repoTokenHost(token: string): RepoHost | null {
  if (/^(?:gh[pousr]_|github_pat_)/.test(token)) return 'github';
  if (/^gl[a-z]{2,6}-/.test(token)) return 'gitlab';
  return null;
}

export type RepoHost = 'github' | 'gitlab';

export interface RepoRef {
  host: RepoHost;
  /** owner/name (GitLab 은 group/…/name) */
  path: string;
  name: string;
  /** 주소에 적힌 브랜치·태그·커밋 후보. 앞의 것부터 시도한다 (브랜치 이름의 '/'와 하위 폴더를 주소만으로 구분할 수 없어서) */
  refs: string[];
  /** 정리한 저장소 주소 */
  url: string;
}

const HOSTS: Record<string, RepoHost> = { 'github.com': 'github', 'www.github.com': 'github', 'gitlab.com': 'gitlab', 'www.gitlab.com': 'gitlab' };
const GITHUB_OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO_NAME = /^[A-Za-z0-9_.-]{1,100}$/;
const GITLAB_SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,254}$/;
const REF = /^[A-Za-z0-9._/-]{1,200}$/;

function validRef(ref: string): boolean {
  return REF.test(ref) && !ref.includes('..') && !ref.includes('//') && !/^[-/.]/.test(ref) && !/[/.]$/.test(ref);
}

function refCandidates(parts: string[]): string[] {
  const whole = parts.join('/');
  const first = parts[0] ?? '';
  return [...new Set([whole, first])].filter((ref) => ref && validRef(ref));
}

/**
 * 저장소 주소를 읽는다. 정해진 호스트(github.com·gitlab.com)의 https 주소만 받는다.
 * 서버가 이 주소로 직접 요청을 보내므로 다른 호스트·포트·계정 정보가 붙은 주소는 여기서 거절한다.
 */
export function parseRepoUrl(input: string): { ok: true; repo: RepoRef } | { ok: false; reason: string } {
  const fail = (reason: string) => ({ ok: false as const, reason });
  let text = input.trim();
  if (!text || text.length > 500 || /[\s\x00-\x1f\x7f]/.test(text)) return fail('저장소 주소를 확인해 주세요');
  // git@github.com:owner/name.git → https 주소
  const ssh = /^git@(github\.com|gitlab\.com):(.+)$/.exec(text);
  if (ssh) text = `https://${ssh[1]}/${ssh[2]}`;
  if (/^(?:www\.)?(?:github|gitlab)\.com\//i.test(text)) text = `https://${text}`;
  if (/^http:\/\//i.test(text)) text = `https://${text.slice(7)}`;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return fail('https://github.com/사용자/저장소 형식의 주소를 넣어 주세요');
  }
  if (url.protocol !== 'https:') return fail('https 주소만 받을 수 있어요');
  if (url.username || url.password || url.port) return fail('계정 정보나 포트가 붙은 주소는 받을 수 없어요');
  const host = HOSTS[url.hostname.toLowerCase()];
  if (!host) return fail('지금은 github.com 과 gitlab.com 의 저장소만 연결할 수 있어요');
  let segments: string[];
  try {
    segments = url.pathname.split('/').filter(Boolean).map((part) => decodeURIComponent(part));
  } catch {
    return fail('저장소 주소를 확인해 주세요');
  }
  if (segments.some((part) => part === '.' || part === '..')) return fail('저장소 주소를 확인해 주세요');

  if (host === 'github') {
    const [owner = '', rawName = '', kind, ...rest] = segments;
    const name = rawName.replace(/\.git$/i, '');
    if (!GITHUB_OWNER.test(owner) || !REPO_NAME.test(name) || name === '.' || name === '..') return fail('https://github.com/사용자/저장소 형식의 주소를 넣어 주세요');
    const refs = kind === 'tree' || kind === 'blob' || kind === 'commit' ? refCandidates(rest) : kind === 'releases' && rest[0] === 'tag' ? refCandidates(rest.slice(1)) : [];
    return { ok: true, repo: { host, path: `${owner}/${name}`, name, refs, url: `https://github.com/${owner}/${name}` } };
  }

  const dash = segments.indexOf('-');
  const pathParts = (dash >= 0 ? segments.slice(0, dash) : segments).map((part, index, all) => (index === all.length - 1 ? part.replace(/\.git$/i, '') : part));
  if (pathParts.length < 2 || pathParts.length > 8 || !pathParts.every((part) => GITLAB_SEGMENT.test(part))) return fail('https://gitlab.com/그룹/저장소 형식의 주소를 넣어 주세요');
  const after = dash >= 0 ? segments.slice(dash + 1) : [];
  const refs = after[0] === 'tree' || after[0] === 'blob' || after[0] === 'commit' ? refCandidates(after.slice(1)) : [];
  const path = pathParts.join('/');
  return { ok: true, repo: { host, path, name: pathParts.at(-1)!, refs, url: `https://gitlab.com/${path}` } };
}

/** 올릴 만한 파일인지 경로만 보고 고른다 (내용 확인은 서버가 다시 한다). 폴더째 고르면 관계없는 큰 파일이 섞이므로 브라우저가 먼저 거른다 */
export type UploadCandidateKind = 'jsonl' | 'chat' | 'workspace' | 'meta';

export function uploadCandidate(relativePath: string): UploadCandidateKind | null {
  const parts = relativePath.replace(/\\/g, '/').split('/').filter(Boolean);
  const name = parts.at(-1) ?? '';
  const parent = parts.at(-2) ?? '';
  if (!name || name.startsWith('.')) return null;
  if (/\.jsonl$/i.test(name)) return parent === 'chatSessions' ? null : 'jsonl';
  if (parent === 'subagents' && /^agent-.+\.meta\.json$/i.test(name)) return 'meta';
  if (name === 'workspace.json') return 'workspace';
  if (/\.json$/i.test(name) && (parent === 'chatSessions' || parts.length === 1)) return 'chat';
  return null;
}

/** 도구별 기록 위치 안내 (화면의 "어디에 있나요?"). ~ 는 내 홈 폴더 */
export const UPLOAD_LOCATIONS: { provider: Provider; mac: string; windows: string; linux: string }[] = [
  { provider: 'claude-code', mac: '~/.claude/projects', windows: '%USERPROFILE%\\.claude\\projects', linux: '~/.claude/projects' },
  { provider: 'codex', mac: '~/.codex/sessions', windows: '%USERPROFILE%\\.codex\\sessions', linux: '~/.codex/sessions' },
  { provider: 'copilot-cli', mac: '~/.copilot/session-state', windows: '%USERPROFILE%\\.copilot\\session-state', linux: '~/.copilot/session-state' },
  { provider: 'copilot-vscode', mac: '~/Library/Application Support/Code/User/workspaceStorage', windows: '%APPDATA%\\Code\\User\\workspaceStorage', linux: '~/.config/Code/User/workspaceStorage' },
];
