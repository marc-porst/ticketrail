export type {
  ActivityEntry,
  Attachment,
  ActivityKind,
  Hold,
  Column,
  Message,
  Mode,
  QuestionOption,
  TerminalWait,
  PastResult,
  PastSession,
  Task,
  TaskSession,
  TaskType,
} from '../../../src/core/task.ts';
export type { SessionEntry } from '../../../src/core/transcript.ts';
import type { FolderMemory as MemoryRead } from '../../../src/core/folder-memory.ts';
export type { MemoryPage, MemoryRun } from '../../../src/core/folder-memory.ts';
/** What the server answers for a folder's memory: what it read, and the summary being written. */
export type FolderMemory = MemoryRead & { job: { running: boolean; error: string | null } };
/** What a summary reads at most; the limit itself is EXCERPT_LIMIT characters on the server. */
export const EXCERPT_TOKENS = 15_000;
export type { SessionSnapshot } from '../../../src/server/session.ts';
export {
  COLUMNS,
  COLUMN_LABELS,
  COLUMN_HINTS,
  MAX_LABELS,
  MAX_LABEL_LENGTH,
  MAX_RELATED,
  TASK_TYPES,
  TYPE_LABELS,
  isReadOnlyType,
  needsUser,
  openOffer,
  normalizeTask,
  pendingQuestion,
} from '../../../src/core/task.ts';
export { formatBytes, isImage } from '../../../src/core/files.ts';
export type { Folder, FolderColor, FolderPermissionMode } from '../../../src/core/folder.ts';
export {
  FOLDER_COLORS,
  MAX_FOLDER_NAME,
  MAIN_SESSION,
  MODEL_ALIASES,
  effectiveFolder,
  folderWorkerName,
  claimOrder,
  laneOrder,
  mayClaim,
  normalizeFolders,
  normalizeMain,
} from '../../../src/core/folder.ts';
export type { FolderRules, RuleList } from '../../../src/core/permissions.ts';
export { SENSITIVE_RULES, WEB_RULES, normalizeRules, readableRule } from '../../../src/core/permissions.ts';
export { modelLabel } from '../../../src/core/model.ts';

export type { FolderSessionState, WaitingWorker, WorkerPresence } from '../../../src/core/presence.ts';
export type { ChatAction } from '../../../src/core/chat-action.ts';
export { canUndo, undoProblem } from '../../../src/core/chat-action.ts';
export type { BoardMessage, CardIdea } from '../../../src/core/board-chat.ts';
export type { ChatState } from '../../../src/server/chat-runner.ts';
export type { Skill, SkillSummary } from '../../../src/core/skills.ts';
export type { ContextDoc, ContextListing, ContextMode, ContextSummary } from '../../../src/core/context-rules.ts';
export {
  CLAUDE_MD,
  CLAUDE_MD_LINES,
  CONTEXT_TOKENS_WARN,
  MAX_CONTEXT_BYTES,
  PROJECT_SCOPE,
  contextNameFrom,
  estimateTokens,
  hasHints,
  isContextName,
  sameName,
  textForClaude,
  tokensPerCard,
  withoutHints,
} from '../../../src/core/context-rules.ts';
export { CONTEXT_TEMPLATES } from '../../../src/core/context-templates.ts';
export type { Agent, AgentSummary } from '../../../src/core/agents.ts';
export { AGENT_TEMPLATES } from '../../../src/core/agent-templates.ts';
export type { ImportResult, RepoScan, RepoSkill } from '../../../src/core/skill-import.ts';
export { isSkillName, MAX_SKILL_DESCRIPTION, parseFrontmatter } from '../../../src/core/skill-rules.ts';

export interface ColumnMeta {
  id: import('../../../src/core/task.ts').Column;
  label: string;
  hint: string;
}

export interface Project {
  name: string;
  path: string;
  shortPath: string;
}

export interface NotificationSettings {
  sound: boolean;
  desktop: boolean;
  onStart: boolean;
}

export interface BoardSnapshot {
  title: string;
  /** Absent when an older server is serving this page. */
  settings?: NotificationSettings;
  /** Whether runs' sessions are saved with their cards. Absent from an older server. */
  keepSessions?: boolean;
  /** Whether Claude answers chat messages directly. Absent from an older server. */
  chatReplies?: boolean;
  /** Whether that works from this browser: only on the machine serving the board. */
  chatLocal?: boolean;
  /** The conversation about the whole board. Absent from an older server. */
  boardChat?: import('../../../src/core/board-chat.ts').BoardMessage[];
  /** Chats Claude is answering right now, or failed to: a card's, or `board`. */
  chat?: import('../../../src/server/chat-runner.ts').ChatState[];
  /** Absent when an older server is serving this page. */
  project?: Project;
  columns: ColumnMeta[];
  /** Absent when an older server is serving this page. Empty on most boards. */
  folders?: import('../../../src/core/folder.ts').Folder[];
  /** The board's main session. Absent when an older server is serving this page. */
  main?: import('../../../src/core/folder.ts').Folder;
  tasks: import('../../../src/core/task.ts').Task[];
  /** Absent when an older server is serving this page. */
  workers?: import('../../../src/core/presence.ts').WorkerPresence;
}
