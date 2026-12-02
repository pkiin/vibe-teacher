import { describe, expect, it } from 'vitest';
import { parseRepoUrl, uploadCandidate } from '@vibe-teacher/shared';
import { planUpload, safeName } from '../../src/upload/detect';

const plan = (path: string, head: string, complete = true) => planUpload(path, head, { complete, contentId: 'c0ffee' });
const CLAUDE = '{"type":"ai-title","aiTitle":"제목","sessionId":"sess-1"}\n{"uuid":"u1","parentUuid":null,"sessionId":"sess-1","cwd":"C:\\\\Users\\\\tester\\\\myapp","type":"user","message":{"role":"user","content":"안녕"}}\n';
const CODEX = '{"timestamp":"2026-09-01T11:00:00.000Z","type":"session_meta","payload":{"id":"cx-1","cwd":"/home/tester/pyapp"}}\n{"timestamp":"2026-09-01T11:00:01.000Z","type":"turn_context","payload":{}}\n';
const COPILOT = '{"id":"e1","type":"session.start","timestamp":"2026-09-01T12:00:00.000Z","data":{"context":{"cwd":"/home/tester/goapp"}}}\n';
const VSCODE = '{"version":3,"sessionId":"vs-1","requesterUsername":"tester","requests":[{"requestId":"r1"}]}';

describe('upload format detection', () => {
  it('places Claude Code sessions and their subagent files where the adapter reads them', () => {
    expect(plan('projects/-Users-tester-myapp/sess-1.jsonl', CLAUDE)).toEqual({ ok: true, provider: 'claude-code', kind: 'session', dest: ['-Users-tester-myapp', 'sess-1.jsonl'] });
    // 파일만 골라 올리면 기록의 작업 폴더로 폴더 이름을 정한다
    expect(plan('sess-1.jsonl', CLAUDE)).toEqual({ ok: true, provider: 'claude-code', kind: 'session', dest: ['C_-Users-tester-myapp', 'sess-1.jsonl'] });
    expect(plan('projects/-Users-tester-myapp/sess-1/subagents/agent-ax.jsonl', '{"sessionId":"sess-1","uuid":"u","isSidechain":true,"agentId":"ax","type":"user"}\n'))
      .toEqual({ ok: true, provider: 'claude-code', kind: 'extra', dest: ['-Users-tester-myapp', 'sess-1', 'subagents', 'agent-ax.jsonl'] });
    expect(plan('p/d/sess-1/subagents/agent-ax.meta.json', '{"agentType":"Explore"}')).toMatchObject({ ok: true, kind: 'extra', dest: ['d', 'sess-1', 'subagents', 'agent-ax.meta.json'] });
    // 세션 폴더 없이 올린 하위 에이전트 기록은 별도 세션으로 싣지 않는다
    expect(plan('agent-ax.jsonl', '{"sessionId":"sess-1","uuid":"u","isSidechain":true,"agentId":"ax","type":"user"}\n').ok).toBe(false);
    expect(plan('subagents/agent-ax.jsonl', CLAUDE).ok).toBe(false);
  });

  it('recognises a Claude Code session whose first line is longer than the sniffed head', () => {
    const head = `{"parentUuid":null,"uuid":"u1","sessionId":"sess-9","type":"user","message":{"role":"user","content":"${'가'.repeat(5000)}`;
    expect(plan('dir/sess-9.jsonl', head, false)).toMatchObject({ ok: true, provider: 'claude-code', dest: ['dir', 'sess-9.jsonl'] });
  });

  it('detects Codex, Copilot CLI and VS Code chat files by content', () => {
    expect(plan('sessions/2026/09/01/rollout-2026-09-01T11-00-00-cx-1.jsonl', CODEX)).toEqual({ ok: true, provider: 'codex', kind: 'session', dest: ['sessions', 'rollout-2026-09-01T11-00-00-cx-1.jsonl'] });
    expect(plan('renamed.jsonl', CODEX)).toMatchObject({ provider: 'codex', dest: ['sessions', 'rollout-upload-cx-1.jsonl'] });
    expect(plan('session-state/abc-123/events.jsonl', COPILOT)).toEqual({ ok: true, provider: 'copilot-cli', kind: 'session', dest: ['session-state', 'abc-123', 'events.jsonl'] });
    expect(plan('events.jsonl', COPILOT)).toMatchObject({ provider: 'copilot-cli', dest: ['session-state', 'c0ffee', 'events.jsonl'] });
    expect(plan('workspaceStorage/ws1/chatSessions/vs-1.json', VSCODE)).toEqual({ ok: true, provider: 'copilot-vscode', kind: 'session', dest: ['ws1', 'chatSessions', 'vs-1.json'] });
    expect(plan('vs-1.json', VSCODE)).toMatchObject({ provider: 'copilot-vscode', dest: ['ws-uploaded', 'chatSessions', 'vs-1.json'] });
    expect(plan('workspaceStorage/ws1/workspace.json', '{"folder":"file:///c%3A/Users/tester/webapp"}')).toEqual({ ok: true, provider: 'copilot-vscode', kind: 'extra', dest: ['ws1', 'workspace.json'] });
  });

  it('refuses unknown content and unsafe paths', () => {
    expect(plan('history.jsonl', '{"display":"hi","timestamp":1,"project":"/x"}\n').ok).toBe(false);
    expect(plan('package.json', '{"name":"x","scripts":{}}').ok).toBe(false);
    expect(plan('notes.txt', 'hello').ok).toBe(false);
    expect(plan('workspace.json', '{"folder":"file:///x"}').ok).toBe(false);
    expect(plan('../../etc/sess.jsonl', CLAUDE).ok).toBe(false);
    expect(plan('a\u0000b.jsonl', CLAUDE).ok).toBe(false);
    // 이름은 안전한 글자로만 만든다 (경로 구분자·상위 폴더 표시가 남지 않는다)
    const odd = plan('pro ject/..hidden/se:ss?.jsonl', CLAUDE);
    expect(odd).toMatchObject({ ok: true, dest: ['_hidden', 'se_ss_.jsonl'] });
    expect(safeName('..', 'x')).toBe('x');
    expect(safeName('한글 이름', 'x')).toBe('x');
    expect(safeName('a/b\\c', 'x')).toBe('a_b_c');
  });
});

