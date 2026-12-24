import { normalizeActions, type ChatAction } from './chat-action.ts';
import { isSkillName } from './skill-rules.ts';
import type { GrantScope } from './permissions.ts';

export const COLUMNS = [
  'backlog',
  'plan',
  'user-input',
  'implement',
  'in-progress',
  'planned',
  'done',
] as const;

export type Column = (typeof COLUMNS)[number];

export const COLUMN_LABELS: Record<Column, string> = {
  backlog: 'Backlog',
  plan: 'Plan',
  'user-input': 'User Input',
  implement: 'Implement',
  'in-progress': 'In Progress',
  planned: 'Planned',
  done: 'Done',
};

export const COLUMN_HINTS: Record<Column, string> = {
  backlog: 'Not touched by Claude. Draft cards here.',
  plan: 'Queued for Claude to plan.',
  'user-input': 'Waiting for your answer.',
  implement: 'Queued for Claude to build. Top card first.',
  'in-progress': 'Claude is working on this right now.',
  planned: 'Plan ready for your review.',
  done: 'Finished.',
};

/** Columns Claude pulls work from, in priority order. */
export const QUEUE_COLUMNS: Column[] = ['implement', 'plan'];

/** What kind of work a card is. Optional — a card may stay untyped. */
export const TASK_TYPES = ['feature', 'bug', 'investigation', 'question'] as const;

export type TaskType = (typeof TASK_TYPES)[number];

export const TYPE_LABELS: Record<TaskType, string> = {
  feature: 'Feature',
  bug: 'Bug',
  investigation: 'Investigation',
  question: 'Question',
};

/**
 * Types Claude must never write code for. An investigation produces a plan and
 * nothing else; a question produces an answer. Both are kept out of Implement.
 */
export const READ_ONLY_TYPES: readonly TaskType[] = ['investigation', 'question'];

export function isTaskType(value: unknown): value is TaskType {
  return typeof value === 'string' && (TASK_TYPES as readonly string[]).includes(value);
}

export function isReadOnlyType(type: TaskType | null): boolean {
  return type !== null && READ_ONLY_TYPES.includes(type);
}

/** Most a card may carry, and the longest a single one may be. */
export const MAX_LABELS = 8;
export const MAX_LABEL_LENGTH = 32;

/**
 * Trim, collapse inner whitespace, drop empties and duplicates. Comparison is
 * case-insensitive but the case the user typed is what gets stored, so "API"
 * stays "API" and never turns into "api" because someone typed it that way once.
 */
export function normalizeLabels(values: unknown): string[] {
  if (!Array.isArray(values)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of values) {
    if (typeof raw !== 'string') continue;
    const label = raw.trim().replace(/\s+/g, ' ').slice(0, MAX_LABEL_LENGTH);
    if (!label) continue;
    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(label);
    if (out.length === MAX_LABELS) break;
  }
  return out;
}

/** Most cards one card may link as related context. */
export const MAX_RELATED = 12;

/** Keep only distinct card ids, never the card itself, up to the cap. */
export function normalizeRelated(values: unknown, selfId: string): string[] {
  if (!Array.isArray(values)) return [];
  const out: string[] = [];
  for (const raw of values) {
    if (typeof raw !== 'string' || !raw || raw === selfId || out.includes(raw)) continue;
    out.push(raw);
    if (out.length === MAX_RELATED) break;
  }
  return out;
}

export type Mode = 'plan' | 'implement';
export type ActivityKind = 'info' | 'file' | 'test' | 'status' | 'error';
export type Role = 'claude' | 'user';

export interface ActivityEntry {
  at: string;
  kind: ActivityKind;
  text: string;
  /** The model behind this entry. Absent on anything the user did. */
  model?: string;
  /** Claude's own note on its work (`log`), so a running card can tell it from the board's notes. */
  step?: true;
}

/** One choice Claude offers with a question; the board shows it as a button. */
export interface QuestionOption {
  label: string;
  description?: string;
  /** Picking it gives a lasting permission, not a one-off answer: only from this machine. */
  grant?: GrantScope;
}

/** Most options one question may offer, and the longest a label or description may be. */
export const MAX_OPTIONS = 10;
export const MAX_OPTION_LABEL = 120;
export const MAX_OPTION_DESCRIPTION = 400;

