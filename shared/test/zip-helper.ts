import { deflateRawSync } from 'node:zlib';

/**
 * 시험용 zip 만들기. 실제 도구가 만드는 모양(UTF-8 표시 유무, 유닉스 권한, zip64)과
 * 일부러 틀리게 적은 값(크기·위치·암호 표시)을 합성 데이터로 재현한다.
 */
export interface ZipItem {
  /** 문자열이면 UTF-8 로 적는다. Buffer 면 그 바이트를 이름으로 그대로 쓴다 (다른 문자 집합 재현) */
  path: string | Buffer;
  data?: string | Buffer;
  /** 압축하지 않고 그대로 넣는다 */
  store?: boolean;
  /** UTF-8 표시를 붙일지 (기본 true) */
  utf8?: boolean;
  /** 주면 유닉스에서 만든 항목으로 적는다 (0o120777 = 심볼릭 링크, 0o100644 = 보통 파일) */
  unixMode?: number;
  encrypted?: boolean;
  /** 압축 방식 번호를 바꿔 적는다 (내용은 그대로) */
  method?: number;
  /** 목록에 적는 푼 크기를 속인다 */
  claimSize?: number;
  /** 목록에 적는 항목 위치를 속인다 */
  claimOffset?: number;
  mtime?: Date;
}

const table = (() => {
  const out = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    out[n] = c >>> 0;
  }
  return out;
})();

function crc32(data: Buffer): number {
  let c = 0xffffffff;
  for (const byte of data) c = table[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dos(date: Date): { time: number; date: number } {
  return {
    time: (date.getUTCHours() << 11) | (date.getUTCMinutes() << 5) | (date.getUTCSeconds() >> 1),
    date: ((date.getUTCFullYear() - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate(),
  };
}

export function zipOf(items: ZipItem[], opts: { comment?: string; zip64?: boolean } = {}): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const item of items) {
    const name = typeof item.path === 'string' ? Buffer.from(item.path, 'utf8') : item.path;
    const data = typeof item.data === 'string' ? Buffer.from(item.data, 'utf8') : item.data ?? Buffer.alloc(0);
    const packed = item.store || !data.length ? data : deflateRawSync(data);
    const method = item.method ?? (item.store || !data.length ? 0 : 8);
    const flags = (item.utf8 === false || typeof item.path !== 'string' ? 0 : 0x0800) | (item.encrypted ? 1 : 0);
    const stamp = dos(item.mtime ?? new Date(Date.UTC(2026, 8, 2, 10, 0, 0)));
    const crc = crc32(data);
    const size = item.claimSize ?? data.length;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(stamp.time, 10);
    local.writeUInt16LE(stamp.date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, packed);

    // zip64: 넘친 값 자리에 0xffffffff 를 적고 진짜 값을 추가 정보에 8바이트씩 넣는다
    const extra = opts.zip64 ? Buffer.alloc(28) : Buffer.alloc(0);
    if (opts.zip64) {
      extra.writeUInt16LE(0x0001, 0);
      extra.writeUInt16LE(24, 2);
      extra.writeBigUInt64LE(BigInt(size), 4);
      extra.writeBigUInt64LE(BigInt(packed.length), 12);
      extra.writeBigUInt64LE(BigInt(item.claimOffset ?? offset), 20);
    }
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(item.unixMode !== undefined ? (3 << 8) | 20 : 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(stamp.time, 12);
    central.writeUInt16LE(stamp.date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(opts.zip64 ? 0xffffffff : packed.length, 20);
    central.writeUInt32LE(opts.zip64 ? 0xffffffff : size, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(extra.length, 30);
    central.writeUInt32LE(item.unixMode !== undefined ? (item.unixMode << 16) >>> 0 : 0, 38);
    central.writeUInt32LE(opts.zip64 ? 0xffffffff : item.claimOffset ?? offset, 42);
    centrals.push(central, name, extra);
    offset += 30 + name.length + packed.length;
  }
  const directory = Buffer.concat(centrals);
  const comment = Buffer.from(opts.comment ?? '', 'utf8');
  const tail: Buffer[] = [];
  if (opts.zip64) {
    const end64 = Buffer.alloc(56);
    end64.writeUInt32LE(0x06064b50, 0);
    end64.writeBigUInt64LE(44n, 4);
    end64.writeUInt16LE(45, 12);
    end64.writeUInt16LE(45, 14);
    end64.writeBigUInt64LE(BigInt(items.length), 24);
    end64.writeBigUInt64LE(BigInt(items.length), 32);
    end64.writeBigUInt64LE(BigInt(directory.length), 40);
    end64.writeBigUInt64LE(BigInt(offset), 48);
    const locator = Buffer.alloc(20);
    locator.writeUInt32LE(0x07064b50, 0);
    locator.writeBigUInt64LE(BigInt(offset + directory.length), 8);
    locator.writeUInt32LE(1, 16);
    tail.push(end64, locator);
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(opts.zip64 ? 0xffff : items.length, 8);
  end.writeUInt16LE(opts.zip64 ? 0xffff : items.length, 10);
  end.writeUInt32LE(opts.zip64 ? 0xffffffff : directory.length, 12);
  end.writeUInt32LE(opts.zip64 ? 0xffffffff : offset, 16);
  end.writeUInt16LE(comment.length, 20);
  return Buffer.concat([...locals, directory, ...tail, end, comment]);
}

/** Buffer 를 아무 위치나 읽는 원본으로 */
export const bufferSource = (buffer: Buffer) => ({ size: buffer.length, read: async (offset: number, length: number) => new Uint8Array(buffer.subarray(offset, offset + length)) });
