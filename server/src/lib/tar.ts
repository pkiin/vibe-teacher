/**
 * 외부 명령 없이 tar 스트림을 읽는다 (ustar · pax · GNU 긴 이름).
 * 파일을 만들지 않고 항목만 넘겨 주므로, 어디에 무엇을 쓸지는 부르는 쪽이 정한다.
 * 심볼릭 링크·하드 링크·장치 파일은 type 으로만 알리고 내용을 넘기지 않는다.
 */

export interface TarEntry {
  /** 압축 파일에 적힌 경로 그대로 (검사·정리는 부르는 쪽) */
  path: string;
  type: 'file' | 'dir' | 'link' | 'other';
  size: number;
  mtimeMs: number;
}

export interface TarHandlers {
  /** 이 파일의 내용을 받을지. false 면 읽지 않고 건너뛴다 */
  want(entry: TarEntry): boolean;
  onFile(entry: TarEntry, data: Buffer): Promise<void>;
  /** 전체 pax 머리말 (GitHub 는 comment 에 커밋을 적는다) */
  onGlobal?(fields: Record<string, string>): void;
}

const BLOCK = 512;
const MAX_META = 1024 * 1024;

export class TarError extends Error {}

class Reader {
  private chunks: Buffer[] = [];
  private size = 0;
  private ended = false;
  private readonly it: AsyncIterator<Uint8Array>;

  constructor(source: AsyncIterable<Uint8Array>) {
    this.it = source[Symbol.asyncIterator]();
  }

  private async pull(): Promise<boolean> {
    if (this.ended) return false;
    const next = await this.it.next();
    if (next.done) {
      this.ended = true;
      return false;
    }
    if (next.value.length) {
      this.chunks.push(Buffer.isBuffer(next.value) ? next.value : Buffer.from(next.value));
      this.size += next.value.length;
    }
    return true;
  }

  /** 정확히 n 바이트. 그 전에 끝나면 null */
  async take(n: number): Promise<Buffer | null> {
    while (this.size < n) if (!(await this.pull())) return null;
    const all = this.chunks.length === 1 ? this.chunks[0]! : Buffer.concat(this.chunks);
    const head = all.subarray(0, n);
    const rest = all.subarray(n);
    this.chunks = rest.length ? [rest] : [];
    this.size = rest.length;
    return head;
  }

  /** n 바이트를 모으지 않고 버린다 */
  async skip(n: number): Promise<boolean> {
    let left = n;
    while (left > 0) {
      if (!this.size && !(await this.pull())) return false;
      const first = this.chunks[0];
      if (!first) continue;
      if (first.length <= left) {
        left -= first.length;
        this.size -= first.length;
        this.chunks.shift();
      } else {
        this.chunks[0] = first.subarray(left);
        this.size -= left;
        left = 0;
      }
    }
    return true;
  }
}

function text(block: Buffer, start: number, length: number): string {
  const slice = block.subarray(start, start + length);
  const end = slice.indexOf(0);
  return slice.subarray(0, end < 0 ? slice.length : end).toString('utf8');
}

function number(block: Buffer, start: number, length: number): number {
  const first = block[start] ?? 0;
  if (first & 0x80) {
    // base-256 (GNU): 아주 큰 값. 안전한 정수 범위를 넘으면 읽지 않는다
    let value = 0;
    for (let i = start + 1; i < start + length; i++) {
      value = value * 256 + (block[i] ?? 0);
      if (!Number.isSafeInteger(value)) throw new TarError('tar 항목 크기가 너무 큽니다');
    }
    return value;
  }
  const raw = text(block, start, length).trim();
  if (!raw) return 0;
  if (!/^[0-7]+$/.test(raw)) throw new TarError('tar 머리말을 읽을 수 없습니다');
  return parseInt(raw, 8);
}

function checksumOk(block: Buffer): boolean {
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 32 : (block[i] ?? 0);
  try {
    return number(block, 148, 8) === sum;
  } catch {
    return false;
  }
}

/** pax 기록: "<길이> key=value\n" 의 반복 */
function parsePax(data: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  let pos = 0;
  while (pos < data.length) {
    const space = data.indexOf(32, pos);
    if (space < 0) break;
    const length = Number(data.subarray(pos, space).toString('ascii'));
    if (!Number.isInteger(length) || length <= 0 || pos + length > data.length) break;
    const record = data.subarray(space + 1, pos + length - 1).toString('utf8');
    const eq = record.indexOf('=');
    if (eq > 0) out[record.slice(0, eq)] = record.slice(eq + 1);
    pos += length;
  }
  return out;
}

const padding = (size: number) => (BLOCK - (size % BLOCK)) % BLOCK;

export async function readTar(source: AsyncIterable<Uint8Array>, handlers: TarHandlers): Promise<{ entries: number }> {
  const reader = new Reader(source);
  let entries = 0;
  let pax: Record<string, string> = {};
  let longName: string | null = null;

  for (;;) {
    const block = await reader.take(BLOCK);
    if (!block) break;
    if (block.every((byte) => byte === 0)) break;
    if (!checksumOk(block)) throw new TarError('tar 형식이 아니거나 손상된 압축 파일입니다');
    const flag = String.fromCharCode(block[156] ?? 0);
    let size = number(block, 124, 12);

    if (flag === 'x' || flag === 'g' || flag === 'L' || flag === 'K') {
      if (size > MAX_META) throw new TarError('tar 머리말이 너무 큽니다');
      const data = await reader.take(size);
      if (!data || !(await reader.skip(padding(size)))) throw new TarError('압축 파일이 중간에 끊겼습니다');
      if (flag === 'x') pax = parsePax(data);
      else if (flag === 'g') handlers.onGlobal?.(parsePax(data));
      else if (flag === 'L') longName = data.toString('utf8').replace(/\0+$/, '');
      continue;
    }

    const prefix = text(block, 345, 155);
    const name = text(block, 0, 100);
    const entryPath = pax.path ?? longName ?? (prefix ? `${prefix}/${name}` : name);
    if (pax.size !== undefined) {
      const paxSize = Number(pax.size);
      if (!Number.isSafeInteger(paxSize) || paxSize < 0) throw new TarError('tar 항목 크기를 읽을 수 없습니다');
      size = paxSize;
    }
    const mtimeSec = pax.mtime !== undefined && Number.isFinite(Number(pax.mtime)) ? Number(pax.mtime) : number(block, 136, 12);
    pax = {};
    longName = null;

    const type: TarEntry['type'] = flag === '0' || flag === '\0' || flag === '7' ? 'file' : flag === '5' ? 'dir' : flag === '1' || flag === '2' ? 'link' : 'other';
    // 링크·폴더·장치 항목은 본문이 없다 (머리말의 크기를 믿지 않는다)
    const bodySize = type === 'file' || type === 'other' ? size : 0;
    const entry: TarEntry = { path: entryPath, type, size: bodySize, mtimeMs: Math.round(mtimeSec * 1000) };
    entries += 1;
    if (type === 'file' && handlers.want(entry)) {
      const data = await reader.take(bodySize);
      if (!data) throw new TarError('압축 파일이 중간에 끊겼습니다');
      // take 가 돌려준 조각은 다음 읽기와 버퍼를 공유할 수 있으므로 복사해 넘긴다
      await handlers.onFile(entry, Buffer.from(data));
    } else if (!(await reader.skip(bodySize))) {
      throw new TarError('압축 파일이 중간에 끊겼습니다');
    }
    if (!(await reader.skip(padding(bodySize)))) throw new TarError('압축 파일이 중간에 끊겼습니다');
  }
  return { entries };
}
