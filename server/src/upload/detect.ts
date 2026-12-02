import type { Provider } from '@vibe-teacher/shared';
import { encodeCwd } from '../adapters/claude-code/paths';

/**
 * 올린 파일이 어느 도구의 기록인지 내용으로 판별하고, 어댑터가 읽는 폴더 구조 안의 자리를 정한다 (순수 함수).
 * 올린 사람이 준 경로는 폴더 이름을 고르는 데만 쓰고, 이름은 모두 안전한 글자로 바꾼다.
 * 알 수 없는 형식은 저장하지 않는다.
 */

/** 도구별 소스 폴더 (어댑터의 source.path) */
export const UPLOAD_SOURCE_DIRS: Record<Provider, string[]> = {
  'claude-code': ['claude-code', 'projects'],
  codex: ['codex'],
  'copilot-cli': ['copilot-cli'],
  'copilot-vscode': ['copilot-vscode'],
};

export type UploadPlan =
  | { ok: true; provider: Provider; kind: 'session' | 'extra'; /** 소스 폴더 아래 경로 조각 */ dest: string[] }
  | { ok: false; reason: string };

export const UPLOAD_HEAD_BYTES = 256 * 1024;

const REASON = {
  unknown: '지원하는 대화 기록 형식이 아니에요',
  subagent: '하위 에이전트 기록은 세션 폴더째 올려야 연결할 수 있어요',
  workspace: 'workspace.json 은 대화 기록 폴더와 함께 올려야 해요',
  path: '파일 경로를 확인해 주세요',
} as const;

/** 경로 조각으로 쓸 이름. 허용하지 않는 글자는 _ 로 바꾼다 */
export function safeName(value: string, fallback: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9._-]/g, '_').replace(/_{3,}/g, '__').slice(0, 150).replace(/^\.+/, '_');
  return cleaned && cleaned !== '.' && cleaned !== '..' && /[A-Za-z0-9]/.test(cleaned) ? cleaned : fallback;
}