export interface Message {
  id: string;
  at: string;
  role: Role;
  text: string;
  /** Set on a Claude message that blocks progress until answered. */
  needsAnswer?: boolean;
  /** Id of the message that answered this one. */
  answeredBy?: string;
  /** A question's choices. The user may still answer in their own words. */
  options?: QuestionOption[];
  /** More than one option may be picked. */
  multiSelect?: boolean;
  /** A short tag for the question, e.g. "Database". */
  header?: string;
  /** Questions asked together share a group, and the card waits until all are answered. */
  group?: string;
  /** Asked through a Claude Code tool in the terminal and caught by the Ticketrail hook. */
  source?: 'terminal';
  /** On an answer: the option labels the user picked. */
  choices?: string[];
  /** On a terminal question: which tool call it stands for, so the hooks can tell when the terminal answered it. */
  tool?: string;
  /** On a terminal question: the process of the hook waiting for its answer. */
  pid?: number;
  /** Set when the question was settled elsewhere (in the terminal) and no longer needs an answer here. */
  withdrawn?: string;
  /** A direct answer from the board's own chat Claude, not from a worker. */
  chat?: true;
  /** This chat answer offers to start work: the chat shows Implement and Plan buttons under it. */
  offer?: true;
  /** What the user started from that offer. */
  offerTaken?: Mode;
  /** What this chat answer did to the card, on the user's word. */
  actions?: ChatAction[];
}

/** The Claude Code session that answers a card's chat, and how far it has read. */
export interface ChatSession {
  id: string;
  /** The last message it has seen. */
  upTo: string | null;
  /** Fingerprint of the card as it was told, to notice edits. */
  card: string;
  /** When it last answered, and how many tokens its conversation held then. */
  at?: string;
  tokens?: number;
  /** The board chat only: what it was told, piece by piece, so the next message names just the changes. */
  told?: Record<string, string>;
}

/**
 * Claude is stopped in its terminal on something the board cannot answer: a
 * permission prompt, or a turn that ended mid-card. Reported by the
 * Notification hook, and cleared as soon as the session moves again.
 */
export interface TerminalWait {
  kind: 'permission' | 'idle' | 'other';
  text: string;
  at: string;
}

/** A result that a later run replaced, kept so it can still be read. */
export interface PastResult {
  /** When that run finished. */
  at: string;
  text: string;
}

/** Oldest past results are dropped beyond this many. */
export const MAX_RESULT_HISTORY = 20;

export interface Attachment {
  /** Also the on-disk basename inside .ticketrail/files/ */
  id: string;
  /** The name the file had when it was added. Display only. */
  name: string;
  mime: string;
  size: number;
  addedAt: string;
  addedBy: Role;
}

/**
 * Where a run's terminal output lives: a byte range of the Claude Code
 * transcript the worker was writing while it held the card.
 */
export interface TaskSession {
  /** CLAUDE_CODE_SESSION_ID of the worker. */
  id: string;
  /** Absolute path of that session's transcript (.jsonl). */
  transcript: string;
  /** Byte offset where this run began. */
  from: number;
  /** Byte offset where it stopped; null while it is still running. */
  to: number | null;
  /** Names this run's saved copy in .ticketrail/sessions/<task>/<run>.json. */
  run: string;
  /** When the run was claimed. */
  startedAt: string | null;
  /** Its entries were copied out of the transcript when it ended, so it outlives it. */
  saved: boolean;
}

/** A run whose session a later run replaced. Its entries live in the saved copy. */
export interface PastSession {
  run: string;
  startedAt: string | null;
  endedAt: string;
  mode: Mode | null;
  /** The Claude session it ran in and where in its transcript; null for runs from before this was kept. */
  session: string | null;
  from: number | null;
  to: number | null;
}

/** Oldest past sessions, and their saved copies, are dropped beyond this many. */
export const MAX_SESSION_HISTORY = 20;

/** What a run id may look like; it becomes a file name. */
export const RUN_ID = /^[A-Za-z0-9_-]{1,40}$/;

