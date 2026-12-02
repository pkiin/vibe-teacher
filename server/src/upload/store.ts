import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { PROVIDERS, type ProjectRepoLink, type Provider, type UploadFileResult } from '@vibe-teacher/shared';
import { isInside, readJsonSafe, writeJsonAtomic } from '../lib/fsx';
import { sha1 } from '../lib/hash';
import { KeyedMutex, safeSegment } from '../storage/store';
import { planUpload, UPLOAD_HEAD_BYTES, UPLOAD_SOURCE_DIRS } from './detect';
import { uploadAccountId, uploadOwnerDir } from './owner';

/**
 * 사용자가 올린 대화 기록과 연결한 저장소의 사본을 앱 저장소(VIBE_TEACHER_HOME/uploads) 아래에만 둔다.
 *   uploads/<주인 폴더>/meta.json                 계정 id·표시 이름
 *   uploads/<주인 폴더>/sessions/<도구>/...        어댑터가 읽는 폴더 구조 그대로
 *   uploads/<주인 폴더>/repos.json                프로젝트 → 연결한 저장소
 *   uploads/<주인 폴더>/repos/<프로젝트 id>/tree   받아 온(또는 zip 으로 올린) 저장소 파일
 *   uploads/<주인 폴더>/tmp/                      받는 중인 파일 (기록 파일, 저장소 zip). 다 쓰면 지운다
 * 원본은 Supabase 로 보내지 않고, 폴더는 0700·파일은 0600 으로 만든다.
 */

export interface UploadLimitSettings {
  enabled: boolean;
  maxFileBytes: number;
  maxTotalBytes: number;
  maxRepoBytes: number;
}

export interface UploadOwner {
  key: string;
  label: string;
}

export interface UploadAccountInfo {
  accountId: string;
  label: string;
  /** 주인 폴더 (절대 경로) */
  dir: string;
  sources: { provider: Provider; path: string }[];
  links: Record<string, ProjectRepoLink>;
}

interface MetaFile {
  version: 1;
  accountId: string;
  label: string;
  createdAt: string;
}

interface LinksFile {
  version: 1;
  links: Record<string, ProjectRepoLink>;
}

export class UploadQuotaError extends Error {}

const OWNER_DIR = /^u-[0-9a-f]{24}$/;
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;
const STALE_TMP_MS = 60 * 60 * 1000;

async function dirUsage(dir: string): Promise<{ bytes: number; files: number }> {
  let bytes = 0;
  let files = 0;
  let entries: fs.Dirent[];
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return { bytes, files };
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const inner = await dirUsage(full);
      bytes += inner.bytes;
      files += inner.files;
    } else if (entry.isFile()) {
      try {
        bytes += (await fsp.stat(full)).size;
        files += 1;
      } catch {
        // 지워지는 중인 파일은 세지 않는다
      }
    }
  }
  return { bytes, files };
}

export class UploadStore {
  readonly root: string;
  private readonly mutex = new KeyedMutex();
  private usageCache = new Map<string, { bytes: number; files: number }>();
  private cleaned = new Set<string>();

  constructor(home: string, private readonly settings: () => UploadLimitSettings) {
    this.root = path.join(home, 'uploads');
  }

  limits(): UploadLimitSettings {
    return this.settings();
  }

  ownerDir(ownerKey: string): string {
    return path.join(this.root, uploadOwnerDir(ownerKey));
  }

  private sessionsDir(ownerDir: string): string {
    return path.join(ownerDir, 'sessions');
  }

  sourceDir(ownerDir: string, provider: Provider): string {
    return path.join(this.sessionsDir(ownerDir), ...UPLOAD_SOURCE_DIRS[provider]);
  }

  /** 받아 온 저장소 파일이 놓이는 폴더. 연결하기 전에는 없는 경로다 */
  repoTree(ownerDir: string, projectId: string): string {
    return path.join(ownerDir, 'repos', safeSegment(projectId, '프로젝트 ID'), 'tree');
  }

  /** 주인별로 순서대로 실행한다 (용량 계산과 저장소 교체가 겹치지 않게) */
  lock<T>(ownerKey: string, fn: () => Promise<T>): Promise<T> {
    return this.mutex.run(ownerKey, fn);
  }

  /** 인덱스가 읽을 올린 기록 계정 목록. 폴더 이름과 meta.json 이 맞는 것만 */
  async accounts(): Promise<UploadAccountInfo[]> {
    let names: string[];
    try {
      names = (await fsp.readdir(this.root, { withFileTypes: true })).filter((e) => e.isDirectory() && OWNER_DIR.test(e.name)).map((e) => e.name).sort();
    } catch {
      return [];
    }
    const out: UploadAccountInfo[] = [];
    for (const name of names) {
      const dir = path.join(this.root, name);
      const meta = await readJsonSafe<MetaFile>(path.join(dir, 'meta.json'));
      if (!meta || meta.version !== 1 || typeof meta.accountId !== 'string' || !/^[0-9a-f]{12}$/.test(meta.accountId)) continue;
      const sources: UploadAccountInfo['sources'] = [];
      for (const provider of PROVIDERS) {
        const source = this.sourceDir(dir, provider);
        try {
          if ((await fsp.stat(source)).isDirectory()) sources.push({ provider, path: source });
        } catch {
          // 그 도구의 기록을 올린 적이 없다
        }
      }
      out.push({ accountId: meta.accountId, label: typeof meta.label === 'string' && meta.label ? meta.label : '올린 기록', dir, sources, links: await this.readLinks(dir) });
    }
    return out;
  }