function objectOf(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** 앞부분에서 온전한 JSONL 레코드를 최대 12개 읽는다. 잘린 줄은 raw 로 남긴다 */
function headRecords(head: string, complete: boolean): { records: Record<string, unknown>[]; raw: string[] } {
  const lines = head.split('\n');
  if (!complete) lines.pop();
  const records: Record<string, unknown>[] = [];
  const raw: string[] = [];
  for (const line of lines) {
    const text = line.trim();
    if (!text) continue;
    try {
      const value = objectOf(JSON.parse(text));
      if (value) records.push(value);
    } catch {
      raw.push(text);
    }
    if (records.length + raw.length >= 12) break;
  }
  // 첫 줄이 앞부분보다 길면 줄 전체를 읽지 못한다. 잘린 글에서 키만 확인한다
  if (!records.length && !raw.length && head.trim()) raw.push(head.trim());
  return { records, raw };
}

const CLAUDE_TYPES = new Set(['user', 'assistant', 'system', 'summary', 'ai-title', 'last-prompt', 'queue-operation', 'attachment', 'file-history-snapshot']);
const CODEX_TYPES = new Set(['session_meta', 'response_item', 'event_msg', 'turn_context', 'compacted']);
const COPILOT_TYPE = /^(?:session|user|assistant|tool|abort|hook|skill|subagent|system)\.[a-z_.]+$/;

const str = (o: Record<string, unknown> | null | undefined, key: string): string | undefined => (typeof o?.[key] === 'string' ? (o[key] as string) : undefined);

function looksClaude(records: Record<string, unknown>[], raw: string[]): boolean {
  if (records.some((r) => str(r, 'sessionId') && (str(r, 'uuid') || CLAUDE_TYPES.has(str(r, 'type') ?? '')))) return true;
  return !records.length && raw.some((line) => /"sessionId"\s*:\s*"/.test(line) && /"(?:parentUuid|uuid)"\s*:/.test(line));
}

function looksCodex(records: Record<string, unknown>[]): boolean {
  const first = records[0];
  return !!first && CODEX_TYPES.has(str(first, 'type') ?? '') && !!objectOf(first.payload);
}

function looksCopilotCli(records: Record<string, unknown>[]): boolean {
  return records.some((r) => COPILOT_TYPE.test(str(r, 'type') ?? '') && !!objectOf(r.data));
}

export function planUpload(relativePath: string, head: string, opts: { complete: boolean; contentId: string }): UploadPlan {
  if (!relativePath || relativePath.length > 1000 || /[\x00-\x1f\x7f]/.test(relativePath)) return { ok: false, reason: REASON.path };
  const parts = relativePath.replace(/\\/g, '/').split('/').filter((part) => part && part !== '.');
  if (!parts.length || parts.some((part) => part === '..')) return { ok: false, reason: REASON.path };
  const name = parts.at(-1)!;
  const parent = parts.at(-2);
  const lower = name.toLowerCase();

  // Claude Code 하위 에이전트: <프로젝트 폴더>/<세션>/subagents/agent-*.jsonl (+ .meta.json)
  if (parent === 'subagents' && /^agent-.+\.(?:jsonl|meta\.json)$/i.test(name)) {
    const session = parts.at(-3);
    const dir = parts.at(-4);
    if (!session || !dir) return { ok: false, reason: REASON.subagent };
    return { ok: true, provider: 'claude-code', kind: 'extra', dest: [safeName(dir, 'uploaded'), safeName(session, 'session'), 'subagents', safeName(name, 'agent-unknown.jsonl')] };
  }

  if (lower.endsWith('.jsonl')) {
    const { records, raw } = headRecords(head, opts.complete);
    if (looksCodex(records)) {
      const payload = objectOf(records[0]?.payload);
      const id = str(payload, 'id') ?? str(payload, 'session_id') ?? opts.contentId;
      const file = /^rollout-[A-Za-z0-9._-]+\.jsonl$/.test(name) ? name : `rollout-upload-${safeName(id, opts.contentId)}.jsonl`;
      return { ok: true, provider: 'codex', kind: 'session', dest: ['sessions', file] };
    }
    if (looksCopilotCli(records)) {
      const start = objectOf(records.find((r) => str(r, 'type') === 'session.start')?.data);
      const id = lower === 'events.jsonl' && parent ? parent : str(start, 'sessionId') ?? opts.contentId;
      return { ok: true, provider: 'copilot-cli', kind: 'session', dest: ['session-state', safeName(id, opts.contentId), 'events.jsonl'] };
    }
    if (looksClaude(records, raw)) {
      // 폴더 밖에서 따로 올린 하위 에이전트 기록은 어느 세션 것인지 알 수 없어 별도 세션으로 싣지 않는다
      if (records.some((r) => r.isSidechain === true && str(r, 'agentId')) || /^agent-/i.test(name)) return { ok: false, reason: REASON.subagent };
      const cwd = records.map((r) => str(r, 'cwd')).find(Boolean);
      const dir = parent ?? (cwd ? encodeCwd(cwd) : 'uploaded');
      return { ok: true, provider: 'claude-code', kind: 'session', dest: [safeName(dir, 'uploaded'), `${safeName(name.slice(0, -'.jsonl'.length), opts.contentId)}.jsonl`] };
    }
    return { ok: false, reason: REASON.unknown };
  }

  if (lower.endsWith('.json')) {
    const text = head.trimStart();
    if (!text.startsWith('{')) return { ok: false, reason: REASON.unknown };
    if (name === 'workspace.json') {
      if (!parent || !opts.complete) return { ok: false, reason: REASON.workspace };
      let value: Record<string, unknown> | null = null;
      try {
        value = objectOf(JSON.parse(head));
      } catch {
        value = null;
      }
      if (!str(value, 'folder') && !str(value, 'workspace')) return { ok: false, reason: REASON.unknown };
      return { ok: true, provider: 'copilot-vscode', kind: 'extra', dest: [safeName(parent, 'ws-uploaded'), 'workspace.json'] };
    }
    const inChatDir = parent === 'chatSessions';
    const chat = /"requesterUsername"\s*:/.test(text) || (/"requests"\s*:\s*\[/.test(text) && (inChatDir || /"sessionId"\s*:/.test(text)));
    if (!chat) return { ok: false, reason: REASON.unknown };
    const workspace = inChatDir ? parts.at(-3) : undefined;
    return { ok: true, provider: 'copilot-vscode', kind: 'session', dest: [safeName(workspace ?? 'ws-uploaded', 'ws-uploaded'), 'chatSessions', `${safeName(name.slice(0, -'.json'.length), opts.contentId)}.json`] };
  }

  return { ok: false, reason: REASON.unknown };
}
