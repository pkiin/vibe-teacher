/**
 * zip 파일의 목록(central directory)을 읽는다. 외부 도구·의존성 없이, 서버(파일)와 브라우저(Blob)가 함께 쓴다.
 * 압축을 푸는 일은 부르는 쪽이 한다 (서버는 node:zlib, 브라우저는 DecompressionStream) — 푼 크기의 상한도 그쪽이 지킨다.
 *
 * 올린 사람이 만든 파일이므로 적힌 값을 믿지 않는다: 위치·길이는 파일 크기 안인지 확인하고,
 * 항목 수와 목록 크기에 상한을 두며, 경로는 글자 그대로 돌려줘서 쓰는 쪽이 검사하게 한다.
 */

/** 아무 위치나 읽을 수 있는 원본 */
export interface ZipSource {
  size: number;
  read(offset: number, length: number): Promise<Uint8Array>;
}

export interface ZipEntry {
  /** 압축 파일 안 경로 ('\' 는 '/' 로 바꿈). 폴더는 '/' 로 끝난다. 안전한 경로인지는 검사하지 않은 값이다 */
  path: string;
  /** link: 심볼릭 링크, other: 장치 파일 등 */
  kind: 'file' | 'dir' | 'link' | 'other';
  /** 0 = 그대로 저장, 8 = deflate. 그 밖의 방식은 풀 수 없다 */
  method: number;
  encrypted: boolean;
  compressedSize: number;
  /** 목록에 적힌 푼 크기 (실제와 다를 수 있다) */
  size: number;
  /** 적힌 수정 시각을 UTC 로 읽은 값. 없거나 틀리면 0 */
  mtimeMs: number;
  /** 항목 머리(local header)의 위치 */
  offset: number;
}

export interface ZipReadLimits {
  maxEntries: number;
  maxDirectoryBytes: number;
}

export const ZIP_READ_LIMITS: ZipReadLimits = { maxEntries: 100_000, maxDirectoryBytes: 32 * 1024 * 1024 };

/** 사용자에게 그대로 보여 줄 수 있는 실패 사유 */
export class ZipError extends Error {}

const END = 0x06054b50;
const END64 = 0x06064b50;
const END64_LOCATOR = 0x07064b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const FLAG_ENCRYPTED = 0x0001;
const FLAG_UTF8 = 0x0800;
const HOST_UNIX = 3;
const NOT_ZIP = 'zip 파일이 아니거나 손상된 파일이에요';

const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

function u64(dv: DataView, at: number): number {
  const value = dv.getBigUint64(at, true);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new ZipError(NOT_ZIP);
  return Number(value);
}

function decoder(label: string): { decode(bytes: Uint8Array): string } | null {
  try {
    return new TextDecoder(label, { fatal: true });
  } catch {
    return null;
  }
}

/**
 * 파일 이름을 읽는다. UTF-8 표시가 없는 zip(Windows 탐색기 등)은 그 컴퓨터의 문자 집합으로 이름을 적으므로
 * UTF-8 → 한국어 Windows 문자 집합 → 바이트 그대로 순서로 시도한다.
 */
function decodeName(bytes: Uint8Array, utf8: boolean): string {
  for (const label of utf8 ? ['utf-8'] : ['utf-8', 'euc-kr']) {
    try {
      const text = decoder(label)?.decode(bytes);
      if (text !== undefined) return text;
    } catch {
      // 다음 문자 집합으로
    }
  }
  let out = '';
  for (const byte of bytes) out += String.fromCharCode(byte);
  return out;
}

/** DOS 날짜·시각 → UTC 밀리초. 시간대 정보가 없으므로 같은 파일이면 언제나 같은 값이 되게만 한다 */
function dosTime(date: number, time: number): number {
  const month = (date >> 5) & 0x0f;
  const day = date & 0x1f;
  if (!month || !day) return 0;
  const ms = Date.UTC(((date >> 9) & 0x7f) + 1980, month - 1, day, (time >> 11) & 0x1f, (time >> 5) & 0x3f, (time & 0x1f) * 2);
  return Number.isFinite(ms) ? ms : 0;
}

function entryKind(path: string, hostOs: number, externalAttrs: number): ZipEntry['kind'] {
  if (path.endsWith('/')) return 'dir';
  if (hostOs === HOST_UNIX) {
    const type = (externalAttrs >>> 16) & 0o170000;
    if (type === 0o120000) return 'link';
    if (type === 0o040000) return 'dir';
    if (type !== 0 && type !== 0o100000) return 'other';
  }
  return externalAttrs & 0x10 ? 'dir' : 'file';
}