  private async readLinks(ownerDir: string): Promise<Record<string, ProjectRepoLink>> {
    const file = await readJsonSafe<LinksFile>(path.join(ownerDir, 'repos.json'));
    return file?.version === 1 && file.links && typeof file.links === 'object' ? file.links : {};
  }

  links(ownerKey: string): Promise<Record<string, ProjectRepoLink>> {
    return this.readLinks(this.ownerDir(ownerKey));
  }

  async setLink(ownerKey: string, projectId: string, link: ProjectRepoLink | null): Promise<void> {
    const dir = this.ownerDir(ownerKey);
    const links = await this.readLinks(dir);
    if (link) links[safeSegment(projectId, '프로젝트 ID')] = link;
    else delete links[projectId];
    await writeJsonAtomic(path.join(dir, 'repos.json'), { version: 1, links } satisfies LinksFile, { mode: FILE_MODE });
  }

  private async ensureOwner(owner: UploadOwner): Promise<string> {
    const dir = this.ownerDir(owner.key);
    await fsp.mkdir(this.root, { recursive: true, mode: DIR_MODE });
    await fsp.mkdir(dir, { recursive: true, mode: DIR_MODE });
    const metaFile = path.join(dir, 'meta.json');
    if (!(await readJsonSafe<MetaFile>(metaFile))) {
      await writeJsonAtomic(metaFile, { version: 1, accountId: uploadAccountId(owner.key), label: owner.label, createdAt: new Date().toISOString() } satisfies MetaFile, { mode: FILE_MODE });
    }
    if (!this.cleaned.has(dir)) {
      this.cleaned.add(dir);
      await this.cleanTmp(dir);
    }
    return dir;
  }

  /** 올리다 끊긴 임시 파일을 지운다 (주인마다 프로세스당 한 번) */
  private async cleanTmp(ownerDir: string): Promise<void> {
    const tmp = path.join(ownerDir, 'tmp');
    let names: string[];
    try {
      names = await fsp.readdir(tmp);
    } catch {
      return;
    }
    for (const name of names) {
      const full = path.join(tmp, name);
      try {
        if (Date.now() - (await fsp.stat(full)).mtimeMs > STALE_TMP_MS) await fsp.rm(full, { force: true });
      } catch {
        // 다음에 다시 시도한다
      }
    }
  }

  async usage(ownerKey: string): Promise<{ bytes: number; files: number }> {
    const dir = this.ownerDir(ownerKey);
    let cached = this.usageCache.get(dir);
    if (!cached) {
      cached = await dirUsage(this.sessionsDir(dir));
      this.usageCache.set(dir, cached);
    }
    return { ...cached };
  }

  /**
   * 본문 하나를 주인의 임시 폴더에 크기 상한까지 받는다. 상한을 넘으면 지우고 null 을 돌려준다.
   * 받은 파일은 부르는 쪽이 다 쓴 뒤 지운다 (올리다 끊긴 것은 다음 실행 때 cleanTmp 가 지운다).
   */
  async receiveTemp(owner: UploadOwner, body: AsyncIterable<Uint8Array>, maxBytes: number): Promise<{ path: string; size: number } | null> {
    const dir = await this.ensureOwner(owner);
    const tmpDir = path.join(dir, 'tmp');
    await fsp.mkdir(tmpDir, { recursive: true, mode: DIR_MODE });
    const tmp = path.join(tmpDir, `${Date.now()}-${randomBytes(8).toString('hex')}.part`);
    let size = 0;
    let tooLarge = false;
    const handle = await fsp.open(tmp, 'wx', FILE_MODE);
    try {
      for await (const chunk of body) {
        size += chunk.length;
        if (size > maxBytes) {
          tooLarge = true;
          break;
        }
        await handle.write(chunk);
      }
    } catch (err) {
      await handle.close();
      await fsp.rm(tmp, { force: true });
      throw err;
    }
    await handle.close();
    if (tooLarge) {
      await fsp.rm(tmp, { force: true });
      return null;
    }
    return { path: tmp, size };
  }

