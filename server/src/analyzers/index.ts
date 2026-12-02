import os from 'node:os';
import type { BuiltSummary, ConceptHit, NormalizedSession } from '@vibe-teacher/shared';
import { summarizeBuilt } from './built/index';

export interface Analysis {
  built: BuiltSummary;
  concepts: ConceptHit[];
}

/** 세션별 원본 작업 수집 결과를 메모리에 캐시한다 (key + mtime 기준) */
export class AnalysisService {
  private cache = new Map<string, Analysis>();
  constructor(private readonly home: string = os.homedir()) {}

  async analyze(session: NormalizedSession): Promise<Analysis> {
    const k = `${session.key}:${session.fileMtime}:${session.fileSize}`;
    const hit = this.cache.get(k);
    if (hit) return hit;
    // 올린 기록의 ~ 는 기록한 컴퓨터의 홈이다. 서버의 홈 경로로 바꾸지 않는다
    const built = summarizeBuilt(session, session.uploaded ? undefined : this.home);
    const concepts: ConceptHit[] = [];
    const result = { built, concepts };
    this.cache.set(k, result);
    while (this.cache.size > 64) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
    return result;
  }
}
