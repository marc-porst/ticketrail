import fs from 'node:fs';
import path from 'node:path';
import { pathsFor, type Paths } from './paths.ts';
import { undoProblem, type CardChange, type ChatAction } from './chat-action.ts';
import { withLock } from './lock.ts';
import { orderBetween, orderFirst, orderLast } from './order.ts';
import { displayName, safeExtension } from './files.ts';
import { claudeHome, modelLabel } from './model.ts';
import { SessionReader, isTranscriptPath, lastEntries, type SessionEntry } from './transcript.ts';
import { isSkillName } from './skill-rules.ts';
import { removeFolderContext } from './context.ts';
import {
  type Folder,
  type FolderColor,
  FOLDER_COLORS,
  cleanFolderName,
  isFolderColor,
  isFolderPermissionMode,
  readFolderModel,
  MAIN_SESSION,
  laneOrder,
  mayClaim,
  normalizeFolders,
  normalizeMain,
  type FolderPermissionMode,
} from './folder.ts';
import { MAX_RULES, RULE_LISTS, defaultRules, isRule, type GrantScope, type RuleList } from './permissions.ts';
import {
  type Attachment,
  COLUMN_LABELS,
  COLUMNS,
  MAX_RESULT_HISTORY,
  MAX_SESSION_HISTORY,
  RUN_ID,
  QUEUE_COLUMNS,
  isColumn,
  isHeld,
  isReadOnlyType,
  makeId,
  normalizeLabels,
  normalizeRelated,
  isWorkerName,
  normalizeOptions,
  normalizeTask,
  needsUser,
  now,
  openInGroup,
  openOffer,
  pendingQuestion,
  type ActivityEntry,
  type ActivityKind,
  type ChatSession,
  type Column,
  type Message,
  type Mode,
  type PastSession,
  type QuestionOption,
  type Task,
  type TaskType,
  type TerminalWait,
  TYPE_LABELS,
} from './task.ts';

/** What a question carries besides its text: the choices the board shows as buttons. */
export interface QuestionInput {
  options?: (QuestionOption | string)[];
  multiSelect?: boolean;
  header?: string;
}

/** Board-wide alert settings, shared by everyone who opens this board. */
export interface NotificationSettings {
  sound: boolean;
  desktop: boolean;
  /** Also alert when Claude picks a card up, not just when it needs you. */
  onStart: boolean;
}

export interface BoardConfig {
  version: number;
  port: number;
  title: string;
  notifications: NotificationSettings;
  /** Note which model Claude was running on each status change. */
  recordModel: boolean;
  /** Record where in the worker's Claude Code transcript each run lives, for the Session tab. */
  liveSession: boolean;
  /** Save a copy of each run's session in .ticketrail/sessions/ when it ends. */
  keepSessions: boolean;
  /** Claude answers chat messages directly; off, they are notes for the next run. */
  chatReplies: boolean;
  /** false: never install the Claude Code hooks (questions and terminal waits on the card). */
  hooks?: boolean;
}

export const DEFAULT_CONFIG: BoardConfig = {
  version: 1,
  port: 4321,
  title: 'Ticketrail',
  notifications: { sound: true, desktop: true, onStart: false },
  recordModel: true,
  liveSession: true,
  keepSessions: true,
  chatReplies: true,
};

/**
 * An error the caller asked for rather than a fault: the HTTP layer turns the
 * `status` into a real status code instead of a blanket 500.
 */
export function refuse(status: number, message: string): Error {
  return Object.assign(new Error(message), { status });
}

function requireWorkerName(name: string): string {
  if (!isWorkerName(name)) throw refuse(400, `"${name}" is not a usable worker name`);
  return name;
}

/** An agent name as a card stores it. Whether the file exists is checked when the card is claimed. */
function requireAgentName(name: string): string {
  if (!isSkillName(name)) throw refuse(400, `"${name}" is not a valid agent name`);
  return name;
}

