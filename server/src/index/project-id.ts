import path from 'node:path';
import { shortId } from '../lib/hash';
import { normalizePath } from '../lib/fsx';

export function normalizeRoot(root: string): string {
  if (!root || root === '(unknown)') return '(unknown)';
  return normalizePath(root);
}

export function projectIdFor(accountId: string, root: string): string {
  return shortId(`project:${accountId}\0${normalizeRoot(root)}`);
}

export function projectNameFor(root: string): string {
  const n = normalizeRoot(root);
  if (n === '(unknown)') return '(알 수 없는 폴더)';
  return path.basename(n) || n;
}

/** 올린 기록의 프로젝트 id. 기록에 남은 경로 글자 그대로 만든다 (서버의 작업 폴더·운영체제에 따라 바뀌지 않게) */
export function uploadProjectIdFor(accountId: string, recordedRoot: string): string {
  return shortId(`upload-project:${accountId}\0${recordedRoot}`);
}