async function findDirectory(source: ZipSource): Promise<{ offset: number; size: number; count: number }> {
  // 끝 기록(22바이트) 뒤에 설명글이 최대 65535바이트 붙을 수 있다
  const tailSize = Math.min(source.size, 22 + 0xffff);
  if (tailSize < 22) throw new ZipError(NOT_ZIP);
  const tailStart = source.size - tailSize;
  const tail = await source.read(tailStart, tailSize);
  const dv = view(tail);
  let at = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (dv.getUint32(i, true) === END && i + 22 + dv.getUint16(i + 20, true) <= tail.length) {
      at = i;
      break;
    }
  }
  if (at < 0) throw new ZipError(NOT_ZIP);
  let count = dv.getUint16(at + 10, true);
  let size = dv.getUint32(at + 12, true);
  let offset = dv.getUint32(at + 16, true);
  if (count === 0xffff || size === 0xffffffff || offset === 0xffffffff) {
    // 큰 zip(zip64): 끝 기록 바로 앞의 위치 기록이 진짜 끝 기록을 가리킨다
    const locatorAt = tailStart + at - 20;
    if (locatorAt < 0) throw new ZipError(NOT_ZIP);
    const locator = view(await source.read(locatorAt, 20));
    if (locator.getUint32(0, true) !== END64_LOCATOR) throw new ZipError(NOT_ZIP);
    const endAt = u64(locator, 8);
    if (endAt + 56 > source.size) throw new ZipError(NOT_ZIP);
    const end = view(await source.read(endAt, 56));
    if (end.getUint32(0, true) !== END64) throw new ZipError(NOT_ZIP);
    count = u64(end, 32);
    size = u64(end, 40);
    offset = u64(end, 48);
  }
  if (offset + size > source.size) throw new ZipError(NOT_ZIP);
  return { offset, size, count };
}

/** zip 안의 항목 목록. 폴더·링크도 종류를 표시해 돌려준다 (무엇을 풀지는 부르는 쪽이 고른다) */
export async function readZipEntries(source: ZipSource, limits: Partial<ZipReadLimits> = {}): Promise<ZipEntry[]> {
  const max = { ...ZIP_READ_LIMITS, ...limits };
  const dir = await findDirectory(source);
  if (dir.count > max.maxEntries || dir.size > max.maxDirectoryBytes) throw new ZipError(`zip 안에 파일이 너무 많아요 (최대 ${max.maxEntries.toLocaleString()}개)`);
  const bytes = await source.read(dir.offset, dir.size);
  if (bytes.length !== dir.size) throw new ZipError(NOT_ZIP);
  const dv = view(bytes);
  const entries: ZipEntry[] = [];
  let at = 0;
  // 적힌 개수가 아니라 실제로 읽히는 만큼만 읽는다 (개수는 상한으로만 쓴다)
  while (at + 46 <= bytes.length && entries.length < max.maxEntries) {
    if (dv.getUint32(at, true) !== CENTRAL) break;
    const hostOs = dv.getUint8(at + 5);
    const flags = dv.getUint16(at + 8, true);
    const method = dv.getUint16(at + 10, true);
    const time = dv.getUint16(at + 12, true);
    const date = dv.getUint16(at + 14, true);
    let compressedSize = dv.getUint32(at + 20, true);
    let size = dv.getUint32(at + 24, true);
    const nameLength = dv.getUint16(at + 28, true);
    const extraLength = dv.getUint16(at + 30, true);
    const commentLength = dv.getUint16(at + 32, true);
    const externalAttrs = dv.getUint32(at + 38, true);
    let offset = dv.getUint32(at + 42, true);
    const nameAt = at + 46;
    const extraAt = nameAt + nameLength;
    const next = extraAt + extraLength + commentLength;
    if (next > bytes.length) throw new ZipError(NOT_ZIP);
    if (size === 0xffffffff || compressedSize === 0xffffffff || offset === 0xffffffff) {
      // zip64 추가 정보(0x0001): 넘친 값만 푼 크기 → 압축 크기 → 위치 순서로 8바이트씩
      let p = extraAt;
      let found = false;
      while (p + 4 <= extraAt + extraLength) {
        const id = dv.getUint16(p, true);
        const length = dv.getUint16(p + 2, true);
        if (id === 0x0001) {
          let q = p + 4;
          const end = Math.min(q + length, extraAt + extraLength);
          const take = () => {
            if (q + 8 > end) throw new ZipError(NOT_ZIP);
            const value = u64(dv, q);
            q += 8;
            return value;
          };
          if (size === 0xffffffff) size = take();
          if (compressedSize === 0xffffffff) compressedSize = take();
          if (offset === 0xffffffff) offset = take();
          found = true;
          break;
        }
        p += 4 + length;
      }
      if (!found) throw new ZipError(NOT_ZIP);
    }
    const path = decodeName(bytes.subarray(nameAt, extraAt), (flags & FLAG_UTF8) !== 0).replace(/\\/g, '/');
    entries.push({ path, kind: entryKind(path, hostOs, externalAttrs), method, encrypted: (flags & FLAG_ENCRYPTED) !== 0, compressedSize, size, mtimeMs: dosTime(date, time), offset });
    at = next;
  }
  return entries;
}

/** 항목의 압축된 내용이 놓인 범위 [start, end). 파일 밖을 가리키면 ZipError */
export async function zipEntryRange(source: ZipSource, entry: Pick<ZipEntry, 'offset' | 'compressedSize'>): Promise<{ start: number; end: number }> {
  if (entry.offset < 0 || entry.offset + 30 > source.size) throw new ZipError(NOT_ZIP);
  const head = view(await source.read(entry.offset, 30));
  if (head.getUint32(0, true) !== LOCAL) throw new ZipError(NOT_ZIP);
  const start = entry.offset + 30 + head.getUint16(26, true) + head.getUint16(28, true);
  const end = start + entry.compressedSize;
  if (end > source.size) throw new ZipError(NOT_ZIP);
  return { start, end };
}
