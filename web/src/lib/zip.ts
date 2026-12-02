import { readZipEntries, zipEntryRange, type ZipEntry, type ZipSource } from '@vibe-teacher/shared';
import type { PickedFile } from './upload';

/** 고른 zip 파일을 아무 위치나 읽는 원본으로 (파일 전체를 메모리에 올리지 않는다) */
export const blobSource = (blob: Blob): ZipSource => ({
  size: blob.size,
  read: async (offset, length) => new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer()),
});

/**
 * zip 안 항목 하나를 푼 내용. 올릴 때 하나씩 푼다 (미리 다 풀어 두지 않는다).
 * 목록에 적힌 크기보다 길어지면 멈춘다 — 적힌 크기로 올릴지 정했으므로 그보다 큰 내용은 올리지 않는다.
 */
export async function zipEntryBlob(zip: Blob, source: ZipSource, entry: ZipEntry): Promise<Blob> {
  const { start, end } = await zipEntryRange(source, entry);
  const packed = zip.slice(start, end);
  if (entry.method === 0) {
    if (packed.size > entry.size) throw new Error('zip 안 파일의 크기가 목록과 달라요');
    return packed;
  }
  if (typeof DecompressionStream === 'undefined') throw new Error('이 브라우저에서는 zip 파일을 풀 수 없어요. 압축을 풀고 폴더를 골라 주세요');
  const reader = packed.stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const chunks: BlobPart[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > entry.size) {
      await reader.cancel().catch(() => {});
      throw new Error('zip 안 파일의 크기가 목록과 달라요');
    }
    chunks.push(value as BlobPart);
  }
  return new Blob(chunks);
}

/**
 * 직접 고른 zip 파일을 그 안의 파일 목록으로 바꾼다 (대화 기록 폴더를 zip 하나로 묶어 올릴 때).
 * 폴더를 골랐을 때 그 안에 섞여 있던 zip 은 예전처럼 건너뛴다. 읽지 못한 zip 은 이름을 failed 로 알린다.
 * 어떤 파일을 올릴지는 풀린 경로로 planUpload 가 똑같이 고르고, 서버가 내용을 다시 확인한다.
 */
export async function expandZips(picked: PickedFile[]): Promise<{ files: PickedFile[]; failed: string[] }> {
  const files: PickedFile[] = [];
  const failed: string[] = [];
  for (const item of picked) {
    const zip = item.file;
    if (!zip || item.path.includes('/') || !/\.zip$/i.test(item.path)) {
      files.push(item);
      continue;
    }
    try {
      const source = blobSource(zip);
      for (const entry of await readZipEntries(source)) {
        // 폴더·링크·암호가 걸린 항목·풀 수 없는 방식은 올릴 수 없다
        if (entry.kind !== 'file' || entry.encrypted || (entry.method !== 0 && entry.method !== 8)) continue;
        files.push({ path: entry.path, size: entry.size, blob: () => zipEntryBlob(zip, source, entry) });
      }
    } catch {
      failed.push(item.path);
    }
  }
  return { files, failed };
}