export function writeJsonAtomic(file: string, data: unknown): void {
  const dir = path.dirname(file);
  const tmp = path.join(dir, `.tmp-${path.basename(file)}-${process.pid}-${Date.now()}`);
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

/** Bytes in a file right now, or null when it cannot be read. */
function sizeOf(file: string): number | null {
  try {
    return fs.statSync(file).size;
  } catch {
    return null;
  }
}

/** A run's session as saved when it ended: everything the Session tab needs, without the transcript. */
export interface SavedSession {
  run: string;
  startedAt: string | null;
  endedAt: string;
  mode: Mode | null;
  model: string | null;
  /** The run was longer than what was kept; its start is missing. */
  clipped: boolean;
  entries: SessionEntry[];
}

/** The most entries a saved run keeps: the last ones. Output in each is already cut short. */
export const MAX_SAVED_ENTRIES = 2000;

export function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

/** Whether a hook process is still running. A question without one counts as gone. */
function alive(pid: number | undefined): boolean {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export class Store {
  readonly root: string;
  readonly paths: Paths;

  /**
   * The model driving this process, stamped onto the status changes Claude
   * makes. The store never works this out for itself: the CLI sets it, the
   * server leaves it null, so moves you make in the browser are never
   * attributed to a model.
   */
  model: string | null;

  /**
   * The Claude Code session this process runs in, so a claim can note where
   * in its transcript the run begins. Set by the CLI, like `model`.
   */
  session: { id: string; transcript: string } | null;

  /** This store writes for another device; see asRemote. */
  private remote = false;
  /** The store itself, also when reached through `asRemote`. What outlives a request keeps this one. */
  readonly base: Store = this;

  constructor(
    root: string,
    options: { model?: string | null; session?: { id: string; transcript: string } | null } = {},
  ) {
    this.root = root;
    this.paths = pathsFor(root);
    this.model = options.model ?? null;
    this.session = options.session ?? null;
  }

  /**
   * The same board, written to from another device. A card such a write leaves
   * in Plan or Implement is put on hold in that very write, so the main
   * session, which starts Claude on this machine, never runs it unasked.
   */
  asRemote(): Store {
    const view = Object.create(this) as Store;
    view.remote = true;
    return view;
  }

  /**
   * Close the running slice of the transcript, and copy its entries into
   * .ticketrail/sessions/ so the run can still be read once Claude Code has
   * cleaned the transcript up. Saving is best effort: a run that could not be
   * saved is still readable from the transcript while that exists.
   */
  private endSession(task: Task): void {
    const session = task.session;
    if (!session) return;
    if (session.to === null) {
      const size = sizeOf(session.transcript);
      session.to = size === null ? session.from : Math.max(session.from, size);
    }
    if (session.saved || this.config().keepSessions === false) return;
    // the path comes from a task file anyone can edit, so it is checked like the server checks it
    if (!isTranscriptPath(session.transcript, claudeHome())) return;
    try {
      const reader = new SessionReader(session.transcript, session.from, this.root);
      const kept = lastEntries(reader.read(session.to), MAX_SAVED_ENTRIES);
      const saved: SavedSession = {
        run: session.run,
        startedAt: session.startedAt,
        endedAt: now(),
        mode: task.mode,
        model: task.model,
        clipped: reader.clipped || kept.cut,
        entries: kept.entries,
      };
      const file = this.sessionFile(task.id, session.run);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      writeJsonAtomic(file, saved);
      session.saved = true;
    } catch {
      /* the transcript is still there to read from */
    }
  }

  /** Where a run's saved session lives. */
  sessionFile(taskId: string, run: string): string {
    if (!RUN_ID.test(run) || !/^[A-Za-z0-9_-]+$/.test(taskId)) throw refuse(400, `"${run}" is not a run id`);
    return path.join(this.paths.sessions, taskId, `${run}.json`);
  }

  /** A run's saved session, or null when it was never saved or has been removed. */
  savedSession(taskId: string, run: string): SavedSession | null {
    const saved = readJson<SavedSession>(this.sessionFile(taskId, run));
    return saved && Array.isArray(saved.entries) ? saved : null;
  }

  /**
   * Forget a card's sessions: the current one, its history, and every saved
   * copy. The transcripts themselves are Claude Code's and stay where they are.
   * A run still being written is refused -- it would only come back.
   */
  clearSession(id: string): Task {
    const task = this.update(id, (t) => {
      if (t.session && t.session.to === null && (t.column === 'in-progress' || t.column === 'user-input')) {
        throw refuse(409, 'Claude is still working on this card. Clear its session once the run has finished.');
      }
      if (!t.session && !t.sessionHistory.length) return false;
      t.session = null;
      t.sessionHistory = [];
      t.activity.push({ at: now(), kind: 'info', text: 'Session cleared.' });
    });
    fs.rmSync(path.join(this.paths.sessions, task.id), { recursive: true, force: true });
    return task;
  }

  /**
   * A new run begins: the session so far becomes history, saved if it was
   * not already, and the oldest saved copies beyond the cap are deleted.
   */
  private retireSession(task: Task): void {
    const session = task.session;
    if (!session) return;
    this.endSession(task);
    if (session.saved) {
      const past: PastSession = {
        run: session.run,
        startedAt: session.startedAt,
        // finishedAt is cleared when a card is queued again; the saved copy knows when the run ended
        endedAt: this.savedSession(task.id, session.run)?.endedAt ?? task.finishedAt ?? now(),
        mode: task.mode,
        session: session.id,
        from: session.from,
        to: session.to,
      };
      const history = [...task.sessionHistory.filter((h) => h.run !== session.run), past];
      for (const dropped of history.slice(0, Math.max(0, history.length - MAX_SESSION_HISTORY))) {
        fs.rmSync(this.sessionFile(task.id, dropped.run), { force: true });
      }
      task.sessionHistory = history.slice(-MAX_SESSION_HISTORY);
    }
    task.session = null;
  }

  /** A status entry, carrying the model when one is known. */
  private status(text: string, kind: ActivityKind = 'status'): ActivityEntry {
    return { at: now(), kind, text, ...(this.model ? { model: this.model } : {}) };
  }

  // ---------------------------------------------------------------- setup

  static init(root: string, overrides: Partial<BoardConfig> = {}): Store {
    const store = new Store(root);
    fs.mkdirSync(store.paths.tasks, { recursive: true });
    fs.mkdirSync(store.paths.files, { recursive: true });
    fs.mkdirSync(store.paths.locks, { recursive: true });
    fs.mkdirSync(store.paths.runtime, { recursive: true });
    if (!fs.existsSync(store.paths.config)) {
      writeJsonAtomic(store.paths.config, { ...DEFAULT_CONFIG, ...overrides });
    } else if (Object.keys(overrides).length) {
      store.saveConfig({ ...store.config(), ...overrides });
    }
    return store;
  }

  /**
   * What to call this board. An explicit title in config.json wins; otherwise
   * fall back to the package name and then to the directory, so a board always
   * identifies the project it belongs to without being configured.
   */
  projectName(): string {
    const configured = this.config().title.trim();
    if (configured && configured !== DEFAULT_CONFIG.title) return configured;
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(this.root, 'package.json'), 'utf8'));
      if (typeof pkg?.name === 'string' && pkg.name.trim()) return pkg.name.trim();
    } catch {
      /* not a node project */
    }
    return path.basename(this.root);
  }

  config(): BoardConfig {
    const stored = readJson<Partial<BoardConfig>>(this.paths.config) ?? {};
    return {
      ...DEFAULT_CONFIG,
      ...stored,
      // merged rather than replaced, so a config written before this setting
      // existed still gets every field
      notifications: { ...DEFAULT_CONFIG.notifications, ...(stored.notifications ?? {}) },
    };
  }

  /** Apply a partial settings change and return the whole config. */
  updateSettings(
    changes: Partial<Pick<BoardConfig, 'title' | 'keepSessions' | 'chatReplies'>> & { notifications?: Partial<NotificationSettings> },
  ): BoardConfig {
    return withLock(this.paths.boardLock, () => {
      const current = this.config();
      const next: BoardConfig = {
        ...current,
        ...(typeof changes.title === 'string' && changes.title.trim() ? { title: changes.title.trim() } : {}),
        ...(typeof changes.keepSessions === 'boolean' ? { keepSessions: changes.keepSessions } : {}),
        ...(typeof changes.chatReplies === 'boolean' ? { chatReplies: changes.chatReplies } : {}),
        notifications: { ...current.notifications, ...(changes.notifications ?? {}) },
      };
      this.saveConfig(next);
      return next;
    });
  }

  saveConfig(config: BoardConfig): void {
    writeJsonAtomic(this.paths.config, config);
  }

  // ---------------------------------------------------------------- reads

  taskFile(id: string): string {
    return path.join(this.paths.tasks, `${id}.json`);
  }

  /** All tasks, board order: column order first, then the fractional key. */
  list(options: { includeArchived?: boolean } = {}): Task[] {
    let names: string[];
    try {
      names = fs.readdirSync(this.paths.tasks);
    } catch {
      return [];
    }
    const tasks: Task[] = [];
    for (const name of names) {
      if (!name.endsWith('.json') || name.startsWith('.')) continue;
      const raw = readJson<unknown>(path.join(this.paths.tasks, name));
      if (!raw) continue;
      const task = normalizeTask(raw, name.slice(0, -5));
      if (task.archived && !options.includeArchived) continue;
      tasks.push(task);
    }
    return tasks.sort((a, b) => {
      const ca = COLUMNS.indexOf(a.column);
      const cb = COLUMNS.indexOf(b.column);
      if (ca !== cb) return ca - cb;
      if (a.order !== b.order) return a.order < b.order ? -1 : 1;
      return a.number - b.number;
    });
  }

  get(id: string): Task | null {
    const raw = readJson<unknown>(this.taskFile(id));
    return raw ? normalizeTask(raw, id) : null;
  }

  column(column: Column): Task[] {
    return this.list().filter((t) => t.column === column);
  }

  /** The board's folders, in display order. None at all is the normal case. */
  folders(): Folder[] {
    return normalizeFolders(readJson<unknown>(this.paths.folders));
  }

  /** The settings of the board's main session, in the shape of a folder with its own session. */
  main(): Folder {
    return normalizeMain(readJson<unknown>(this.paths.folders));
  }

  /** A session the board runs, by id: the main one or a folder's. */
  sessionFolder(id: string): Folder | null {
    return id === MAIN_SESSION ? this.main() : (this.folders().find((f) => f.id === id) ?? null);
  }

  /**
   * The first time this machine runs the main session on this board, the cards
   * already waiting for it are put on hold, so an update or a cloned board
   * does not set off a pile of old cards. Remembered in .runtime/, which is
   * not shared. A board made just now has nothing waiting: `init` calls this too.
   */
  admitMain(): void {
    if (fs.existsSync(this.paths.mainAdmitted)) return;
    withLock(this.paths.boardLock, () => {
      if (fs.existsSync(this.paths.mainAdmitted)) return;
      const folders = this.folders();
      const who = { worker: MAIN_SESSION, folder: MAIN_SESSION, match: () => true };
      for (const task of this.list()) {
        if (!QUEUE_COLUMNS.includes(task.column) || !mayClaim(task, folders, who)) continue;
        task.hold = 'update';
        // not an edit: the card keeps its date
        writeJsonAtomic(this.taskFile(task.id), task);
      }
      fs.mkdirSync(this.paths.runtime, { recursive: true });
      fs.writeFileSync(this.paths.mainAdmitted, `${now()}\n`);
    });
  }

  /** A queued card the main session was stopped on: it would start it again at once. */
  holdStopped(id: string): void {
    this.update(id, (t) => (QUEUE_COLUMNS.includes(t.column) ? void (t.hold = 'stopped') : false));
  }

  /** The run on this card ended before the card did: note the session, so the work can go on in it. */
  noteContinues(id: string, session: string): void {
    this.update(id, (t) => (QUEUE_COLUMNS.includes(t.column) || isHeld(t) ? void (t.continues = session) : false));
  }

  /** Let the main session take cards that are on hold: these, or every one. Returns how many. */
  release(ids?: string[]): number {
    return withLock(this.paths.boardLock, () => {
      const held = this.list().filter((t) => t.hold && (!ids || ids.includes(t.id)));
      for (const task of held) {
        task.hold = null;
        this.save(task);
      }
      return held.length;
    });
  }

  /** A folder by id or by name (case-insensitive). */
  findFolder(ref: string): Folder | null {
    const folders = this.folders();
    const name = ref.trim().toLowerCase();
    return folders.find((f) => f.id === ref) ?? folders.find((f) => f.name.toLowerCase() === name) ?? null;
  }

  /** A card by id or by number ("12" or "#12"), archived ones included. */
  find(ref: string): Task | null {
    const direct = this.get(ref);
    if (direct) return direct;
    const number = ref.replace(/^#/, '');
    return this.list({ includeArchived: true }).find((t) => String(t.number) === number) ?? null;
  }

  /**
   * The cards Claude should read alongside this one: its own links, then the
   * investigation it was derived from. Cards that no longer exist are skipped.
   */
  relatedOf(task: Task): Task[] {
    const ids = [...task.related];
    if (task.derivedFrom && !ids.includes(task.derivedFrom)) ids.push(task.derivedFrom);
    return ids.map((id) => this.get(id)).filter((t): t is Task => t !== null);
  }

  /** Cards that link this one. Shown to the user, never pushed to Claude. */
  referencedBy(id: string): Task[] {
    return this.list({ includeArchived: true }).filter((t) => t.related.includes(id));
  }

  // --------------------------------------------------------------- writes

  private save(task: Task): Task {
    task.updatedAt = now();
    if (!QUEUE_COLUMNS.includes(task.column)) task.hold = null;
    else if (this.remote) task.hold = 'remote';
    writeJsonAtomic(this.taskFile(task.id), task);
    return task;
  }

  /** Run a mutation with the board lock held. Return false from `fn` to abort. */
  update(id: string, fn: (task: Task) => void | false): Task {
    return withLock(this.paths.boardLock, () => {
      const task = this.get(id);
      if (!task) throw new Error(`No task with id "${id}"`);
      if (fn(task) === false) return task;
      return this.save(task);
    });
  }

  create(input: {
    title: string;
    description?: string;
    column?: Column;
    position?: 'top' | 'bottom';
    labels?: string[];
    type?: TaskType | null;
    plan?: string | null;
    derivedFrom?: string | null;
    related?: string[];
    folder?: string | null;
    agent?: string | null;
    worker?: string | null;
    /** The first line of its activity. */
    note?: string;
  }): Task {
    return withLock(this.paths.boardLock, () => {
      const folder = input.folder ? this.requireFolder(input.folder).id : null;
      const column = input.column ?? 'backlog';
      const existing = this.list({ includeArchived: true });
      const keys = existing.filter((t) => t.column === column).map((t) => t.order);
      const number = existing.reduce((max, t) => Math.max(max, t.number), 0) + 1;
      const timestamp = now();
      const id = makeId();
      const known = new Set(existing.map((t) => t.id));
      const task: Task = {
        id,
        number,
        title: input.title.trim() || 'Untitled',
        description: input.description ?? '',
        column,
        order: input.position === 'bottom' ? orderLast(keys) : orderFirst(keys),
        type: input.type ?? null,
        derivedFrom: input.derivedFrom ?? null,
        related: normalizeRelated(input.related, id).filter((r) => known.has(r)),
        folder,
        agent: input.agent ? requireAgentName(input.agent) : null,
        worker: input.worker ? requireWorkerName(input.worker) : null,
        claimedBy: null,
        model: null,
        session: null,
        sessionHistory: [],
        mode: null,
        returnColumn: null,
        plan: input.plan ?? null,
        result: null,
        resultHistory: [],
        labels: normalizeLabels(input.labels),
        attachments: [],
        activity: input.note ? [{ at: timestamp, kind: 'info', text: input.note }] : [],
        messages: [],
        chatSession: null,
        waiting: null,
        createdAt: timestamp,
        updatedAt: timestamp,
        startedAt: null,
        finishedAt: null,
        cancelRequested: false,
        archived: false,
        hold: null,
        continues: null,
      };
      return this.save(task);
    });
  }

  /**
   * Apply an edit from the UI. `before`/`after` are the order keys of the
   * neighbours the card was dropped between; omit both to drop it on top.
   */
  patch(
    id: string,
    changes: {
      title?: string;
      description?: string;
      plan?: string | null;
      result?: string | null;
      labels?: string[];
      type?: TaskType | null;
      related?: string[];
      folder?: string | null;
      agent?: string | null;
      worker?: string | null;
      column?: Column;
      before?: string | null;
      after?: string | null;
    },
  ): Task {
    return this.update(id, (task) => {
      // Claude decided how to work this card when it claimed it; changing who
      // works it or what kind of card it is mid-run would not reach it anyway.
      if (task.column === 'in-progress') {
        const locked = (['type', 'agent', 'worker'] as const).filter(
          (key) => changes[key] !== undefined && changes[key] !== task[key],
        );
        if (locked.length) {
          throw refuse(
            409,
            `Claude is working on this card, so its ${locked.join(', ')} cannot change now. ` +
              'Leave a chat message or add a file instead; Claude reads them at its next check-in.',
          );
        }
      }
      if (typeof changes.title === 'string') task.title = changes.title;
      if (typeof changes.description === 'string') task.description = changes.description;
      if (changes.plan !== undefined) task.plan = changes.plan;
      if (changes.result !== undefined) task.result = changes.result;
      if (Array.isArray(changes.labels)) task.labels = normalizeLabels(changes.labels);
      if (changes.type !== undefined) task.type = changes.type;
      if (Array.isArray(changes.related)) this.relink(task, changes.related);
      if (changes.folder !== undefined) this.refile(task, changes.folder);
      if (changes.agent !== undefined) this.assign(task, changes.agent);
      if (changes.worker !== undefined) this.route(task, changes.worker);

      const reordering = changes.before !== undefined || changes.after !== undefined;
      const target = changes.column ?? (reordering ? task.column : null);
      if (!target) return;

      this.relocate(task, target, reordering ? { before: changes.before, after: changes.after } : null);
    });
  }

  /** Put a card in a lane, inside an update that already holds the lock. */
  private relocate(
    task: Task,
    target: Column,
    between: { before?: string | null; after?: string | null } | null = null,
    note = `Moved to ${COLUMN_LABELS[target]}.`,
  ): void {
    // The single choke point for every move -- the drag, the detail buttons and
    // `ticketrail move` all land here -- so one guard covers all three.
    if (target === 'implement' && isReadOnlyType(task.type)) {
      throw refuse(
        409,
        `${task.type === 'investigation' ? 'An' : 'A'} ${TYPE_LABELS[task.type!]} card never writes code, ` +
          'so it cannot go to Implement. ' +
          (task.type === 'investigation'
            ? 'Use "Create implementation task" under its plan instead.'
            : 'Move it to Plan and Claude will answer it there.'),
      );
    }

    const leaving = task.column;
    const siblings = this.column(target).filter((t) => t.id !== task.id).map((t) => t.order);
    task.column = target;
    task.order = between ? orderBetween(between.before, between.after) : orderFirst(siblings);

    if (leaving === target) return;
    task.hold = null;
    task.continues = null;
    if (leaving === 'in-progress') task.cancelRequested = true;
    // dragged off the run altogether: whatever the session does next is not this card's
    if (target !== 'in-progress' && target !== 'user-input') this.endSession(task);
    if (target !== 'user-input') task.returnColumn = null;
    if (target === 'plan' || target === 'implement') {
      task.cancelRequested = false;
      task.finishedAt = null;
    }
    task.activity.push({ at: now(), kind: 'status', text: note });
  }

  private requireFolder(id: string): Folder {
    const folder = this.folders().find((f) => f.id === id);
    if (!folder) throw refuse(400, `No folder with id "${id}"`);
    return folder;
  }

  /** Put a card in a folder, or take it out with null. */
  private assign(task: Task, agent: string | null): void {
    const next = agent ? requireAgentName(agent) : null;
    if (next === task.agent) return;
    task.agent = next;
    task.activity.push({
      at: now(),
      kind: 'info',
      text: next ? `Assigned to agent ${next}.` : 'No longer assigned to an agent.',
    });
  }

  private route(task: Task, worker: string | null): void {
    const next = worker ? requireWorkerName(worker) : null;
    if (next === task.worker) return;
    task.worker = next;
    task.activity.push({
      at: now(),
      kind: 'info',
      text: next ? `Sent to worker ${next}.` : 'Any worker may take it.',
    });
  }

  private refile(task: Task, folderId: string | null, from = ''): void {
    const next = folderId ? this.requireFolder(folderId) : null;
    if ((next?.id ?? null) === task.folder) return;
    task.folder = next?.id ?? null;
    task.activity.push({
      at: now(),
      kind: 'info',
      text: next ? `Moved to folder ${next.name}${from}.` : `Removed from its folder${from}.`,
    });
  }

  // -------------------------------------------------------------- folders

  /** `main` only when it changed; otherwise what the file says about it stays as it is. */
  private saveFolders(folders: Folder[], main?: Folder): void {
    const stored = main ?? readJson<{ main?: unknown }>(this.paths.folders)?.main;
    writeJsonAtomic(this.paths.folders, { version: 1, ...(stored ? { main: stored } : {}), folders });
  }

  createFolder(input: { name: string; color?: FolderColor; ownSession?: boolean }): Folder {
    return withLock(this.paths.boardLock, () => {
      const name = cleanFolderName(input.name);
      if (!name) throw refuse(400, 'A folder needs a name.');
      if (input.ownSession !== undefined && readOwnSession(input.ownSession) === undefined) {
        throw refuse(400, '"ownSession" must be true or false.');
      }
      const folders = this.folders();
      if (folders.some((f) => f.name.toLowerCase() === name.toLowerCase())) {
        throw refuse(409, `There is already a folder called "${name}".`);
      }
      const folder: Folder = {
        id: makeId('d'),
        name,
        // a new folder gets the next colour round, so neighbours rarely match
        color: input.color && isFolderColor(input.color) ? input.color : FOLDER_COLORS[(folders.length + 1) % FOLDER_COLORS.length],
        order: orderLast(folders.map((f) => f.order)),
        createdAt: now(),
        ownSession: readOwnSession(input.ownSession) ?? false,
        sessionId: null,
        freshSession: false,
        model: null,
        permissionMode: 'default',
        rules: defaultRules(),
        sessionRules: [],
      };
      this.saveFolders([...folders, folder]);
      return folder;
    });
  }

  /** Rename, recolour, or reorder (between the `before`/`after` keys) a folder. Also changes the main session, by its id. */
  updateFolder(
    id: string,
    changes: {
      name?: string;
      color?: FolderColor;
      before?: string | null;
      after?: string | null;
      ownSession?: boolean;
      permissionMode?: FolderPermissionMode;
      /** The model its session runs on; null for the one set in Claude Code. */
      model?: string | null;
      /** Reset the session after each card. */
      freshSession?: boolean;
      /** Forget the folder session's conversation: its next run starts a fresh one. */
      resetSession?: boolean;
      /** Set by the folder runner when it starts the folder's first session. */
      sessionId?: string | null;
      /** Put a rule on one of the folder's lists; it leaves the other two. */
      addRule?: { list: RuleList; rule: string };
      /** Take a rule off a list, or take back one allowed for the session. */
      removeRule?: { list: RuleList | 'session'; rule: string };
    },
  ): Folder {
    return withLock(this.paths.boardLock, () => {
      const folders = this.folders();
      const main = id === MAIN_SESSION ? this.main() : undefined;
      const folder = main ?? folders.find((f) => f.id === id);
      if (!folder) throw refuse(404, `No folder with id "${id}"`);
      if (main && [changes.name, changes.color, changes.before, changes.after].some((c) => c !== undefined)) {
        throw refuse(400, 'The main session is not a folder: it has no name, colour or place to change.');
      }
      const session = folder.sessionId;
      if (changes.name !== undefined) {
        const name = cleanFolderName(changes.name);
        if (!name) throw refuse(400, 'A folder needs a name.');
        if (folders.some((f) => f.id !== id && f.name.toLowerCase() === name.toLowerCase())) {
          throw refuse(409, `There is already a folder called "${name}".`);
        }
        folder.name = name;
      }
      if (changes.color !== undefined) {
        if (!isFolderColor(changes.color)) throw refuse(400, `Unknown colour "${changes.color}".`);
        folder.color = changes.color;
      }
      if (changes.before !== undefined || changes.after !== undefined) {
        folder.order = orderBetween(changes.before, changes.after);
      }
      if (changes.ownSession !== undefined) {
        const own = readOwnSession(changes.ownSession);
        if (own === undefined) throw refuse(400, '"ownSession" must be true or false.');
        folder.ownSession = own;
      }
      if (changes.freshSession !== undefined) {
        if (typeof changes.freshSession !== 'boolean') throw refuse(400, '"freshSession" must be true or false.');
        folder.freshSession = changes.freshSession;
      }
      if (changes.permissionMode !== undefined) {
        if (!isFolderPermissionMode(changes.permissionMode)) {
          throw refuse(400, `Unknown permission mode "${changes.permissionMode}".`);
        }
        folder.permissionMode = changes.permissionMode;
      }
      if (changes.model !== undefined) {
        const model = readFolderModel(changes.model);
        if (model === undefined) {
          throw refuse(400, `"${changes.model}" is not a model name. Use one such as sonnet or claude-sonnet-5-6.`);
        }
        folder.model = model;
      }
      if (changes.addRule !== undefined) {
        const { list, rule } = changes.addRule ?? {};
        if (!RULE_LISTS.includes(list)) throw refuse(400, `Unknown list "${list}". One of: ${RULE_LISTS.join(', ')}`);
        if (!isRule(rule)) throw refuse(400, `"${rule}" is not a permission rule.`);
        if (folder.rules[list].length >= MAX_RULES) throw refuse(400, `A list holds at most ${MAX_RULES} rules.`);
        for (const other of RULE_LISTS) {
          if (other !== list) folder.rules[other] = folder.rules[other].filter((r) => r !== rule);
        }
        if (!folder.rules[list].includes(rule)) folder.rules[list].push(rule);
      }
      if (changes.removeRule !== undefined) {
        const { list, rule } = changes.removeRule ?? {};
        if (list === 'session') folder.sessionRules = folder.sessionRules.filter((r) => r !== rule);
        else if (RULE_LISTS.includes(list)) folder.rules[list] = folder.rules[list].filter((r) => r !== rule);
        else throw refuse(400, `Unknown list "${list}".`);
      }
      if (changes.resetSession === true) folder.sessionId = null;
      if (changes.sessionId !== undefined) folder.sessionId = changes.sessionId;
      // what was allowed for a session ends with it
      if (folder.sessionId !== session) {
        folder.sessionRules = [];
        this.forgetMemory(id);
      }
      this.saveFolders(folders, main);
      return folder;
    });
  }

  /**
   * Keep what the user allowed on a card. `folder` adds to that folder's allow
   * list; `session` is remembered on the folder whose session it is, if it is
   * one (an ordinary worker's own Claude Code keeps it until it ends). Only
   * ever adds to what is allowed: the ask and deny lists stay, and still win.
   */
  keepGrant(scope: GrantScope, rules: string[], where: { folder: string | null; session: string }): Folder | null {
    if (!rules.every(isRule)) throw refuse(400, 'Not a permission rule.');
    return withLock(this.paths.boardLock, () => {
      const folders = this.folders();
      const main = this.main();
      const folder = [main, ...folders].find((f) => (scope === 'folder' ? f.id === where.folder : f.sessionId === where.session));
      if (!folder) {
        if (scope === 'folder') throw refuse(404, 'The folder is gone.');
        return null;
      }
      const list = scope === 'folder' ? folder.rules.allow : folder.sessionRules;
      const added = rules.filter((r) => !list.includes(r));
      if (list.length + added.length > MAX_RULES) throw refuse(400, `A list holds at most ${MAX_RULES} rules.`);
      list.push(...added);
      this.saveFolders(folders, folder === main ? main : undefined);
      return folder;
    });
  }

  /**
   * Remove a folder and its context files. Its cards are kept and become unfiled, in the same lock
   * (withLock is not reentrant, so the cards are saved directly).
   */
  deleteFolder(id: string): Folder[] {
    return withLock(this.paths.boardLock, () => {
      const folders = this.folders();
      const folder = folders.find((f) => f.id === id);
      if (!folder) throw refuse(404, `No folder with id "${id}"`);
      for (const task of this.list({ includeArchived: true })) {
        if (task.folder !== id) continue;
        task.folder = null;
        task.activity.push({ at: now(), kind: 'info', text: `Folder ${folder.name} was deleted.` });
        this.save(task);
      }
      const rest = folders.filter((f) => f.id !== id);
      this.saveFolders(rest);
      removeFolderContext(this, id);
      this.forgetMemory(id);
      return rest;
    });
  }

  /** The summary of what a folder's session knew goes with the session. */
  private forgetMemory(id: string): void {
    if (/^[\w-]+$/.test(id)) fs.rmSync(path.join(this.paths.folderMemory, `${id}.json`), { force: true });
  }

  /** Replace a card's related links, noting what was linked and unlinked. */
  private relink(task: Task, ids: string[]): void {
    const next = normalizeRelated(ids, task.id).filter((r) => this.get(r) !== null);
    const label = (r: string) => `#${this.get(r)?.number ?? '?'}`;
    const added = next.filter((r) => !task.related.includes(r));
    const removed = task.related.filter((r) => !next.includes(r));
    task.related = next;
    if (added.length) task.activity.push({ at: now(), kind: 'info', text: `Linked ${added.map(label).join(', ')}.` });
    if (removed.length) task.activity.push({ at: now(), kind: 'info', text: `Unlinked ${removed.map(label).join(', ')}.` });
  }

  move(id: string, column: Column, before?: string | null, after?: string | null): Task {
    return this.patch(id, { column, before, after });
  }

  /**
   * Delete a card for good: its file, its attachments, its saved sessions,
   * and every link other cards made to it (related, or derived from it), each
   * noted in that card's activity. Refused while Claude is working the card:
   * the worker would only write it back. Card files from before deleting
   * existed may still say `archived`; those stay hidden, and can be deleted too.
   */
  deleteTask(id: string): { deleted: { id: string; number: number; title: string }; unlinked: number[] } {
    const result = withLock(this.paths.boardLock, () => {
      const task = this.get(id);
      if (!task) throw refuse(404, `No task with id "${id}"`);
      if (task.column === 'in-progress') {
        throw refuse(409, `Claude is working on #${task.number}. Move it out of In Progress first, then delete it.`);
      }
      const unlinked: number[] = [];
      for (const other of this.list({ includeArchived: true })) {
        if (other.id === id) continue;
        const linked = other.related.includes(id);
        const derived = other.derivedFrom === id;
        if (!linked && !derived) continue;
        other.related = other.related.filter((r) => r !== id);
        if (derived) other.derivedFrom = null;
        other.activity.push({ at: now(), kind: 'info', text: `Unlinked #${task.number} (the card was deleted).` });
        this.save(other);
        unlinked.push(other.number);
      }
      // the card's file last: if anything above failed, it is still there to try again
      for (const attachment of task.attachments) fs.rmSync(this.filePath(attachment), { force: true });
      fs.rmSync(path.join(this.paths.sessions, task.id), { recursive: true, force: true });
      fs.rmSync(this.taskFile(task.id), { force: true });
      return { deleted: { id: task.id, number: task.number, title: task.title }, unlinked };
    });
    return result;
  }

  /** Note something on a card. `step`: Claude says itself what it is doing. */
  activity(id: string, text: string, kind: ActivityKind = 'info', step = false): Task {
    return this.update(id, (task) => {
      task.activity.push({ at: now(), kind, text, ...(step ? { step: true as const } : {}) });
    });
  }

  /**
   * Add a chat message. A user message answers an open question: the one named
   * by `answers`, else the one the card is waiting on. Once nothing it was
   * asked together with is left open, the card goes back to where it was.
   */
  message(
    id: string,
    text: string,
    role: 'claude' | 'user',
    options: boolean | { needsAnswer?: boolean; answers?: string; choices?: string[] } = {},
  ): { task: Task; message: Message } {
    const opts = typeof options === 'boolean' ? { needsAnswer: options } : options;
    let created!: Message;
    const task = this.update(id, (t) => {
      const question =
        role === 'user'
          ? opts.answers
            ? t.messages.find((m) => m.id === opts.answers && m.role === 'claude' && m.needsAnswer && !m.answeredBy && !m.withdrawn) ??
              null
            : pendingQuestion(t)
          : null;
      if (role === 'user' && opts.answers && !question) {
        throw refuse(409, 'That question is not open any more');
      }
      const labels = new Set((question?.options ?? []).map((o) => o.label));
      const choices = (opts.choices ?? []).filter((c) => labels.has(c));
      created = {
        id: makeId('m'),
        at: now(),
        role,
        text,
        ...(opts.needsAnswer ? { needsAnswer: true } : {}),
        ...(choices.length ? { choices: question?.multiSelect ? choices : choices.slice(0, 1) } : {}),
      };
      t.messages.push(created);
      if (!question) return;
      question.answeredBy = created.id;
      const rest = question.group ? openInGroup(t, question.group) : [];
      // a card held by the terminal stays put: the answer cannot reach Claude there
      if (t.column === 'user-input' && !rest.length && !t.waiting) {
        t.column = t.returnColumn ?? 'in-progress';
        t.returnColumn = null;
        t.activity.push({ at: now(), kind: 'status', text: 'Answer received, back to Claude.' });
      }
    });
    return { task, message: created };
  }

  /**
   * A direct answer from the board's chat Claude. It never blocks the card.
   * `start` is the user's typed go-ahead as Claude understood it: it counts
   * only if Claude had offered exactly that before; otherwise it becomes an
   * offer, so one misread message can never start work.
   */
  chatReply(
    id: string,
    reply: { text: string; offer?: boolean; start?: Mode | null; session?: ChatSession | null; actions?: ChatAction[] },
  ): Task {
    return this.update(id, (t) => {
      const offered = openOffer(t);
      const wants = Boolean(reply.offer || reply.start);
      const start = reply.start && offered && !this.offerProblem(t, reply.start) ? reply.start : null;
      t.messages.push({
        id: makeId('m'),
        at: now(),
        role: 'claude',
        text: reply.text,
        chat: true,
        // a question card is answered right here, so there is nothing to start
        ...(wants && !start && t.type !== 'question' && t.column !== 'in-progress' ? { offer: true as const } : {}),
        ...(reply.actions?.length ? { actions: reply.actions } : {}),
      });
      if (reply.session !== undefined) t.chatSession = reply.session;
      if (start) this.takeOffer(t, offered!, start);
    });
  }

  /** The user clicked one of the buttons under a chat offer. */
  startFromChat(id: string, mode: Mode): Task {
    return this.update(id, (t) => {
      const problem = this.offerProblem(t, mode);
      if (problem) throw refuse(409, problem);
      const offered = openOffer(t);
      if (!offered) throw refuse(409, 'That offer is not open any more');
      this.takeOffer(t, offered, mode);
    });
  }

  private offerProblem(t: Task, mode: Mode): string | null {
    if (t.column === 'in-progress') return 'Claude is already working on this card';
    if (t.waiting || pendingQuestion(t)) return 'Claude is waiting for an answer on this card first';
    if (mode === 'implement' && isReadOnlyType(t.type)) return `${TYPE_LABELS[t.type!]} cards never write code`;
    return null;
  }

  private takeOffer(t: Task, offered: Message, mode: Mode): void {
    offered.offerTaken = mode;
    if (t.column !== mode) this.relocate(t, mode, null, `Moved to ${COLUMN_LABELS[mode]} from the chat.`);
  }

  /**
   * Change a card because the user told a chat to. Returns how the changed
   * parts were, for `undoFromChat`. A card a worker has, or one waiting for an
   * answer, can only go to Backlog: that stops the work, like dragging it away.
   * There is no `before` then, since nobody would be on the card if it went
   * back; `stopped` says that a worker had it and has been told.
   */
  changeFromChat(id: string, changes: CardChange): { before: ChatAction['before'] | null; stopped: boolean } {
    let halted = false;
    let stopped = false;
    const before: NonNullable<ChatAction['before']> = {};
    this.update(id, (t) => {
      if (changes.column !== undefined) {
        halted = t.column === 'in-progress' || needsUser(t);
        stopped = isHeld(t);
        if (halted && changes.column !== 'backlog') {
          throw refuse(409, `${this.offerProblem(t, 'plan')}. It can only go to Backlog, which stops the work.`);
        }
        Object.assign(before, { column: t.column, order: t.order, finishedAt: t.finishedAt });
        this.relocate(t, changes.column, null, `Moved to ${COLUMN_LABELS[changes.column]} from the chat.`);
        if (stopped) t.cancelRequested = true;
        if (halted) {
          // nobody is there to hear an answer any more
          t.waiting = null;
          for (const m of t.messages) if (m.needsAnswer && !m.answeredBy && !m.withdrawn) m.withdrawn = 'The card was moved to Backlog.';
        }
      }
      if (changes.folder !== undefined) {
        before.folder = t.folder;
        this.refile(t, changes.folder, ' from the chat');
      }
      for (const key of ['title', 'description'] as const) {
        const value = changes[key];
        if (value === undefined) continue;
        before[key] = t[key];
        t[key] = value;
        t.activity.push({ at: now(), kind: 'info', text: `Changed the ${key} from the chat.` });
      }
    });
    return { before: halted ? null : before, stopped };
  }

  /** Put back what `changeFromChat` changed, unless the card has moved on since. */
  undoFromChat(id: string, action: ChatAction): Task {
    return this.update(id, (t) => {
      const problem = undoProblem(action, [t], []);
      if (problem) throw refuse(409, `This can't be undone any more: ${problem}.`);
      const { column, order, finishedAt, folder, title, description } = action.before ?? {};
      if (isColumn(column)) {
        this.relocate(t, column, null, `Moved back to ${COLUMN_LABELS[column]} (undone in the chat).`);
        if (order) t.order = order;
        t.finishedAt = finishedAt ?? null;
      }
      // a folder deleted meanwhile cannot be put back
      if (folder !== undefined) this.refile(t, this.folders().some((f) => f.id === folder) ? folder : null, ' (undone in the chat)');
      if (title !== undefined) t.title = title;
      if (description !== undefined) t.description = description;
      if (title !== undefined || description !== undefined) t.activity.push({ at: now(), kind: 'info', text: 'Text changed back (undone in the chat).' });
    });
  }

  /** Forget the chat's Claude session, so its next answer starts from the card and the thread. */
  resetChat(id: string): void {
    if (this.get(id)?.chatSession) this.update(id, (t) => void (t.chatSession = null));
  }

  /** Park a task on "User Input" with a blocking question. */
  ask(id: string, question: string, extra: QuestionInput = {}): { task: Task; message: Message } {
    const { task, messages } = this.askAll(id, [{ ...extra, text: question }]);
    return { task, message: messages[0] };
  }

  /**
   * Park a task on "User Input" with one or more questions, asked together.
   * With several, they share a group and the card waits until all are answered.
   */
  askAll(
    id: string,
    questions: (QuestionInput & { text: string })[],
    from?: { source: 'terminal'; tool?: string; pid?: number },
  ): { task: Task; messages: Message[] } {
    if (!questions.length) throw new Error('Nothing to ask');
    const created: Message[] = [];
    const group = questions.length > 1 ? makeId('g') : undefined;
    const task = this.update(id, (t) => {
      for (const q of questions) {
        const options = normalizeOptions(q.options);
        const header = q.header?.trim().slice(0, 40);
        const message: Message = {
          id: makeId('m'),
          at: now(),
          role: 'claude',
          text: q.text,
          needsAnswer: true,
          ...(options.length ? { options } : {}),
          ...(options.length && q.multiSelect ? { multiSelect: true } : {}),
          ...(header ? { header } : {}),
          ...(group ? { group } : {}),
          ...(from ? { source: from.source } : {}),
          ...(from?.tool ? { tool: from.tool } : {}),
          ...(from?.pid ? { pid: from.pid } : {}),
        };
        t.messages.push(message);
        created.push(message);
      }
      // Claude is asking, so it is not stuck in the terminal any more
      t.waiting = null;
      if (t.column !== 'user-input') {
        t.returnColumn = t.column === 'in-progress' ? 'in-progress' : t.column;
        t.column = 'user-input';
      }
      t.activity.push(this.status(questions.length > 1 ? `Waiting for your input (${questions.length} questions).` : 'Waiting for your input.'));
    });
    return { task, messages: created };
  }

  /**
   * The card a Claude Code session is working right now, if any. A session
   * that moved on from a card left waiting on a question still has that card
   * open, so the one it is actually on wins: In Progress (or held for the
   * terminal) first, then the most recently claimed.
   */
  cardOfSession(sessionId: string): Task | null {
    if (!sessionId) return null;
    const open = this.list().filter(
      (t) =>
        t.session?.id === sessionId &&
        t.session.to === null &&
        (t.column === 'in-progress' || t.column === 'user-input'),
    );
    const active = (t: Task) => (t.column === 'in-progress' || t.waiting ? 1 : 0);
    open.sort((a, b) => active(b) - active(a) || (b.startedAt ?? '').localeCompare(a.startedAt ?? ''));
    return open[0] ?? null;
  }

  /**
   * Claude stopped in its terminal on something the board cannot answer. The
   * card moves to User Input so the user notices, and comes back on its own
   * once the session moves again (`resume`).
   */
  markWaiting(id: string, wait: Omit<TerminalWait, 'at'>): Task {
    return this.update(id, (t) => {
      if (t.column !== 'in-progress' && !(t.column === 'user-input' && t.waiting)) return false;
      const fresh = !t.waiting;
      t.waiting = { ...wait, at: now() };
      if (t.column !== 'user-input') {
        t.returnColumn = 'in-progress';
        t.column = 'user-input';
      }
      if (fresh) {
        t.activity.push(
          this.status(wait.kind === 'permission' ? 'Waiting in the terminal for a permission.' : 'Waiting in the terminal.'),
        );
      }
    });
  }

  /**
   * The session moved again: a card it held for the terminal goes back to In
   * Progress. With `settled`, terminal questions the terminal answered first
   * are taken off the card too: the ones for that tool call (`tool`), or all
   * of them (`'all'`, e.g. the user typed a new prompt in the terminal), or
   * those whose hook is gone (`'orphaned'`): nothing can deliver their answer.
   */
  resume(sessionId: string, settled?: { tool: string } | 'all' | 'orphaned'): Task | null {
    const card = this.cardOfSession(sessionId);
    if (!card) return null;
    const matches = (m: Message) =>
      m.source === 'terminal' &&
      m.role === 'claude' &&
      m.needsAnswer &&
      !m.answeredBy &&
      !m.withdrawn &&
      (settled === 'all' ||
        (settled === 'orphaned' && !alive(m.pid)) ||
        (typeof settled === 'object' && m.tool === settled.tool));
    if (!card.waiting && !card.messages.some(matches)) return null;
    return this.update(card.id, (t) => {
      const stale = settled ? t.messages.filter(matches) : [];
      if (!t.waiting && !stale.length) return false;
      t.waiting = null;
      for (const m of stale) m.withdrawn = 'Answered in the terminal.';
      if (stale.length) t.activity.push(this.status('Answered in the terminal.'));
      if (t.column === 'user-input' && !pendingQuestion(t)) {
        t.column = t.returnColumn ?? 'in-progress';
        t.returnColumn = null;
        t.activity.push(this.status('Back to work.'));
      }
    });
  }

  /** Take questions off a card that no longer need an answer here (the terminal settled them). */
  withdraw(id: string, ids: string[], reason = 'Answered in the terminal.'): Task | null {
    if (!this.get(id)) return null;
    return this.update(id, (t) => {
      const stale = t.messages.filter((m) => ids.includes(m.id) && m.needsAnswer && !m.answeredBy && !m.withdrawn);
      if (!stale.length) return false;
      for (const m of stale) m.withdrawn = reason;
      t.activity.push(this.status(reason));
      if (t.column === 'user-input' && !pendingQuestion(t) && !t.waiting) {
        t.column = t.returnColumn ?? 'in-progress';
        t.returnColumn = null;
      }
    });
  }

  /**
   * Claim the top card of Implement, else Plan. A named worker passes its name,
   * which the card records, and may pass `match` to take only the cards meant
   * for it; the lock means two workers never get the same card.
   */
  claimNext(
    options: { worker?: string | null; folder?: string | null; match?: (task: Task) => boolean } = {},
  ): Task | null {
    const who = { worker: options.worker || null, folder: options.folder || null, match: options.match ?? (() => true) };
    const worker = who.worker;
    return withLock(this.paths.boardLock, () => {
      const folders = this.folders();
      // own-session folders keep their cards for their own session; see mayClaim
      const match = (t: Task) => mayClaim(t, folders, who);
      for (const column of QUEUE_COLUMNS) {
        // the same order the lane shows, so "top card first" is the top card you see
        const candidates = laneOrder(this.list().filter((t) => t.column === column && match(t)), folders);
        const task = candidates[0];
        if (!task) continue;
        // before mode changes: the past run is filed under the mode it ran in
        this.retireSession(task);
        task.mode = column === 'plan' ? 'plan' : 'implement';
        task.column = 'in-progress';
        task.order = orderFirst(this.column('in-progress').map((t) => t.order));
        task.startedAt = now();
        task.finishedAt = null;
        task.cancelRequested = false;
        task.claimedBy = worker;
        task.continues = null;
        // Only this run's part of the transcript: one session works many cards.
        const from = this.session ? sizeOf(this.session.transcript) : null;
        if (this.session && from !== null) {
          task.session = { ...this.session, from, to: null, run: makeId('r'), startedAt: task.startedAt, saved: false };
        }

        // A claim is where a run begins, so it is the one place that can see
        // the model change between planning and implementing the same card.
        const previous = task.model;
        if (this.model) task.model = this.model;
        if (previous && this.model && previous !== this.model) {
          task.activity.push(
            this.status(`Model changed since the last run: ${modelLabel(previous)} → ${modelLabel(this.model)}.`),
          );
        }

        const who = task.claimedBy ? ` (worker ${task.claimedBy})` : '';
        task.activity.push(
          this.status(task.mode === 'plan' ? `Claude started planning${who}.` : `Claude started implementing${who}.`),
        );
        return this.save(task);
      }
      return null;
    });
  }

  /** Finish a planning run: store the plan and park the card for review. */
  savePlan(id: string, plan: string): Task {
    return this.update(id, (task) => {
      task.plan = plan;
      task.mode = 'plan';
      task.column = 'planned';
      task.order = orderFirst(this.column('planned').filter((t) => t.id !== id).map((t) => t.order));
      task.finishedAt = now();
      this.endSession(task);
      task.continues = null;
      task.activity.push(this.status('Plan ready for review.'));
    });
  }

  finish(id: string, result: string): Task {
    return this.update(id, (task) => {
      // A card sent back to Implement finishes again; keep what the last run said.
      if (task.result?.trim()) {
        // finishedAt is cleared when the card is queued again, so date it by its "Done." entry.
        const done = task.activity.findLast((a) => a.kind === 'status' && a.text === 'Done.');
        task.resultHistory = [...task.resultHistory, { at: done?.at ?? task.updatedAt, text: task.result }].slice(
          -MAX_RESULT_HISTORY,
        );
      }
      task.result = result;
      task.column = 'done';
      task.order = orderFirst(this.column('done').filter((t) => t.id !== id).map((t) => t.order));
      task.finishedAt = now();
      this.endSession(task);
      task.continues = null;
      task.activity.push(this.status('Done.'));
    });
  }

  /**
   * Spawn a Feature card from a finished investigation. The plan is copied
   * across rather than referenced: the worker contract already treats a stored
   * plan as an approved spec, so the new card is actionable immediately.
   *
   * Two locked writes rather than one -- withLock is not reentrant -- which is
   * safe here because the worst interleaving loses only the source card's
   * activity note.
   */
  deriveImplementation(id: string): Task {
    const source = this.get(id);
    if (!source) throw new Error(`No task with id "${id}"`);
    if (source.type !== 'investigation') {
      throw refuse(409, 'Only an Investigation card can spawn an implementation task.');
    }
    if (!source.plan) {
      throw refuse(409, 'This investigation has no plan yet, so there is nothing to implement.');
    }

    const created = this.create({
      title: source.title,
      description: `Implements the findings of #${source.number}.`,
      plan: source.plan,
      labels: source.labels,
      type: 'feature',
      derivedFrom: source.id,
      column: 'implement',
    });

    this.activity(source.id, `Spawned #${created.number} to implement this.`, 'status');
    return this.update(created.id, (task) => {
      task.activity.push({ at: now(), kind: 'status', text: `Derived from #${source.number}.` });
    });
  }

  fail(id: string, reason: string): Task {
    const { task } = this.message(id, `I hit a problem and stopped:\n\n${reason}`, 'claude', true);
    return this.update(task.id, (t) => {
      t.returnColumn = t.mode === 'plan' ? 'plan' : 'implement';
      t.column = 'user-input';
      this.endSession(t);
      t.continues = null;
      t.activity.push(this.status(reason, 'error'));
    });
  }

  // ------------------------------------------------------------ attachments

  filePath(attachment: Attachment | string): string {
    return path.join(this.paths.files, typeof attachment === 'string' ? attachment : attachment.id);
  }

  /**
   * Record a file that has already been written into .ticketrail/files/.
   * The bytes land on disk first so a large upload never holds the board lock.
   */
  private record(taskId: string, attachment: Attachment): Task {
    return this.update(taskId, (task) => {
      task.attachments.push(attachment);
      task.activity.push({
        at: now(),
        kind: 'file',
        text: `${attachment.addedBy === 'claude' ? 'Claude attached' : 'Attached'} ${attachment.name}`,
      });
    });
  }

  /** Allocate the on-disk name for a new attachment, extension included. */
  newAttachmentId(name: string, mime: string): string {
    const ext = safeExtension(name, mime);
    return makeId('f') + (ext ? `.${ext}` : '');
  }

  /** Attach bytes already in memory (the CLI reading a file from disk). */
  attach(
    taskId: string,
    input: { name: string; mime: string; data: Buffer; addedBy?: 'user' | 'claude' },
  ): { task: Task; attachment: Attachment } {
    if (!this.get(taskId)) throw new Error(`No task with id "${taskId}"`);
    const id = this.newAttachmentId(input.name, input.mime);
    fs.mkdirSync(this.paths.files, { recursive: true });
    fs.writeFileSync(path.join(this.paths.files, id), input.data);
    return this.finishAttachment(taskId, {
      id,
      name: displayName(input.name, id),
      mime: input.mime,
      size: input.data.length,
      addedAt: now(),
      addedBy: input.addedBy ?? 'claude',
    });
  }

  /**
   * Register a file the server streamed straight to disk. If recording it
   * fails the orphaned bytes are removed, so files/ never accumulates junk.
   */
  finishAttachment(taskId: string, attachment: Attachment): { task: Task; attachment: Attachment } {
    try {
      return { task: this.record(taskId, attachment), attachment };
    } catch (err) {
      try {
        fs.rmSync(this.filePath(attachment), { force: true });
      } catch {
        /* best effort */
      }
      throw err;
    }
  }

  detach(taskId: string, attachmentId: string): Task {
    const task = this.update(taskId, (t) => {
      const found = t.attachments.find((a) => a.id === attachmentId);
      if (!found) return false;
      t.attachments = t.attachments.filter((a) => a.id !== attachmentId);
      t.activity.push({ at: now(), kind: 'file', text: `Removed ${found.name}` });
    });
    try {
      fs.rmSync(path.join(this.paths.files, attachmentId), { force: true });
    } catch {
      /* best effort */
    }
    return task;
  }

  setMode(id: string, mode: Mode): Task {
    return this.update(id, (task) => {
      task.mode = mode;
    });
  }
}

/** `ownSession` as sent: a boolean, absent, or (anything else) undefined so the caller can refuse it. */
function readOwnSession(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}
