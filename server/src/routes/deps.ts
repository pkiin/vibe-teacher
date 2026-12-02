import type { Context, MiddlewareHandler } from 'hono';
import type { SessionSummary } from '@vibe-teacher/shared';
import type { z } from 'zod';
import type { Paths, ConfigStore } from '../config/store';
import type { SessionIndex } from '../index/session-index';
import type { AnalysisService } from '../analyzers/index';
import type { EnrichService } from '../llm/service';
import type { AuthService, AuthUser } from '../auth/service';
import type { AssessmentService } from '../assessment/service';
import type { LearnerService } from '../learner/service';
import type { PrefsService } from '../learner/prefs';
import type { HelpService } from '../help/service';
import type { WikiAiService } from '../wiki/ai-service';
import type { WikiService } from '../wiki/service';
import type { MemoryService } from '../memory/service';
import type { WikiStorage } from '../storage/store';
import type { OpenRouterKeyStore } from '../llm/key-store';
import type { UploadStore } from '../upload/store';

export interface AppDeps {
  store: ConfigStore;
  index: SessionIndex;
  paths: Paths;
  analysis: AnalysisService;
  enrich: EnrichService;
  auth: AuthService;
  wiki: WikiService;
  learner: LearnerService;
  assessments: AssessmentService;
  wikiAi: WikiAiService;
  help: HelpService;
  prefs: PrefsService;
  memory: MemoryService;
  storage?: WikiStorage;
  /** Supabase 노트북 설치(local)에서 화면으로 저장한 OpenRouter 키. 다른 실행 방식에는 없다 */
  openRouterKey?: OpenRouterKeyStore;
  /** 사용자가 올린 기록과 연결한 저장소 사본 (앱 저장소의 uploads/) */
  uploads?: UploadStore;
  /** 시험용: 저장소 압축 파일을 받는 요청 함수 (기본은 node:https) */
  repoFetch?: typeof fetch;
  version: string;
}

export type AppEnv = { Variables: { user: AuthUser }; Bindings: { authUser?: AuthUser } };

export class HttpError extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409 | 413 | 415 | 422 | 500 | 502,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export function notFound(what: string): HttpError {
  return new HttpError(404, 'not_found', `${what}을(를) 찾을 수 없습니다`);
}

export function currentUser(c: Context<AppEnv>): AuthUser {
  return c.get('user');
}

export function requireAdmin(c: Context<AppEnv>): AuthUser {
  const user = currentUser(c);
  if (!user.isAdmin) throw new HttpError(403, 'forbidden', '관리자만 할 수 있습니다');
  return user;
}

/** 로컬 소유자는 자기 기기의 소스·모델만 관리하며 회원 승인 권한은 얻지 않는다. SSH 터널 서버는 서버 실행 계정으로 접속해야 한다. */
export function requireInstallationAdmin(c: Context<AppEnv>, deps: Pick<AppDeps, 'auth'>): AuthUser {
  const user = currentUser(c);
  if (deps.auth.canManageInstallation(user)) return user;
  if (user.isAdmin && deps.auth.cloud?.config.deployment === 'ssh') {
    throw new HttpError(403, 'forbidden', `설치 설정은 서버를 실행하는 계정(${deps.auth.serviceUser})으로 접속해 바꿀 수 있습니다`);
  }
  throw new HttpError(403, 'forbidden', '설치 관리자만 할 수 있습니다');
}

/** 계정 범위 밖이면 존재 여부를 숨기기 위해 404 로 처리 */
export function assertAccount(c: Context<AppEnv>, deps: AppDeps, accountId: string, what = '계정'): void {
  if (!deps.auth.canAccessAccount(currentUser(c), accountId)) throw notFound(what);
}

/** 세션 요약을 찾고 계정 범위를 검사한다 (본문은 읽지 않음) */
export async function sessionSummaryFor(c: Context<AppEnv>, deps: AppDeps, key: string): Promise<SessionSummary> {
  await deps.index.ensureFresh();
  const summary = deps.index.getSummary(key);
  if (!summary) throw notFound('세션');
  assertAccount(c, deps, summary.accountId, '세션');
  return summary;
}

/**
 * 쓰기 요청은 application/json 만 받는다. 다른 사이트의 폼 전송은 이 헤더를 붙이려면
 * CORS preflight 를 거쳐야 하고 이 서버는 preflight 를 허용하지 않으므로 CSRF 를 막는다.
 */
export const requireJson: MiddlewareHandler = async (c, next) => {
  if (c.req.method !== 'GET' && c.req.method !== 'HEAD' && !/^application\/json\b/i.test(c.req.header('content-type') ?? '')) {
    throw new HttpError(415, 'unsupported_media_type', '요청 본문은 application/json 이어야 합니다');
  }
  return next();
};

/** 요청 본문을 zod 로 검사한다. 형식이 틀리면 422 */
export async function parseBody<S extends z.ZodType>(c: Context<AppEnv>, schema: S): Promise<z.infer<S>> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new HttpError(422, 'invalid_body', '요청 본문이 올바른 JSON 이 아닙니다');
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new HttpError(422, 'invalid_body', parsed.error.issues.map((i) => `${i.path.join('.') || '본문'}: ${i.message}`).join('; '));
  return parsed.data;
}
