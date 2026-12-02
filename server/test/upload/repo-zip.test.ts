import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { RepoFetchError } from '../../src/upload/repo-fetch';
import { extractRepoZip, repoZipLimit } from '../../src/upload/repo-zip';
import { zipOf, type ZipItem } from '../../../shared/test/zip-helper';

async function listFiles(dir: string, base = dir): Promise<string[]> {
  const out: string[] = [];
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await listFiles(full, base)));
    else out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out.sort();
}

/** 합성 zip 을 임시 파일로 쓰고 새 폴더에 푼다 */
async function unzip(items: ZipItem[] | Buffer, limits: Parameters<typeof extractRepoZip>[2] = {}) {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'vt-zip-'));
  const zipPath = path.join(work, 'upload.zip');
  const dest = path.join(work, 'tree');
  await fs.mkdir(dest);
  await fs.writeFile(zipPath, Buffer.isBuffer(items) ? items : zipOf(items));
  return { work, dest, run: () => extractRepoZip(zipPath, dest, limits) };
}

describe('올린 코드 zip 풀기', () => {
  it('폴더 하나에 든 저장소를 풀고, 링크·비밀 파일·밖을 가리키는 경로는 쓰지 않는다', async () => {
    const t = await unzip([
      { path: 'app-main/' },
      { path: 'app-main/README.md', data: '# 합성 앱\n', mtime: new Date(Date.UTC(2026, 0, 2, 3, 4, 6)) },
      { path: 'app-main/src/index.ts', data: 'export const x = 1;\n', unixMode: 0o100644 },
      { path: 'app-main/src/empty.ts', data: '' },
      { path: 'app-main/.env', data: 'SECRET=never-written\n' },
      { path: 'app-main/.env.example', data: 'API_URL=\n' },
      { path: 'app-main/deploy/server.pem', data: 'PRIVATE' },
      { path: 'app-main/node_modules/pkg/index.js', data: 'module.exports = 1' },
      { path: 'app-main/.git/config', data: '[core]' },
      { path: 'app-main/link.ts', data: '/etc/passwd', unixMode: 0o120777, store: true },
      { path: 'app-main/device', data: 'x', unixMode: 0o020644 },
      { path: 'app-main/../../escape.ts', data: 'escape' },
      { path: 'app-main/sub/../../up.ts', data: 'escape' },
      { path: 'app-main/locked.ts', data: 'secret', encrypted: true },
      { path: 'app-main/odd.ts', data: 'x', method: 12 },
      { path: 'app-main/big.bin', data: Buffer.alloc(4000, 7) },
      // macOS·Windows 가 끼워 넣는 꾸러미 정보는 코드가 아니다 (건너뛴 수에도 넣지 않는다)
      { path: '__MACOSX/app-main/._README.md', data: 'resource fork' },
      { path: 'app-main/.DS_Store', data: 'x' },
    ], { limits: { maxFileBytes: 1000 } });
    const result = await t.run();
    expect(await listFiles(t.dest)).toEqual(['.env.example', 'README.md', 'src/empty.ts', 'src/index.ts']);
    // README 13 + index.ts 20 + .env.example 9 바이트. 건너뛴 것: .env, pem, node_modules, .git, 링크, 장치, 밖을 가리키는 경로 2, 암호, 모르는 방식, 큰 파일
    expect(result).toEqual({ files: 4, bytes: 42, skipped: 11 });
    expect(await fs.readFile(path.join(t.dest, 'README.md'), 'utf8')).toBe('# 합성 앱\n');
    // 같은 zip 을 다시 올려도 저장소 지문이 바뀌지 않게 적힌 수정 시각을 그대로 쓴다
    expect(Math.round((await fs.stat(path.join(t.dest, 'README.md'))).mtimeMs)).toBe(Date.UTC(2026, 0, 2, 3, 4, 6));
    expect(await fs.readdir(t.work)).toEqual(['tree', 'upload.zip']);
    if (process.platform !== 'win32') {
      expect((await fs.stat(path.join(t.dest, 'README.md'))).mode & 0o077).toBe(0);
      expect((await fs.lstat(path.join(t.dest, 'src'))).isSymbolicLink()).toBe(false);
    }
  }, 20_000);

  it('맨 위 폴더가 없는 zip(내용만 골라 압축한 파일)은 그대로 풀고, 맨 위 폴더는 한 겹만 벗긴다', async () => {
    const flat = await unzip([{ path: 'README.md', data: 'a' }, { path: 'src/app.ts', data: 'b' }, { path: './docs/guide.md', data: 'c' }]);
    await flat.run();
    expect(await listFiles(flat.dest)).toEqual(['README.md', 'docs/guide.md', 'src/app.ts']);

    // 폴더 하나와 맨 위 파일이 같이 있으면 벗기지 않는다
    const mixed = await unzip([{ path: 'app/src/a.ts', data: 'a' }, { path: 'notes.md', data: 'b' }]);
    await mixed.run();
    expect(await listFiles(mixed.dest)).toEqual(['app/src/a.ts', 'notes.md']);

    const nested = await unzip([{ path: 'outer/app/src/a.ts', data: 'a' }, { path: 'outer/app/README.md', data: 'b' }]);
    await nested.run();
    expect(await listFiles(nested.dest)).toEqual(['app/README.md', 'app/src/a.ts']);

    // 맨 위가 '..' 인 zip 은 벗기지 않고 그 항목을 쓰지 않는다
    const up = await unzip([{ path: '../a.ts', data: 'a' }, { path: '../b/c.ts', data: 'b' }]);
    await expect(up.run()).rejects.toThrow(/찾지 못했어요/);
    expect(await fs.readdir(path.dirname(up.dest))).toEqual(['tree', 'upload.zip']);
  });

  it('Windows 에서 만든 zip 의 역슬래시 경로와 한글 이름을 읽는다', async () => {
    // '문서/설명.md' 를 EUC-KR 로 적은 이름 (UTF-8 표시 없음)
    const eucKr = Buffer.from([0xb9, 0xae, 0xbc, 0xad, 0x2f, 0xbc, 0xb3, 0xb8, 0xed, 0x2e, 0x6d, 0x64]);
    const t = await unzip([{ path: 'src\\lib\\util.ts', data: 'a' }, { path: eucKr, data: 'b' }, { path: 'C:\\Users\\me\\abs.ts', data: 'c' }, { path: 'README.md', data: 'd' }]);
    const result = await t.run();
    expect(await listFiles(t.dest)).toEqual(['README.md', 'src/lib/util.ts', '문서/설명.md']);
    expect(result.skipped).toBe(1);
  });

  it('파일 수·합계·파일 하나의 상한에서 멈추고, 적힌 크기를 속인 압축 폭탄을 풀지 않는다', async () => {
    const many: ZipItem[] = Array.from({ length: 30 }, (_, i) => ({ path: `r/f${i}.ts`, data: 'x'.repeat(400) }));
    const byCount = await unzip(many, { limits: { maxFiles: 5 } });
    expect(await byCount.run()).toMatchObject({ files: 5, skipped: 25 });
    expect(await listFiles(byCount.dest)).toHaveLength(5);
    const byBytes = await unzip(many, { limits: { maxTreeBytes: 1000 } });
    expect((await byBytes.run()).files).toBe(2);

    // 3MB 짜리를 "10바이트"라고 적은 항목: 푸는 동안 파일 하나의 상한에서 멈추고 쓰지 않는다
    const bomb = await unzip([{ path: 'r/ok.ts', data: 'export {}' }, { path: 'r/bomb.ts', data: Buffer.alloc(3_000_000), claimSize: 10 }], { limits: { maxFileBytes: 100_000 } });
    expect(await bomb.run()).toEqual({ files: 1, bytes: 9, skipped: 1 });
    expect(await listFiles(bomb.dest)).toEqual(['ok.ts']);
    // 그대로 저장한 항목도 적힌 크기가 아니라 실제 크기로 본다
    const stored = await unzip([{ path: 'r/ok.ts', data: 'export {}' }, { path: 'r/raw.bin', data: Buffer.alloc(300_000, 1), store: true, claimSize: 10 }], { limits: { maxFileBytes: 100_000 } });
    expect(await stored.run()).toEqual({ files: 1, bytes: 9, skipped: 1 });

    // 같은 내용을 가리키는 항목을 많이 늘어놓아도(겹친 항목) 합계 상한까지만 쓴다
    const overlapped = await unzip(Array.from({ length: 200 }, (_, i) => ({ path: `r/copy${i}.ts`, data: 'y'.repeat(50_000), claimOffset: 0 })), { limits: { maxTreeBytes: 1_000_000 } });
    const got = await overlapped.run();
    expect(got.files).toBe(20);
    expect(got.bytes).toBeLessThanOrEqual(1_000_000);
  });

  it('zip 이 아니거나 손상된 파일, 코드가 없는 zip 은 사유를 알리고 아무것도 남기지 않는다', async () => {
    for (const bad of [Buffer.from('<html>not a zip</html>'.repeat(20)), Buffer.alloc(0), zipOf([{ path: 'r/a.ts', data: 'x' }]).subarray(0, 40)]) {
      const t = await unzip(bad);
      await expect(t.run()).rejects.toBeInstanceOf(RepoFetchError);
      expect(await listFiles(t.dest)).toEqual([]);
    }
    const onlySecrets = await unzip([{ path: 'r/.env', data: 'A=1' }, { path: 'r/id_rsa', data: 'KEY' }]);
    await expect(onlySecrets.run()).rejects.toThrow(/찾지 못했어요/);
    // 항목 위치를 속인 zip: 읽히지 않는 항목이 계속 나오면 멈춘다
    const broken = await unzip(Array.from({ length: 150 }, (_, i) => ({ path: `r/f${i}.ts`, data: 'x', claimOffset: 5 })));
    await expect(broken.run()).rejects.toThrow(/손상/);
    const few = await unzip([{ path: 'r/ok.ts', data: 'ok' }, { path: 'r/bad.ts', data: 'x', claimOffset: 5 }]);
    expect(await few.run()).toEqual({ files: 1, bytes: 2, skipped: 1 });
  });

  it('올릴 수 있는 zip 크기는 주소로 받는 압축 파일 상한과 같고 풀어 둘 크기를 넘지 않는다', () => {
    expect(repoZipLimit(150 * 1024 * 1024)).toBe(100 * 1024 * 1024);
    expect(repoZipLimit(20 * 1024 * 1024)).toBe(20 * 1024 * 1024);
  });
});