  /**
   * 파일 하나를 받는다. 임시 파일에 크기 상한까지 쓰고, 앞부분으로 형식을 판별한 뒤 제자리로 옮긴다.
   * 알 수 없는 형식·너무 큰 파일은 저장하지 않고 건너뜀으로 알린다. 합계 용량을 넘으면 UploadQuotaError.
   */
  async saveFile(owner: UploadOwner, relativePath: string, body: AsyncIterable<Uint8Array>): Promise<UploadFileResult> {
    const limits = this.settings();
    const received = await this.receiveTemp(owner, body, limits.maxFileBytes);
    if (!received) return { status: 'skipped', reason: `파일이 너무 커요 (최대 ${Math.floor(limits.maxFileBytes / 1024 / 1024)}MB)` };
    const dir = this.ownerDir(owner.key);
    const { path: tmp, size } = received;
    try {
      if (!size) return { status: 'skipped', reason: '빈 파일이에요' };
      const head = await readHead(tmp, Math.min(size, UPLOAD_HEAD_BYTES));
      const plan = planUpload(relativePath, head, { complete: size <= UPLOAD_HEAD_BYTES, contentId: sha1(head).slice(0, 16) });
      if (!plan.ok) return { status: 'skipped', reason: plan.reason };
      const source = this.sourceDir(dir, plan.provider);
      const target = path.join(source, ...plan.dest);
      // dest 는 안전한 글자로만 만든 이름이지만, 소스 폴더 밖으로 나가지 않는지 한 번 더 확인한다
      if (!isInside(source, target) || target === source) return { status: 'skipped', reason: '파일 경로를 확인해 주세요' };
      return await this.lock(owner.key, async () => {
        const usage = await this.usage(owner.key);
        let previous = 0;
        try {
          const st = await fsp.lstat(target);
          if (!st.isFile()) return { status: 'skipped' as const, reason: '같은 이름의 폴더가 있어 저장하지 못했어요' };
          previous = st.size;
        } catch {
          previous = 0;
        }
        if (usage.bytes - previous + size > limits.maxTotalBytes) {
          throw new UploadQuotaError(`올려 둘 수 있는 용량(${Math.floor(limits.maxTotalBytes / 1024 / 1024)}MB)을 넘었어요. 올린 기록 일부를 지운 뒤 다시 올려 주세요`);
        }
        await fsp.mkdir(path.dirname(target), { recursive: true, mode: DIR_MODE });
        await fsp.rename(tmp, target);
        this.usageCache.set(dir, { bytes: usage.bytes - previous + size, files: usage.files + (previous ? 0 : 1) });
        return { status: 'stored' as const, provider: plan.provider, kind: plan.kind, bytes: size, replaced: previous > 0 };
      });
    } finally {
      await fsp.rm(tmp, { force: true });
    }
  }

  /** 올린 세션 하나와 딸린 파일(하위 에이전트 기록 등)을 지운다. 자기 폴더 안의 파일만 */
  async deleteSession(ownerKey: string, provider: Provider, filePath: string): Promise<boolean> {
    const dir = this.ownerDir(ownerKey);
    const source = this.sourceDir(dir, provider);
    const file = path.resolve(filePath);
    if (!isInside(source, file) || file === source) return false;
    return this.lock(ownerKey, async () => {
      try {
        if (!(await fsp.lstat(file)).isFile()) return false;
      } catch {
        return false;
      }
      if (provider === 'copilot-cli') {
        // session-state/<id>/events.jsonl → 세션 폴더째
        const sessionDir = path.dirname(file);
        if (path.basename(file) === 'events.jsonl' && isInside(source, sessionDir) && sessionDir !== source && path.basename(path.dirname(sessionDir)) === 'session-state') await fsp.rm(sessionDir, { recursive: true, force: true });
        else await fsp.rm(file, { force: true });
      } else {
        await fsp.rm(file, { force: true });
        if (provider === 'claude-code' && file.endsWith('.jsonl')) await fsp.rm(file.slice(0, -'.jsonl'.length), { recursive: true, force: true });
        if (provider === 'copilot-vscode') {
          const chatDir = path.dirname(file);
          const left = await fsp.readdir(chatDir).catch(() => ['?']);
          if (!left.length && path.basename(chatDir) === 'chatSessions' && isInside(source, path.dirname(chatDir)) && path.dirname(chatDir) !== source) await fsp.rm(path.dirname(chatDir), { recursive: true, force: true });
        }
      }
      this.usageCache.delete(dir);
      return true;
    });
  }

  /** 이 사람이 올린 기록과 받아 온 저장소를 모두 지운다 */
  async deleteAll(ownerKey: string): Promise<void> {
    const dir = this.ownerDir(ownerKey);
    if (!isInside(this.root, dir) || dir === this.root) return;
    await this.lock(ownerKey, async () => {
      await fsp.rm(dir, { recursive: true, force: true });
      this.usageCache.delete(dir);
      this.cleaned.delete(dir);
    });
  }
}

async function readHead(file: string, bytes: number): Promise<string> {
  const handle = await fsp.open(file, 'r');
  try {
    const buffer = Buffer.alloc(bytes);
    const { bytesRead } = await handle.read(buffer, 0, bytes, 0);
    return buffer.subarray(0, bytesRead).toString('utf8');
  } finally {
    await handle.close();
  }
}
