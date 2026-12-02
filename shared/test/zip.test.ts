import { inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { readZipEntries, ZipError, zipEntryRange, type ZipEntry } from '../src/zip';
import { bufferSource, zipOf } from './zip-helper';

/** 항목 하나를 풀어 본다 (목록과 위치가 실제 내용과 맞는지) */
async function contentOf(zip: Buffer, entry: ZipEntry): Promise<string> {
  const { start, end } = await zipEntryRange(bufferSource(zip), entry);
  const packed = zip.subarray(start, end);
  return (entry.method === 0 ? packed : inflateRawSync(packed)).toString('utf8');
}

describe('zip 목록 읽기', () => {
  it('파일·폴더·링크를 구분하고 내용의 위치를 정확히 알려 준다', async () => {
    const zip = zipOf([
      { path: 'app-main/' },
      { path: 'app-main/README.md', data: '# 합성 앱\n', mtime: new Date(Date.UTC(2026, 0, 2, 3, 4, 6)) },
      { path: 'app-main/src/index.ts', data: 'export const x = 1;\n'.repeat(50), unixMode: 0o100644 },
      { path: 'app-main/stored.txt', data: '그대로 저장', store: true },
      { path: 'app-main/link', data: '/etc/passwd', unixMode: 0o120777, store: true },
      { path: 'app-main/dir-by-mode', unixMode: 0o040755 },
      { path: 'app-main/device', unixMode: 0o020644 },
      { path: 'app-main/locked.txt', data: 'secret', encrypted: true },
      { path: 'app-main/odd.bin', data: 'x', method: 12 },
    ], { comment: '합성 zip 설명글' });
    const entries = await readZipEntries(bufferSource(zip));
    expect(entries.map((e) => `${e.kind}:${e.path}`)).toEqual([
      'dir:app-main/', 'file:app-main/README.md', 'file:app-main/src/index.ts', 'file:app-main/stored.txt', 'link:app-main/link',
      'dir:app-main/dir-by-mode', 'other:app-main/device', 'file:app-main/locked.txt', 'file:app-main/odd.bin',
    ]);
    const byPath = new Map(entries.map((e) => [e.path, e]));
    expect(byPath.get('app-main/README.md')).toMatchObject({ method: 8, size: 13, encrypted: false, mtimeMs: Date.UTC(2026, 0, 2, 3, 4, 6) });
    expect(await contentOf(zip, byPath.get('app-main/README.md')!)).toBe('# 합성 앱\n');
    expect(await contentOf(zip, byPath.get('app-main/src/index.ts')!)).toBe('export const x = 1;\n'.repeat(50));
    expect(byPath.get('app-main/stored.txt')).toMatchObject({ method: 0 });
    expect(await contentOf(zip, byPath.get('app-main/stored.txt')!)).toBe('그대로 저장');
    expect(byPath.get('app-main/locked.txt')?.encrypted).toBe(true);
    expect(byPath.get('app-main/odd.bin')?.method).toBe(12);
  });

  it('이름을 UTF-8 로, 표시가 없으면 한국어 Windows 문자 집합으로도 읽고 역슬래시를 바꾼다', async () => {
    // '문서/설명.md' 를 EUC-KR 로 적은 바이트 (UTF-8 로는 읽히지 않는다)
    const eucKr = Buffer.from([0xb9, 0xae, 0xbc, 0xad, 0x2f, 0xbc, 0xb3, 0xb8, 0xed, 0x2e, 0x6d, 0x64]);
    const zip = zipOf([
      { path: '문서/읽어보기.md', data: 'a' },
      { path: '문서/표시없음.md', data: 'b', utf8: false },
      { path: eucKr, data: 'c' },
      { path: 'win\\style\\path.ts', data: 'd' },
      { path: Buffer.from([0xff, 0xfe, 0x2e, 0x74, 0x78, 0x74]), data: 'e' },
    ]);
    const paths = (await readZipEntries(bufferSource(zip))).map((e) => e.path);
    expect(paths.slice(0, 4)).toEqual(['문서/읽어보기.md', '문서/표시없음.md', '문서/설명.md', 'win/style/path.ts']);
    // 어떤 문자 집합으로도 읽히지 않는 이름은 바이트 그대로 (예외를 던지지 않는다)
    expect(paths[4]).toBe('ÿþ.txt');
  });

  it('위험한 경로도 글자 그대로 돌려준다 (검사는 쓰는 쪽이 한다)', async () => {
    const zip = zipOf([{ path: '../../escape.ts', data: 'x' }, { path: '/abs/escape.ts', data: 'x' }, { path: 'a/../../b.ts', data: 'x' }]);
    expect((await readZipEntries(bufferSource(zip))).map((e) => e.path)).toEqual(['../../escape.ts', '/abs/escape.ts', 'a/../../b.ts']);
  });

  it('큰 zip 형식(zip64)의 목록도 읽는다', async () => {
    const zip = zipOf([{ path: 'r/a.ts', data: 'export const a = 1;\n' }, { path: 'r/b.ts', data: 'export const b = 2;\n', store: true }], { zip64: true });
    const entries = await readZipEntries(bufferSource(zip));
    expect(entries.map((e) => [e.path, e.size])).toEqual([['r/a.ts', 20], ['r/b.ts', 20]]);
    expect(await contentOf(zip, entries[0]!)).toBe('export const a = 1;\n');
    expect(await contentOf(zip, entries[1]!)).toBe('export const b = 2;\n');
  });

  it('zip 이 아닌 파일·잘린 파일·파일 밖을 가리키는 값은 ZipError 로 알린다', async () => {
    const zip = zipOf([{ path: 'r/a.ts', data: 'export const a = 1;\n' }]);
    for (const bad of [Buffer.alloc(0), Buffer.from('PK'), Buffer.from('<html>not a zip</html>'.repeat(10)), zip.subarray(0, zip.length - 30), zip.subarray(40)]) {
      await expect(readZipEntries(bufferSource(bad)), `${bad.length}바이트`).rejects.toBeInstanceOf(ZipError);
    }
    // 항목 위치가 파일 밖이거나 항목 머리가 아닌 곳이면 내용 범위를 주지 않는다
    const lying = zipOf([{ path: 'r/a.ts', data: 'x', claimOffset: 9_000_000 }, { path: 'r/b.ts', data: 'y', claimOffset: 3 }]);
    for (const entry of await readZipEntries(bufferSource(lying))) await expect(zipEntryRange(bufferSource(lying), entry)).rejects.toBeInstanceOf(ZipError);
    const [first] = await readZipEntries(bufferSource(zip));
    await expect(zipEntryRange(bufferSource(zip), { ...first!, compressedSize: 9_000_000 })).rejects.toBeInstanceOf(ZipError);
  });

  it('항목이 너무 많으면 읽지 않는다', async () => {
    const zip = zipOf(Array.from({ length: 30 }, (_, i) => ({ path: `r/f${i}.ts`, data: 'x' })));
    await expect(readZipEntries(bufferSource(zip), { maxEntries: 10 })).rejects.toThrow(/너무 많아요/);
    await expect(readZipEntries(bufferSource(zip), { maxDirectoryBytes: 100 })).rejects.toThrow(/너무 많아요/);
    expect(await readZipEntries(bufferSource(zip), { maxEntries: 30 })).toHaveLength(30);
  });
});