export interface Task {
  id: string;
  number: number;
  title: string;
  description: string;
  column: Column;
  order: string;
  /** null when the card is untyped, which is allowed and is the default. */
  type: TaskType | null;
  /** Id of the investigation this card was spawned from. */
  derivedFrom: string | null;
  /** Ids of cards whose context Claude should read with this one. */
  related: string[];
  /** Folder id, or null when the card is not in one. Folders are optional. */
  folder: string | null;
  /** Name of the project agent (.claude/agents/<name>.md) that works this card, or null. */
  agent: string | null;
  /** Only the named worker with this name may claim the card; null lets any worker take it. */
  worker: string | null;
  /** Name of the worker that claimed the most recent run, or null for an unnamed one. */
  claimedBy: string | null;
  /** Model of the most recent run on this card, used to notice a change. */
  model: string | null;
  /** The most recent run's slice of the worker's transcript, or null when none was recorded. */
  session: TaskSession | null;
  /** Earlier runs' sessions, oldest first. */
  sessionHistory: PastSession[];
  mode: Mode | null;
  returnColumn: Column | null;
  plan: string | null;
  result: string | null;
  /** Earlier results, oldest first. Empty until a card is finished twice. */
  resultHistory: PastResult[];
  labels: string[];
  attachments: Attachment[];
  activity: ActivityEntry[];
  messages: Message[];
  /** The session behind the chat's direct answers; null before the first one. */
  chatSession: ChatSession | null;
  /** Set while Claude waits in its terminal for something only the terminal can give. */
  waiting: TerminalWait | null;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  cancelRequested: boolean;
  archived: boolean;
  /** Queued, but the main session does not start it by itself. Any other worker may take it. */
  hold: Hold | null;
  /**
   * The Claude session this card was cut off in, or left waiting for an answer
   * when that session's run ended. A session that is reset after each card goes on
   * in it with this card; any other keeps its own. Gone once the card is claimed.
   */
  continues: string | null;
}

/**
 * Why the main session leaves a queued card: it was already waiting when the
 * main session came to this board, another device queued it, or the user
 * stopped the session on it. Moving the card on this computer, or a click on
 * Start there, ends it.
 */
export type Hold = 'update' | 'remote' | 'stopped';
export const HOLDS: readonly Hold[] = ['update', 'remote', 'stopped'];

export function isColumn(value: unknown): value is Column {
  return typeof value === 'string' && (COLUMNS as readonly string[]).includes(value);
}

export function now(): string {
  return new Date().toISOString();
}

