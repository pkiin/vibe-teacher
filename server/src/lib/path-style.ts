import path from 'node:path';

/**
 * 기록에 남은 경로는 기록한 컴퓨터의 형식을 따른다.
 * 올린 기록은 서버와 운영체제가 다를 수 있으므로(Windows 에서 만든 기록을 리눅스 서버에서 읽기)
 * 서버의 path 대신 경로 모양에 맞는 쪽을 골라 쓴다. 모양을 알 수 없으면 서버의 path 를 쓴다.
 */
export function isWindowsPath(p: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(p) || p.startsWith('\\\\');
}

export function pathStyle(...hints: (string | undefined)[]): path.PlatformPath {
  for (const hint of hints) {
    if (!hint || hint === '(unknown)') continue;
    if (isWindowsPath(hint)) return path.win32;
    if (hint.startsWith('/')) return path.posix;
  }
  return path;
}

/** 기록에 남은 프로젝트 폴더를 그대로 쓴다 (서버 경로로 풀지 않음). 끝의 구분자만 뗀다 */
export function recordedRoot(root: string): string {
  const text = root.trim();
  if (!text || text === '(unknown)') return '(unknown)';
  if (/^[A-Za-z]:[\\/]?$/.test(text) || text === '/') return text;
  return text.replace(/[\\/]+$/, '') || '(unknown)';
}

export function recordedName(root: string): string {
  const normalized = recordedRoot(root);
  if (normalized === '(unknown)') return '(알 수 없는 폴더)';
  return normalized.split(/[\\/]/).filter(Boolean).at(-1) ?? normalized;
}
