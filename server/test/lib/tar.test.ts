import { describe, expect, it } from 'vitest';
import { readTar, TarError, type TarEntry } from '../../src/lib/tar';
import { chunks, pax, tarOf } from '../upload/tar-helper';

async function collect(buffer: Buffer, want: (e: TarEntry) => boolean = () => true, size = 700) {
  const files: Record<string, string> = {};
  const seen: TarEntry[] = [];
  const globals: Record<string, string>[] = [];
  await readTar(chunks(buffer, size), {
    want: (e) => { seen.push(e); return want(e); },
    onFile: async (e, data) => { files[e.path] = data.toString('utf8'); },
    onGlobal: (fields) => globals.push(fields),
  });
  return { files, seen, globals };
}

describe('tar reader', () => {
  it('reads files across chunk boundaries and reports folders without content', async () => {
    const big = 'x'.repeat(1500);
    const tar = tarOf([{ path: 'repo/', type: '5' }, { path: 'repo/a.txt', data: 'hello' }, { path: 'repo/src/big.ts', data: big, mtime: 1_700_000_000 }]);
    for (const size of [1, 7, 512, 513, 100_000]) {
      const { files } = await collect(tar, undefined, size);
      expect(files).toEqual({ 'repo/a.txt': 'hello', 'repo/src/big.ts': big });
    }
  });

  it('never hands out link or device content and keeps reading after them', async () => {
    const tar = tarOf([
      { path: 'repo/link', type: '2', link: '/etc/passwd' },
      { path: 'repo/hard', type: '1', link: 'repo/a.txt' },
      { path: 'repo/dev', type: '3' },
      { path: 'repo/a.txt', data: 'ok' },
    ]);
    const { files, seen } = await collect(tar);
    expect(files).toEqual({ 'repo/a.txt': 'ok' });
    // 링크는 want 를 묻지도 않는다
    expect(seen.map((e) => e.path)).toEqual(['repo/a.txt']);
  });

  it('applies pax paths, sizes and global comments, and GNU long names', async () => {
    const long = `repo/${'d'.repeat(120)}/file.ts`;
    const tar = tarOf([
      { path: 'pax_global_header', type: 'g', data: pax({ comment: 'a'.repeat(40) }) },
      { path: 'PaxHeader', type: 'x', data: pax({ path: long, mtime: '1700000000.5' }) },
      { path: 'short', data: 'pax-body' },
      { path: '././@LongLink', type: 'L', data: `repo/${'g'.repeat(130)}.ts\0` },
      { path: 'short2', data: 'gnu-body' },
      { path: 'repo/plain.ts', data: 'plain' },
    ]);
    const { files, seen, globals } = await collect(tar);
    expect(files[long]).toBe('pax-body');
    expect(files[`repo/${'g'.repeat(130)}.ts`]).toBe('gnu-body');
    expect(files['repo/plain.ts']).toBe('plain');
    expect(seen[0]?.mtimeMs).toBe(1_700_000_000_500);
    expect(globals).toEqual([{ comment: 'a'.repeat(40) }]);
  });

  it('skips unwanted files without buffering them', async () => {
    const tar = tarOf([{ path: 'repo/skip.bin', data: Buffer.alloc(5000, 1) }, { path: 'repo/keep.ts', data: 'keep' }]);
    const { files } = await collect(tar, (e) => !e.path.endsWith('.bin'));
    expect(files).toEqual({ 'repo/keep.ts': 'keep' });
  });

  it('rejects damaged or truncated archives', async () => {
    const tar = tarOf([{ path: 'repo/a.txt', data: 'hello' }]);
    const broken = Buffer.from(tar);
    broken[0] = broken[0]! ^ 0xff;
    await expect(collect(broken)).rejects.toBeInstanceOf(TarError);
    await expect(collect(tarOf([{ path: 'repo/a.txt', data: 'hello', size: 9000 }]))).rejects.toBeInstanceOf(TarError);
    await expect(collect(Buffer.from('not a tar file at all'.repeat(40)))).rejects.toBeInstanceOf(TarError);
  });
});
