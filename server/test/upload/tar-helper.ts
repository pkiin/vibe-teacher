import { gzipSync } from 'node:zlib';

/** 테스트용 tar 만들기 (ustar). 실제 저장소가 아니라 합성 항목만 쓴다 */
export interface TarItem {
  path: string;
  data?: string | Buffer;
  /** '0' 파일, '5' 폴더, '2' 심볼릭 링크, 'x' pax 머리말, 'g' 전체 pax 머리말, 'L' GNU 긴 이름 */
  type?: string;
  link?: string;
  mtime?: number;
  /** 머리말에 적을 크기 (본문과 다르게 적어 손상된 파일을 만들 때) */
  size?: number;
}

function octal(value: number, length: number): string {
  return value.toString(8).padStart(length - 1, '0') + '\0';
}

export function tarHeader(item: TarItem, size: number): Buffer {
  const block = Buffer.alloc(512);
  block.write(item.path.slice(0, 100), 0, 'utf8');
  block.write(octal(0o644, 8), 100);
  block.write(octal(0, 8), 108);
  block.write(octal(0, 8), 116);
  block.write(octal(size, 12), 124);
  block.write(octal(item.mtime ?? 1_756_728_000, 12), 136);
  block.write('        ', 148);
  block.write(item.type ?? '0', 156);
  if (item.link) block.write(item.link.slice(0, 100), 157);
  block.write('ustar\0', 257);
  block.write('00', 263);
  let sum = 0;
  for (const byte of block) sum += byte;
  block.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  return block;
}

export function tarOf(items: TarItem[]): Buffer {
  const parts: Buffer[] = [];
  for (const item of items) {
    const data = item.data === undefined ? Buffer.alloc(0) : Buffer.isBuffer(item.data) ? item.data : Buffer.from(item.data, 'utf8');
    parts.push(tarHeader(item, item.size ?? data.length), data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  parts.push(Buffer.alloc(1024));
  return Buffer.concat(parts);
}

export function pax(fields: Record<string, string>): string {
  return Object.entries(fields).map(([key, value]) => {
    const body = ` ${key}=${value}\n`;
    let length = body.length + String(body.length).length;
    if (String(length).length + Buffer.byteLength(body) !== length) length = String(length).length + Buffer.byteLength(body);
    while (String(length).length + Buffer.byteLength(body) !== length) length += 1;
    return `${length}${body}`;
  }).join('');
}

export const tarGz = (items: TarItem[]) => gzipSync(tarOf(items));

export async function* chunks(buffer: Buffer, size = 700): AsyncGenerator<Uint8Array> {
  for (let i = 0; i < buffer.length; i += size) yield buffer.subarray(i, i + size);
}
