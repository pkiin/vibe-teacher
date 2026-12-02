/**
 * 제공자에 독립적인 정규화 도메인 모델.
 * 서버 어댑터, 분석기, 라우트, 프론트 컴포넌트가 모두 이 타입을 기준으로 동작한다.
 */

export type Provider = 'claude-code' | 'codex' | 'copilot-cli' | 'copilot-vscode';

export const PROVIDERS: Provider[] = ['claude-code', 'codex', 'copilot-cli', 'copilot-vscode'];

export type Readable = 'ok' | 'denied' | 'missing';

/** 홈 디렉터리 하나 = 계정 하나 */
export interface Account {
  id: string;
  username: string;
  homePath: string;
  isCurrent: boolean;
  readable: Readable;
  sourceCount: number;
  sessionCount: number;
  projectCount: number;
  lastActivityAt?: string;
  /** upload: 사용자가 직접 올린 기록을 모은 계정 (서버의 홈 디렉터리가 아님). 없으면 홈 디렉터리 계정 */
  kind?: 'home' | 'upload';
}

export interface Source {
  id: string;
  accountId: string;
  provider: Provider;
  path: string;
  label: string;
  /** upload: 사용자가 올린 기록을 앱 저장소에 둔 위치 (설정 화면에서 켜고 끄지 않는다) */
  kind: 'default' | 'custom' | 'upload';
  enabled: boolean;
}

export interface SourceStatus extends Source {
  exists: boolean;
  readable: Readable;
  sessionCount: number;
  lastModified?: string;
  note?: string;
}

export interface Project {
  id: string;
  accountId: string;
  rootPath: string;
  name: string;
  exists: boolean;
  providers: Provider[];
  sessionCount: number;
  lastActivityAt?: string;
  note?: string;
  /**
   * upload: 올린 기록으로 만든 프로젝트. rootPath 는 기록한 컴퓨터의 경로(표시용)일 뿐 서버 경로가 아니다.
   * 코드는 연결한 저장소(repo)에서만 읽고, exists 는 저장소를 받아 왔는지를 뜻한다.
   */
  origin?: 'local' | 'upload';
  repo?: ProjectRepoLink;
}

/**
 * 올린 기록 프로젝트의 코드 사본. 저장소 주소로 받아 왔거나(url·host) 코드 zip 파일을 직접 올린 것(archiveName)이다.
 * 어느 쪽이든 서버에 풀어 둔 사본만 읽는다.
 */
export interface ProjectRepoLink {
  /** 정리한 저장소 주소 (https://github.com/owner/name). zip 파일로 올린 코드에는 없다 */
  url?: string;
  host?: 'github' | 'gitlab';
  /** zip 파일로 올린 코드면 그 파일 이름 (보여 주기용). 다시 받을 주소가 없으므로 새 zip 을 올려 바꾼다 */
  archiveName?: string;
  /** 요청한 브랜치·태그·커밋. 없으면 기본 브랜치 */
  ref?: string;
  /** 받아 온 커밋 (압축 파일이 알려 준 경우) */
  head?: string;
  fetchedAt: string;
  files: number;
  bytes: number;
  /** 크기·개수 상한이나 비밀 파일 규칙으로 풀지 않은 파일 수 */
  skipped: number;
  /** 액세스 토큰으로 받아 온 저장소(비공개 저장소). 토큰은 저장하지 않으므로 다시 받을 때 다시 넣어야 한다 */
  tokenUsed?: boolean;
}

export interface SessionCounts {
  human: number;
  assistant: number;
  toolCalls: number;
  slashCommands: number;
  subagents: number;
}

export interface SessionSummary {
  /** base64url(`${provider}\0${filePath}`) — 상태 없이 복원 가능한 키 */
  key: string;
  accountId: string;
  provider: Provider;
  sourceId: string;
  projectId: string;
  projectRoot: string;
  sessionId: string;
  title: string;
  firstPrompt?: string;
  startedAt?: string;
  endedAt?: string;
  filePath: string;
  fileSize: number;
  fileMtime: number;
  counts: SessionCounts;
  models: string[];
  gitBranch?: string;
  toolVersion?: string;
  isLive?: boolean;
  parseWarnings?: string[];
  /** 사용자가 올린 기록. filePath 는 앱 저장소 안의 사본이고 projectRoot 는 기록한 컴퓨터의 경로다 */
  uploaded?: boolean;
}

export type MessageRole =
  | 'human'
  | 'slash-command'
  | 'assistant'
  | 'tool_use'
  | 'tool_result'
  | 'system-injected'
  | 'interrupt';

export interface MessageMeta {
  /** 기록이 구분해 주는 진행 알림 / 사용자에게 전달한 최종 답변 */
  phase?: 'commentary' | 'final_answer';
  openedFiles?: string[];
  commandName?: string;
  commandArgs?: string;
  model?: string;
  viaLocalCommand?: boolean;
  subagentId?: string;
  hasImage?: boolean;
  subtype?: string;
}

export interface Message {
  id: string;
  index: number;
  role: MessageRole;
  timestamp?: string;
  text?: string;
  toolCall?: ToolCall;
  toolUseId?: string;
  isError?: boolean;
  meta?: MessageMeta;
}