describe('browser-side upload candidates', () => {
  it('picks session files and skips unrelated ones in a picked folder', () => {
    expect(uploadCandidate('projects/-x/abc.jsonl')).toBe('jsonl');
    expect(uploadCandidate('projects/-x/abc/subagents/agent-1.meta.json')).toBe('meta');
    expect(uploadCandidate('ws/chatSessions/a.json')).toBe('chat');
    expect(uploadCandidate('ws\\chatSessions\\a.json')).toBe('chat');
    expect(uploadCandidate('ws/workspace.json')).toBe('workspace');
    expect(uploadCandidate('a.json')).toBe('chat');
    expect(uploadCandidate('ws/chatSessions/shard.jsonl')).toBeNull();
    expect(uploadCandidate('ws/state.vscdb')).toBeNull();
    expect(uploadCandidate('proj/package.json')).toBeNull();
    expect(uploadCandidate('.claude/.credentials.json')).toBeNull();
  });
});

describe('repository address', () => {
  const ok = (input: string) => {
    const r = parseRepoUrl(input);
    if (!r.ok) throw new Error(r.reason);
    return r.repo;
  };

  it('accepts public GitHub and GitLab addresses in common shapes', () => {
    expect(ok('https://github.com/octo-cat/Hello.World')).toEqual({ host: 'github', path: 'octo-cat/Hello.World', name: 'Hello.World', refs: [], url: 'https://github.com/octo-cat/Hello.World' });
    expect(ok('github.com/octo/app.git').url).toBe('https://github.com/octo/app');
    expect(ok('git@github.com:octo/app.git').url).toBe('https://github.com/octo/app');
    expect(ok('http://github.com/octo/app/').url).toBe('https://github.com/octo/app');
    expect(ok('https://github.com/octo/app/tree/feature/login/src').refs).toEqual(['feature/login/src', 'feature']);
    expect(ok('https://github.com/octo/app/commit/0123abcd').refs).toEqual(['0123abcd']);
    expect(ok('https://github.com/octo/app/issues/3?x=1#y').refs).toEqual([]);
    expect(ok('https://gitlab.com/group/sub/app/-/tree/main')).toEqual({ host: 'gitlab', path: 'group/sub/app', name: 'app', refs: ['main'], url: 'https://gitlab.com/group/sub/app' });
  });

  it('rejects other hosts, credentials, ports and odd paths', () => {
    for (const bad of [
      '', 'not a url', 'https://example.com/a/b', 'https://github.com.evil.test/a/b', 'https://user:pw@github.com/a/b', 'https://github.com:8443/a/b',
      'file:///etc/passwd', 'ssh://github.com/a/b', 'https://127.0.0.1/a/b', 'https://github.com/a', 'https://github.com/a/..', 'https://github.com/-bad/repo',
      'https://github.com/a/b c', 'https://gitlab.com/onlyone', 'https://github.com/a/%2e%2e',
    ]) expect(parseRepoUrl(bad).ok, bad).toBe(false);
    // 위험한 브랜치 이름은 후보에서 뺀다 (기본 브랜치를 받는다)
    expect(ok('https://github.com/octo/app/tree/..%2F..').refs).toEqual([]);
    expect(ok('https://github.com/octo/app/tree/-x').refs).toEqual([]);
  });
});
