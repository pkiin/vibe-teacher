import { uploadCandidate, type UploadCandidateKind } from '@vibe-teacher/shared';

/** 고른 폴더·파일에서 올릴 대화 기록만 추린다 (내용 확인은 서버가 다시 한다) */
export interface Picked {
  /** 고른 폴더 기준 상대 경로 (파일만 고르면 파일 이름) */
  path: string;
  size: number;
}

export interface UploadGroup {
  name: string;
  count: number;
  bytes: number;
}

export interface UploadPlan<T extends Picked> {
  items: (T & { kind: UploadCandidateKind; group: string })[];
  groups: UploadGroup[];
  /** 대화 기록이 아니어서 뺀 파일 수 */
  ignored: number;
  /** 파일 하나의 크기 상한을 넘어 뺀 파일 수 */
  tooLarge: number;
}

const norm = (p: string) => p.replace(/\\/g, '/').split('/').filter(Boolean);

/** 목록에서 묶어 보여 줄 폴더: 프로젝트(작업 공간) 폴더 단위로 모은다 */
export function uploadGroup(path: string): string {
  const parts = norm(path).slice(0, -1);
  if (parts.at(-1) === 'subagents') parts.splice(-2);
  else if (parts.at(-1) === 'chatSessions') parts.pop();
  else if (norm(path).at(-1) === 'events.jsonl') parts.pop();
  return parts.slice(-2).join('/') || '(고른 파일)';
}

export function planUpload<T extends Picked>(picked: T[], maxFileBytes: number): UploadPlan<T> {
  const seen = new Set<string>();
  const candidates: (T & { kind: UploadCandidateKind; group: string })[] = [];
  let ignored = 0;
  let tooLarge = 0;
  for (const file of picked) {
    const key = norm(file.path).join('/');
    const kind = uploadCandidate(file.path);
    if (!kind || !file.size || seen.has(key)) {
      ignored += 1;
      continue;
    }
    seen.add(key);
    if (file.size > maxFileBytes) {
      tooLarge += 1;
      continue;
    }
    candidates.push({ ...file, kind, group: uploadGroup(file.path) });
  }
  // workspace.json 은 같은 작업 공간의 대화 기록과 함께일 때만, 하위 에이전트 설명은 그 기록과 함께일 때만 올린다
  const chatDirs = new Set(candidates.filter((c) => c.kind === 'chat').map((c) => norm(c.path).slice(0, -2).join('/')));
  const agentFiles = new Set(candidates.filter((c) => c.kind === 'jsonl').map((c) => norm(c.path).join('/')));
  const items = candidates.filter((c) => {
    const parts = norm(c.path);
    const keep = c.kind === 'workspace' ? parts.length > 1 && chatDirs.has(parts.slice(0, -1).join('/'))
      : c.kind === 'meta' ? agentFiles.has(parts.join('/').replace(/\.meta\.json$/i, '.jsonl')) : true;
    if (!keep) ignored += 1;
    return keep;
  }).sort((a, b) => a.group.localeCompare(b.group) || a.path.localeCompare(b.path));
  const groups = new Map<string, UploadGroup>();
  for (const item of items) {
    const g = groups.get(item.group) ?? { name: item.group, count: 0, bytes: 0 };
    g.count += 1;
    g.bytes += item.size;
    groups.set(item.group, g);
  }
  return { items, groups: [...groups.values()], ignored, tooLarge };
}

export function fmtBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)}KB`;
  const mb = bytes / 1024 / 1024;
  return mb < 1024 ? `${mb < 10 ? mb.toFixed(1) : Math.round(mb)}MB` : `${(mb / 1024).toFixed(1)}GB`;
}

export interface PickedFile extends Picked {
  /** 직접 고른 파일. zip 안에서 나온 파일에는 없다 */
  file?: File;
  /** 올릴 내용. zip 안의 파일은 올릴 때 푼다 (lib/zip.ts) */
  blob: () => Promise<Blob>;
}

const pickedFile = (file: File, path: string): PickedFile => ({ file, path, size: file.size, blob: async () => file });

export function filesFromInput(list: FileList | null): PickedFile[] {
  return Array.from(list ?? []).map((file) => pickedFile(file, file.webkitRelativePath || file.name));
}

/** 끌어다 놓은 폴더를 따라 들어가 파일을 모은다. 너무 많으면 멈춘다 */
export async function filesFromDrop(data: DataTransfer, max = 20_000): Promise<PickedFile[]> {
  const roots = Array.from(data.items).flatMap((item) => (typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() ?? [] : []));
  if (!roots.length) return filesFromInput(data.files);
  const out: PickedFile[] = [];
  const walk = async (entry: FileSystemEntry): Promise<void> => {
    if (out.length >= max) return;
    if (entry.isFile) {
      const file = await new Promise<File | null>((resolve) => (entry as FileSystemFileEntry).file(resolve, () => resolve(null)));
      if (file) out.push(pickedFile(file, entry.fullPath.replace(/^\//, '')));
    } else if (entry.isDirectory) {
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      for (;;) {
        // readEntries 는 한 번에 일부만 돌려준다. 빈 목록이 나올 때까지 부른다
        const batch = await new Promise<FileSystemEntry[]>((resolve) => reader.readEntries(resolve, () => resolve([])));
        if (!batch.length) break;
        for (const child of batch) await walk(child);
      }
    }
  };
  for (const root of roots) await walk(root);
  return out;
}