export function makeId(prefix = 't'): string {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/** What `--worker <name>` accepts, and so what a card can be sent to. */
export const WORKER_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;

export function isWorkerName(value: unknown): value is string {
  return typeof value === 'string' && WORKER_NAME.test(value);
}

/** Tolerant reader: hand-edited or older task files still load. */
export function normalizeTask(raw: any, fallbackId: string): Task {
  const created = typeof raw?.createdAt === 'string' ? raw.createdAt : now();
  const id = typeof raw?.id === 'string' ? raw.id : fallbackId;
  return {
    id,
    number: Number.isFinite(raw?.number) ? Number(raw.number) : 0,
    title: typeof raw?.title === 'string' ? raw.title : 'Untitled',
    description: typeof raw?.description === 'string' ? raw.description : '',
    column: isColumn(raw?.column) ? raw.column : 'backlog',
    order: typeof raw?.order === 'string' && raw.order ? raw.order : 'n',
    type: isTaskType(raw?.type) ? raw.type : null,
    derivedFrom: typeof raw?.derivedFrom === 'string' ? raw.derivedFrom : null,
    related: normalizeRelated(raw?.related, id),
    folder: typeof raw?.folder === 'string' && raw.folder ? raw.folder : null,
    agent: isSkillName(raw?.agent) ? raw.agent : null,
    worker: isWorkerName(raw?.worker) ? raw.worker : null,
    claimedBy: typeof raw?.claimedBy === 'string' && raw.claimedBy ? raw.claimedBy : null,
    model: typeof raw?.model === 'string' && raw.model ? raw.model : null,
    session: normalizeSession(raw?.session),
    sessionHistory: Array.isArray(raw?.sessionHistory)
      ? raw.sessionHistory
          .filter((r: any) => typeof r?.run === 'string' && RUN_ID.test(r.run))
          .map((r: any) => ({
            run: r.run,
            startedAt: typeof r?.startedAt === 'string' ? r.startedAt : null,
            endedAt: typeof r?.endedAt === 'string' ? r.endedAt : created,
            mode: r?.mode === 'plan' || r?.mode === 'implement' ? r.mode : null,
            session: typeof r?.session === 'string' ? r.session : null,
            from: Number.isInteger(r?.from) && r.from >= 0 ? r.from : null,
            to: Number.isInteger(r?.to) && r.to >= 0 ? r.to : null,
          }))
          .slice(-MAX_SESSION_HISTORY)
      : [],
    mode: raw?.mode === 'plan' || raw?.mode === 'implement' ? raw.mode : null,
    returnColumn: isColumn(raw?.returnColumn) ? raw.returnColumn : null,
    plan: typeof raw?.plan === 'string' ? raw.plan : null,
    result: typeof raw?.result === 'string' ? raw.result : null,
    resultHistory: Array.isArray(raw?.resultHistory)
      ? raw.resultHistory
          .filter((r: any) => typeof r?.text === 'string')
          .map((r: any) => ({ at: typeof r?.at === 'string' ? r.at : created, text: r.text }))
          .slice(-MAX_RESULT_HISTORY)
      : [],
    labels: normalizeLabels(raw?.labels),
    attachments: Array.isArray(raw?.attachments)
      ? raw.attachments
          .filter((a: any) => typeof a?.id === 'string')
          .map((a: any) => ({
            id: a.id,
            name: typeof a?.name === 'string' ? a.name : a.id,
            mime: typeof a?.mime === 'string' ? a.mime : 'application/octet-stream',
            size: Number.isFinite(a?.size) ? Number(a.size) : 0,
            addedAt: typeof a?.addedAt === 'string' ? a.addedAt : created,
            addedBy: a?.addedBy === 'claude' ? 'claude' : 'user',
          }))
      : [],
    activity: Array.isArray(raw?.activity)
      ? raw.activity.map((a: any) => ({
          at: typeof a?.at === 'string' ? a.at : created,
          kind: (['info', 'file', 'test', 'status', 'error'].includes(a?.kind) ? a.kind : 'info') as ActivityKind,
          text: String(a?.text ?? ''),
          ...(typeof a?.model === 'string' && a.model ? { model: a.model } : {}),
          ...(a?.step === true ? { step: true as const } : {}),
        }))
      : [],
    messages: Array.isArray(raw?.messages)
      ? raw.messages.map((m: any, i: number) => {
          const options = normalizeOptions(m?.options);
          const actions = normalizeActions(m?.actions);
          const choices = Array.isArray(m?.choices) ? m.choices.filter((c: unknown) => typeof c === 'string') : [];
          return {
            id: typeof m?.id === 'string' ? m.id : `m${i}`,
            at: typeof m?.at === 'string' ? m.at : created,
            role: m?.role === 'user' ? 'user' : 'claude',
            text: String(m?.text ?? ''),
            ...(m?.needsAnswer ? { needsAnswer: true } : {}),
            ...(typeof m?.answeredBy === 'string' ? { answeredBy: m.answeredBy } : {}),
            ...(options.length ? { options } : {}),
            ...(options.length && m?.multiSelect === true ? { multiSelect: true } : {}),
            ...(typeof m?.header === 'string' && m.header.trim() ? { header: m.header.trim().slice(0, 40) } : {}),
            ...(typeof m?.group === 'string' && m.group ? { group: m.group } : {}),
            ...(m?.source === 'terminal' ? { source: 'terminal' as const } : {}),
            ...(choices.length ? { choices } : {}),
            ...(typeof m?.tool === 'string' && m.tool ? { tool: m.tool } : {}),
            ...(Number.isInteger(m?.pid) && m.pid > 0 ? { pid: m.pid } : {}),
            ...(typeof m?.withdrawn === 'string' && m.withdrawn ? { withdrawn: m.withdrawn } : {}),
            ...(m?.chat === true ? { chat: true as const } : {}),
            ...(m?.offer === true ? { offer: true as const } : {}),
            ...(m?.offerTaken === 'plan' || m?.offerTaken === 'implement' ? { offerTaken: m.offerTaken } : {}),
            ...(actions.length ? { actions } : {}),
          };
        })
      : [],
    chatSession: normalizeChatSession(raw?.chatSession),
    // only meaningful while the card sits on User Input; any move away ends it
    waiting: isColumn(raw?.column) && raw.column === 'user-input' ? normalizeWaiting(raw?.waiting, created) : null,
    createdAt: created,
    updatedAt: typeof raw?.updatedAt === 'string' ? raw.updatedAt : created,
    startedAt: typeof raw?.startedAt === 'string' ? raw.startedAt : null,
    finishedAt: typeof raw?.finishedAt === 'string' ? raw.finishedAt : null,
    cancelRequested: raw?.cancelRequested === true,
    archived: raw?.archived === true,
    // only means something while the card waits in a queue
    hold: (raw?.column === 'plan' || raw?.column === 'implement') && HOLDS.includes(raw?.hold) ? raw.hold : null,
    continues: typeof raw?.continues === 'string' ? raw.continues : null,
  };
}

/** Keep options with a label, trimmed and capped; duplicates by label are dropped. */
export function normalizeOptions(values: unknown): QuestionOption[] {
  if (!Array.isArray(values)) return [];
  const out: QuestionOption[] = [];
  const seen = new Set<string>();
  for (const raw of values) {
    const source = typeof raw === 'string' ? { label: raw } : raw;
    const label = typeof source?.label === 'string' ? source.label.trim().slice(0, MAX_OPTION_LABEL) : '';
    if (!label || seen.has(label)) continue;
    seen.add(label);
    const description =
      typeof source?.description === 'string' ? source.description.trim().slice(0, MAX_OPTION_DESCRIPTION) : '';
    const grant = source?.grant === 'session' || source?.grant === 'folder' ? (source.grant as GrantScope) : null;
    out.push({ label, ...(description ? { description } : {}), ...(grant ? { grant } : {}) });
    if (out.length === MAX_OPTIONS) break;
  }
  return out;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function normalizeChatSession(raw: any): ChatSession | null {
  if (typeof raw?.id !== 'string' || !UUID.test(raw.id)) return null;
  return {
    id: raw.id,
    upTo: typeof raw.upTo === 'string' ? raw.upTo : null,
    card: typeof raw.card === 'string' ? raw.card : '',
    ...(typeof raw.at === 'string' ? { at: raw.at } : {}),
    ...(Number.isFinite(raw.tokens) ? { tokens: Number(raw.tokens) } : {}),
    ...(raw.told && typeof raw.told === 'object' && !Array.isArray(raw.told)
      ? { told: Object.fromEntries(Object.entries(raw.told).filter((e): e is [string, string] => typeof e[1] === 'string')) }
      : {}),
  };
}

function normalizeWaiting(raw: any, fallbackAt: string): TerminalWait | null {
  if (!raw || typeof raw !== 'object') return null;
  const kind = raw.kind === 'permission' || raw.kind === 'idle' ? raw.kind : 'other';
  return {
    kind,
    text: typeof raw.text === 'string' ? raw.text : '',
    at: typeof raw.at === 'string' ? raw.at : fallbackAt,
  };
}

function isOffset(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function normalizeSession(raw: any): TaskSession | null {
  if (typeof raw?.id !== 'string' || !raw.id) return null;
  if (typeof raw?.transcript !== 'string' || !raw.transcript) return null;
  if (!isOffset(raw?.from)) return null;
  const to = isOffset(raw?.to) && raw.to >= raw.from ? raw.to : null;
  return {
    id: raw.id,
    transcript: raw.transcript,
    from: raw.from,
    to,
    // sessions recorded before runs were saved get a stable id of their own
    run: typeof raw?.run === 'string' && RUN_ID.test(raw.run) ? raw.run : `r${raw.from}`,
    startedAt: typeof raw?.startedAt === 'string' ? raw.startedAt : null,
    saved: raw?.saved === true,
  };
}

function isOpen(m: Message): boolean {
  return m.role === 'claude' && Boolean(m.needsAnswer) && !m.answeredBy && !m.withdrawn;
}

/**
 * The open question blocking a task, if any: the latest one Claude asked, or,
 * when it was asked together with others, the first of those still open, so
 * a set of questions is answered in the order it was asked.
 */
export function pendingQuestion(task: Task): Message | null {
  for (let i = task.messages.length - 1; i >= 0; i--) {
    const m = task.messages[i];
    if (!isOpen(m)) continue;
    if (!m.group) return m;
    return task.messages.find((q) => q.group === m.group && isOpen(q)) ?? m;
  }
  return null;
}

/**
 * The chat offer the user can still take up: on Claude's latest message, not
 * taken yet, and made after the card's last run began -- a run in between has
 * overtaken it. Nothing to start while the card is being worked or blocked.
 */
export function openOffer(task: Task): Message | null {
  if (task.column === 'in-progress' || task.waiting || pendingQuestion(task)) return null;
  const last = task.messages.findLast((m) => m.role === 'claude');
  if (!last?.offer || last.offerTaken) return null;
  return task.startedAt && task.startedAt > last.at ? null : last;
}

/**
 * User messages the chat still owes an answer: everything the user wrote after
 * `after` (else after the chat's last answer) that did not answer a question.
 */
export function unansweredMessages(task: Task, after?: string | null): Message[] {
  const answers = new Set(task.messages.map((m) => m.answeredBy).filter(Boolean));
  const from = after ? task.messages.findIndex((m) => m.id === after) : task.messages.findLastIndex((m) => m.chat);
  return task.messages.slice(from + 1).filter((m) => m.role === 'user' && !answers.has(m.id));
}

/** A worker has this card: it is on it now, or waits on it for an answer. */
export function isHeld(task: Pick<Task, 'column' | 'returnColumn'>): boolean {
  return task.column === 'in-progress' || (task.column === 'user-input' && task.returnColumn === 'in-progress');
}

/**
 * Might this be asking to stop the work? Deliberately generous, in the common
 * languages: it only decides whether Claude reads the message right away; what
 * the user really wants, Claude decides from the whole message.
 */
const STOP_WORDS =
  /\b(stop\w*|halt\w*|abort\w*|cancel\w*|quit|pause\w*|backlog|put (it|this) back|leave it|enough|stopp\w*|auf(zu)?h[oö]r\w*|h[oö]re?\b.*\bauf|anhalten|abbrech\w*|abbruch|brich\b.*\bab|beend\w*|lass (es|das)|zur[uü]ck|arr[eê]t\w*|annul\w*|det[eé]n\w*|par[ae]r?|cancela\w*|ferma\w*|interromp\w*|annulla\w*|stoppen|przesta[nń]\w*|zatrzym\w*)/i;

/**
 * The user's latest message on a card a chat would normally leave to the
 * worker, if it may be asking to stop: typed, not a clicked option, and not
 * answered by the chat yet. `upTo` looks at the thread as it was then.
 */
export function stopMessage(task: Task, after?: string | null, upTo?: string | null): Message | null {
  const end = upTo ? task.messages.findIndex((m) => m.id === upTo) + 1 : task.messages.length;
  const thread = task.messages.slice(0, end);
  const from = after ? thread.findIndex((m) => m.id === after) : thread.findLastIndex((m) => m.chat);
  const last = thread.slice(from + 1).findLast((m) => m.role === 'user');
  if (!last || last.choices?.length || !STOP_WORDS.test(last.text)) return null;
  const answer = task.messages.some((m) => m.answeredBy === last.id);
  return isHeld(task) || answer ? last : null;
}

/**
 * Did this run have the card: claim it, or end it? A session that goes on after
 * it was cut off sometimes finishes its card without claiming it again.
 */
export function workedSince(task: Task, by: { worker: string | null; session: string | null }, since: string): boolean {
  if (task.claimedBy !== by.worker && !(by.session && task.session?.id === by.session)) return false;
  return (task.startedAt ?? '') >= since || (task.finishedAt ?? '') >= since || task.activity.some((a) => a.kind === 'error' && a.at >= since);
}

/** The card needs the user: an open question, or Claude waiting in its terminal. */
export function needsUser(task: Task): boolean {
  return Boolean(task.waiting) || pendingQuestion(task) !== null;
}

/** Every question still open in a group, in the order they were asked. */
export function openInGroup(task: Task, group: string): Message[] {
  return task.messages.filter((m) => m.group === group && isOpen(m));
}
