import { z } from 'zod';
import { DEFAULT_OPENAI_MODEL, DEFAULT_OPENROUTER_MODEL, LEGACY_DEFAULT_MODELS } from '../llm/models';

export const ProviderSchema = z.enum(['claude-code', 'codex', 'copilot-cli', 'copilot-vscode']);

export const CustomSourceSchema = z.object({
  id: z.string(),
  accountId: z.string().optional(),
  provider: ProviderSchema,
  path: z.string(),
  label: z.string().default(''),
  enabled: z.boolean().default(true),
});

export const ScanSchema = z.object({
  mode: z.enum(['current', 'list', 'all']).default('current'),
  homes: z.array(z.string()).default([]),
  homeRoots: z.array(z.string()).default(['/home']),
});

export const LlmSchema = z.object({
  provider: z.enum(['auto', 'claude-cli', 'anthropic-sdk', 'openrouter', 'openai', 'none']).default('auto').transform((v) => v === 'openai' || v === 'anthropic-sdk' ? 'openrouter' as const : v),
  claudeCliPath: z.string().nullable().default(null),
  model: z.string().nullable().default(null),
  maxBudgetUsd: z.number().positive().default(0.5),
  timeoutMs: z.number().int().positive().default(180_000),
  /** 이전 설정과의 호환용 effort. 직접 Anthropic API 호출에는 사용하지 않는다 */
  effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).default('medium'),
  openrouterModel: z.string().min(1).default(DEFAULT_OPENROUTER_MODEL).transform((v) => LEGACY_DEFAULT_MODELS.includes(v) ? DEFAULT_OPENROUTER_MODEL : v),
  openaiModel: z.string().min(1).default(DEFAULT_OPENAI_MODEL),
  /** AI 를 쓸 수 있으면 위키 문장(레포 위키·내 지식 설명·세션 위키 설명)을 AI 로 만든다. 끄면 자동 생성을 중지하며 수동 생성은 유지한다 */
  autoText: z.boolean().default(true),
});

export const AuthSchema = z.object({
  mode: z.enum(['none', 'home-token']).default('none'),
  admins: z.array(z.string()).default([]),
  sessionTtlHours: z.number().positive().default(24 * 7),
  enrichFor: z.enum(['admins', 'everyone']).default('admins'),
});

/** 위키 설명 계획기의 초기 개발 기본값 (검증된 적정값이 아님, plan §15.4) */
export const WikiSchema = z.object({
  briefTokenBudget: z.number().int().positive().default(900),
  maxPrerequisiteDepth: z.number().int().min(0).max(5).default(2),
  maxPrerequisitesPerBundle: z.number().int().min(0).max(10).default(4),
  maxOptionalQuestions: z.number().int().min(0).max(10).default(2),
  suggestQuestions: z.boolean().default(true),
});

export const ServerSchema = z.object({
  host: z.string().default('127.0.0.1'),
  port: z.number().int().positive().default(3318),
});

/** 직접 올리는 기록과 저장소 주소 연결. 크기는 MB */
export const UploadsSchema = z.object({
  enabled: z.boolean().default(true),
  /** 파일 하나의 최대 크기 */
  maxFileMb: z.number().positive().max(1024).default(64),
  /** 한 사람이 올려 둘 수 있는 기록의 합계 */
  maxTotalMb: z.number().positive().max(102_400).default(500),
  /** 연결한 저장소 하나에서 풀어 둘 파일의 합계 */
  maxRepoMb: z.number().positive().max(10_240).default(150),
});

export const ConfigSchema = z.object({
  version: z.literal(1).default(1),
  scan: ScanSchema.default({ mode: 'current', homes: [], homeRoots: ['/home'] }),
  sources: z.array(CustomSourceSchema).default([]),
  disabledDefaultSourceIds: z.array(z.string()).default([]),
  llm: LlmSchema.default({
    provider: 'auto',
    claudeCliPath: null,
    model: null,
    maxBudgetUsd: 0.5,
    timeoutMs: 180_000,
    effort: 'medium',
    openrouterModel: DEFAULT_OPENROUTER_MODEL,
    openaiModel: DEFAULT_OPENAI_MODEL,
    autoText: true,
  }),
  server: ServerSchema.default({ host: '127.0.0.1', port: 3318 }),
  auth: AuthSchema.default({ mode: 'none', admins: [], sessionTtlHours: 24 * 7, enrichFor: 'admins' }),
  wiki: WikiSchema.default({ briefTokenBudget: 900, maxPrerequisiteDepth: 2, maxPrerequisitesPerBundle: 4, maxOptionalQuestions: 2, suggestQuestions: true }),
  uploads: UploadsSchema.default({ enabled: true, maxFileMb: 64, maxTotalMb: 500, maxRepoMb: 150 }),
});

export type AppConfig = z.infer<typeof ConfigSchema>;
export type CustomSource = z.infer<typeof CustomSourceSchema>;
export type WikiSettings = z.infer<typeof WikiSchema>;

export function defaultConfig(): AppConfig {
  return ConfigSchema.parse({});
}
