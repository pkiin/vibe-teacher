import fsp from 'node:fs/promises';
import { promisify } from 'node:util';
import { inflateRaw } from 'node:zlib';
import { readZipEntries, ZipError, zipEntryRange, type ZipEntry, type ZipSource } from '@vibe-teacher/shared';
import { REPO_FETCH_LIMITS, RepoFetchError, safeRepoParts, writeRepoFile, type FetchedRepo, type RepoFetchLimits } from './repo-fetch';

/**
 * 사용자가 올린 코드 zip 파일을 저장소 사본 폴더에 푼다. 주소로 받아 온 저장소(repo-fetch.ts)와 같은 규칙이다:
 * - 외부 도구·셸을 실행하지 않는다. 목록은 shared 의 zip 읽기로, 내용은 node:zlib 로 푼다.
 * - 파일 수·합계·파일 하나 크기에 상한이 있고, 목록에 적힌 크기를 믿지 않고 푸는 동안에도 상한에서 멈춘다 (압축 폭탄).
 * - 심볼릭 링크·장치 파일·암호가 걸린 항목은 만들지 않고, 저장소 밖을 가리키는 경로와 비밀 파일(.env·키)은 쓰지 않는다.
 * 푼 파일은 실행하지 않으며, 읽는 쪽(repo/scan.ts · repo/source.ts)의 규칙이 그대로 적용된다.
 */

const inflate = promisify(inflateRaw);

/** 풀다가 실패한 항목이 이만큼 쌓이면 손상됐거나 일부러 만든 파일로 보고 멈춘다 (실패할 항목만 늘어놓아 시간을 쓰게 하는 것을 막는다) */
const MAX_BROKEN = 100;
/** 거의 줄지 않는 내용은 압축한 쪽이 조금 더 클 수 있다 */
const PACKED_SLACK = 64 * 1024;
/** 운영체제가 끼워 넣는 꾸러미 정보. 코드가 아니므로 세지도 않는다 */
const JUNK_DIRS = new Set(['__MACOSX']);
const JUNK_FILE = /^(\.DS_Store|Thumbs\.db|desktop\.ini)$/i;
/** 수정 시각이 없는 항목에 주는 값. 같은 zip 을 다시 올려도 저장소 지문이 바뀌지 않게 고정한다 */
const NO_MTIME = Date.UTC(1980, 0, 1);

/** 올릴 수 있는 zip 파일의 크기: 주소로 받는 압축 파일의 상한과 같고, 풀어 둘 수 있는 크기보다 클 수 없다 */
export function repoZipLimit(maxRepoBytes: number): number {
  return Math.min(REPO_FETCH_LIMITS.maxArchiveBytes, maxRepoBytes);
}

/** zip 안 경로 → 조각. 절대 경로·제어 문자가 있으면 null. 안전한지는 safeRepoParts 가 다시 본다 */
function entryParts(entryPath: string): string[] | null {
  if (!entryPath || entryPath.length > 2000 || /[\x00-\x1f\x7f]/.test(entryPath) || entryPath.startsWith('/')) return null;
  const parts = entryPath.split('/').filter((part) => part && part !== '.');
  return parts.length ? parts : null;
}

const isJunk = (parts: string[]) => parts.some((part) => JUNK_DIRS.has(part)) || JUNK_FILE.test(parts.at(-1) ?? '');

/**
 * destDir 는 비어 있는 새 폴더여야 한다. 실패하면 부르는 쪽이 폴더를 지운다.
 * 모든 파일이 폴더 하나 안에 있으면(GitHub 의 Download ZIP, 폴더를 통째로 압축한 파일) 그 폴더를 저장소의 맨 위로 본다.
 */
export async function extractRepoZip(zipPath: string, destDir: string, opts: { limits?: Partial<RepoFetchLimits> } = {}): Promise<FetchedRepo> {
  const limits = { ...REPO_FETCH_LIMITS, ...opts.limits };
  const handle = await fsp.open(zipPath, 'r');
  try {
    const source: ZipSource = {
      size: (await handle.stat()).size,
      read: async (offset, length) => {
        const buffer = Buffer.alloc(length);
        const { bytesRead } = await handle.read(buffer, 0, length, offset);
        return buffer.subarray(0, bytesRead);
      },
    };
    let entries: ZipEntry[];
    try {
      entries = await readZipEntries(source);
    } catch (err) {
      throw new RepoFetchError(err instanceof ZipError ? err.message : 'zip 파일을 읽지 못했어요. 파일이 손상되지 않았는지 확인해 주세요');
    }

    const items = entries.filter((entry) => entry.kind !== 'dir').map((entry) => ({ entry, parts: entryParts(entry.path) })).filter((item) => !item.parts || !isJunk(item.parts));
    const named = items.flatMap((item) => (item.parts ? [item.parts] : []));
    const top = named[0]?.[0];
    const strip = top !== undefined && top !== '..' && named.every((parts) => parts.length > 1 && parts[0] === top) ? 1 : 0;

    let files = 0;
    let bytes = 0;
    let skipped = 0;
    let broken = 0;
    const madeDirs = new Set<string>();
    for (const { entry, parts: raw } of items) {
      const parts = raw ? safeRepoParts(raw.slice(strip)) : null;
      const readable = entry.kind === 'file' && !entry.encrypted && (entry.method === 0 || entry.method === 8);
      if (!parts || !readable || entry.size > limits.maxFileBytes || entry.compressedSize > limits.maxFileBytes + PACKED_SLACK || files >= limits.maxFiles || bytes + entry.size > limits.maxTreeBytes) {
        skipped += 1;
        continue;
      }
      let data: Buffer;
      try {
        const { start, end } = await zipEntryRange(source, entry);
        const packed = Buffer.from(await source.read(start, end - start));
        if (packed.length !== end - start) throw new ZipError('짧게 읽힘');
        // 적힌 크기와 관계없이 파일 하나의 상한에서 멈춘다
        data = entry.method === 0 ? packed : await inflate(packed, { maxOutputLength: limits.maxFileBytes });
      } catch {
        broken += 1;
        skipped += 1;
        if (broken > MAX_BROKEN) throw new RepoFetchError('zip 파일이 손상돼서 풀지 못했어요. 다시 압축해서 올려 주세요');
        continue;
      }
      if (data.length > limits.maxFileBytes || bytes + data.length > limits.maxTreeBytes || !(await writeRepoFile(destDir, parts, data, entry.mtimeMs || NO_MTIME, madeDirs))) {
        skipped += 1;
        continue;
      }
      files += 1;
      bytes += data.length;
    }
    if (!files) throw new RepoFetchError('zip 파일에서 읽을 수 있는 코드 파일을 찾지 못했어요');
    return { files, bytes, skipped };
  } finally {
    await handle.close();
  }
}