export type ToolCategory =
  | 'shell'
  | 'file_write'
  | 'file_edit'
  | 'file_read'
  | 'search'
  | 'agent'
  | 'web'
  | 'question'
  | 'plan'
  | 'other';

export interface FileResult {
  kind: 'create' | 'update' | 'delete';
  filePath: string;
  linesAdded?: number;
  linesRemoved?: number;
}

export interface ShellResult {
  stdout: string;
  stderr: string;
  interrupted?: boolean;
  exitCode?: number;
}

export interface ToolResult {
  ok: boolean;
  summary: string;
  structured?: FileResult | ShellResult;
}

export interface ToolCall {
  id: string;
  name: string;
  category: ToolCategory;
  command?: string;
  description?: string;
  paths: string[];
  /** 축약된 원본 입력 (긴 문자열은 잘림) */
  input: unknown;
  result?: ToolResult;
  /** 서브에이전트 안에서 실행된 호출이면 그 id */
  subagentId?: string;
  messageIndex?: number;
  /** 서브에이전트 호출이면 부모 세션에서 Agent 도구를 호출한 메시지 인덱스 */
  parentMessageIndex?: number;
  timestamp?: string;
}

export interface NormalizedSession extends SessionSummary {
  messages: Message[];
  toolCalls: ToolCall[];
  parseWarnings: string[];
}

/** 사람 프롬프트 하나와 다음 프롬프트 전까지의 활동 묶음 */
export interface TurnGroup {
  promptIndex: number;
  promptText: string;
  startedAt?: string;
  endedAt?: string;
  messageRange: [number, number];
  toolCallIds: string[];
  filesTouched: string[];
  /** 작업 뒤에 남긴 답변 원문 전체. 화면 표시용이며 전송용 요약은 digest에서 따로 제한한다. */
  finalAssistantText?: string;
  finalAssistantIndex?: number;
  finalAssistantAt?: string;
  interrupted?: boolean;
}

// ---- 분석 결과 ----

export interface Evidence {
  toolCallId?: string;
  messageIndex?: number;
  snippet: string;
}

export interface FileFact {
  path: string;
  relPath?: string;
  language?: string;
  via: 'tool' | 'shell' | 'patch';
  count: number;
  evidence: Evidence[];
}

export type CommandCategory =
  | 'install'
  | 'git'
  | 'test'
  | 'run'
  | 'build'
  | 'scaffold'
  | 'deploy'
  | 'file'
  | 'inspect'
  | 'other';

export interface CommandFact {
  command: string;
  category: CommandCategory;
  count: number;
  failed: number;
  evidence: Evidence[];
}

export type PackageManager =
  | 'npm'
  | 'pnpm'
  | 'yarn'
  | 'bun'
  | 'pip'
  | 'uv'
  | 'poetry'
  | 'cargo'
  | 'go'
  | 'gem'
  | 'brew'
  | 'apt';

export interface PackageFact {
  manager: PackageManager;
  name: string;
  dev?: boolean;
  evidence: Evidence[];
}

export interface GitCommitFact {
  message?: string;
  hash?: string;
  pushed?: boolean;
  evidence: Evidence[];
}

export interface ServerFact {
  command: string;
  port?: number;
  evidence: Evidence[];
}

export interface StackFact {
  id: string;
  name: string;
  kind: 'language' | 'framework' | 'tool' | 'service';
  evidence: Evidence[];
}

export interface BuiltStats {
  humanMessages: number;
  toolCalls: number;
  durationMin?: number;
  errors: number;
}

export interface BuiltSummary {
  filesCreated: FileFact[];
  filesModified: FileFact[];
  filesDeleted: FileFact[];
  dirsCreated: string[];
  commandsRun: CommandFact[];
  packagesInstalled: PackageFact[];
  gitCommits: GitCommitFact[];
  gitInitialized: boolean;
  testsRun: CommandFact[];
  serversStarted: ServerFact[];
  stack: StackFact[];
  timeline: TurnGroup[];
  stats: BuiltStats;
}

export interface ConceptLink {
  title: string;
  url: string;
}

export interface ConceptLlmNote {
  explanation: string;
  whyHere: string;
  example?: string | null;
}

export interface ConceptHit {
  id: string;
  name: string;
  category: string;
  level: 'beginner' | 'intermediate';
  explanation: string;
  whyHere: string;
  /** 단순 대화 언급과 실제 파일·명령 등의 기록을 구분한다. AI 추가 개념은 생략 가능. */
  contextKind?: 'activity' | 'mention';
  score: number;
  evidence: Evidence[];
  links?: ConceptLink[];
  llm?: ConceptLlmNote;
}

export interface UserMessageItem {
  index: number;
  timestamp?: string;
  kind: 'human' | 'slash-command';
  text: string;
  chars: number;
  openedFiles?: string[];
  commandName?: string;
  interruptedNext?: boolean;
  turnDurationSec?: number;
  viaLocalCommand?: boolean;
}

export interface UserMessagesStats {
  human: number;
  slashCommands: number;
  totalChars: number;
  avgChars: number;
  firstAt?: string;
  lastAt?: string;
}

export interface UserMessagesResult {
  items: UserMessageItem[];
  stats: UserMessagesStats;
}
