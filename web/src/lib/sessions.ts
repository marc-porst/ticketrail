import {
  MAIN_SESSION,
  effectiveFolder,
  folderWorkerName,
  claimOrder,
  mayClaim,
  modelLabel,
  needsUser,
  type Folder,
  type FolderSessionState,
  type Hold,
  type Task,
} from './types.ts';

/** Which Claude session worked which cards, from what the board itself knows. */

/** `new`: switched on, but no card has started it yet. `off`: only the main session is shown while it is off. */
export type FolderState = 'running' | 'waiting' | 'error' | 'idle' | 'new' | 'off';

/** A folder that has its own session, or the main session. */
export interface FolderRow {
  folder: Folder;
  state: FolderState;
  /** The card the session is on, also while it waits for the user. */
  now: Task | null;
  /** Cards it takes next, first one first. */
  next: Task[];
  /** Cards of the present session, oldest first. */
  cards: Task[];
  /** Empty when it is the default and no card has shown yet which one that is. */
  model: string;
  /** No model is chosen for the folder: it runs on the one set in Claude Code. */
  isDefault: boolean;
  lastAt: string | null;
  error: string | null;
  waitsFor: FolderSessionState['waitsFor'] | null;
}

/** `main`: once the main session. `reset`: once a folder's own. `off`: a folder's own, which is switched off. `unknown`: only older runs, which do not say. */
export type OtherKind = 'main' | 'reset' | 'off' | 'terminal' | 'unknown';

/** Any other session that worked cards of this board. */
export interface OtherSession {
  /** null while a worker is on a card without having told its session. */
  id: string | null;
  key: string;
  kind: OtherKind;
  /** `--worker <name>` of a terminal worker. */
  worker: string | null;
  now: Task | null;
  waiting: boolean;
  /** By number. */
  cards: Task[];
  /** Where those cards are now; null stands for cards in no folder. */
  folders: (Folder | null)[];
  model: string | null;
  lastAt: string;
}

const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);
const latest = (t: Task) => t.finishedAt && t.startedAt && t.finishedAt > t.startedAt ? t.finishedAt : (t.startedAt ?? t.finishedAt ?? t.updatedAt);
const ofFolderSession = (worker: string | null | undefined) => Boolean(worker?.startsWith('folder-'));

/** The model that worked the latest card of the folder's present session (of any, if each card gets its own), as its transcript had it. */
export function lastUsed(folder: Folder, tasks: readonly Task[]): string | null {
  const mine = tasks.filter((t) => t.model && t.startedAt && (folder.freshSession ? t.claimedBy === folderWorkerName(folder) : folder.sessionId && t.session?.id === folder.sessionId));
  return mine.sort((a, b) => b.startedAt!.localeCompare(a.startedAt!))[0]?.model ?? null;
}

/** What to call the folder's model. An alias is given its version once a card has shown which one it means. */
function folderModel(folder: Folder, tasks: readonly Task[]): string {
  const last = lastUsed(folder, tasks);
  const chosen = folder.model ?? null; // an older server sends none
  if (!chosen) return last ? modelLabel(last) : '';
  if (last?.toLowerCase().includes(chosen.toLowerCase())) return modelLabel(last);
  return capital(modelLabel(chosen));
}

/** A worker is on this card, or waits for the user's answer to it. */
const underway = (t: Task) => t.column === 'in-progress' || (t.column === 'user-input' && needsUser(t));

/** One session's panel. `inFolder`: the cards it works; `next`: those of them it takes by itself. */
function rowOf(folder: Folder, inFolder: Task[], next: Task[], visible: Task[], folders: readonly Folder[], sessions: readonly FolderSessionState[]): FolderRow {
  const live = sessions.find((s) => s.folder === folder.id);
  const its = (t: Task) => (t.session && folder.sessionId ? t.session.id === folder.sessionId : t.claimedBy === folderWorkerName(folder));
  const onIt = inFolder.filter((t) => underway(t) && its(t));
  const now = onIt.find((t) => t.column === 'in-progress') ?? onIt[0] ?? null;
  const cards = visible
    .filter((t) => folder.sessionId && (t.session?.id === folder.sessionId || t.sessionHistory.some((r) => r.session === folder.sessionId)))
    .sort((a, b) => latest(a).localeCompare(latest(b)));
  const state: FolderState =
    now && needsUser(now) ? 'waiting'
    : now || live?.status === 'running' ? 'running'
    : !folder.ownSession ? 'off'
    : live?.status === 'error' ? 'error'
    : folder.sessionId || folder.freshSession ? 'idle'
    : 'new';
  return {
    folder,
    state,
    now,
    // the order it claims them in: Implement before Plan, each from the top
    next: claimOrder(next, folders),
    cards,
    model: folderModel(folder, visible),
    isDefault: !folder.model,
    lastAt: cards.length ? latest(cards[cards.length - 1]) : null,
    error: live?.status === 'error' ? live.lastError : null,
    waitsFor: live?.waitsFor ?? null,
  };
}

export function folderRows(tasks: readonly Task[], folders: readonly Folder[], sessions: readonly FolderSessionState[]): FolderRow[] {
  const visible = tasks.filter((t) => !t.archived);
  const rank: Record<FolderState, number> = { waiting: 0, running: 0, error: 1, idle: 2, new: 3, off: 4 };
  return folders
    .filter((f) => f.ownSession)
    .map((folder) => {
      const inFolder = visible.filter((t) => effectiveFolder(t, folders) === folder.id);
      return rowOf(folder, inFolder, inFolder, visible, folders, sessions);
    })
    .sort((a, b) => rank[a.state] - rank[b.state]);
}

const asMain = { worker: MAIN_SESSION, folder: MAIN_SESSION, match: () => true };
const isQueued = (t: Task) => t.column === 'plan' || t.column === 'implement';

/** The main session's panel: also there while it is switched off or has never run. */
export function mainRow(tasks: readonly Task[], folders: readonly Folder[], sessions: readonly FolderSessionState[], main: Folder): FolderRow {
  const visible = tasks.filter((t) => !t.archived);
  return rowOf(main, visible, visible.filter((t) => isQueued(t) && mayClaim(t, folders, asMain)), visible, folders, sessions);
}

/** Does this queued card wait only because it is on hold? Any other session or worker would take it as usual. */
export function onHold(task: Task, folders: readonly Folder[], main: Folder | null | undefined): boolean {
  return Boolean(main?.ownSession && task.hold && isQueued(task) && mayClaim({ ...task, hold: null }, folders, asMain));
}

/** Why a card on hold does not start by itself, for the user. */
export const HOLD_REASON: Record<Hold, string> = {
  update: 'It was already waiting here when the main session came to this board.',
  remote: 'It was queued from another device, and only this computer may start Claude.',
  stopped: 'You stopped the main session on it.',
};

/** Every session that is not the present main one or a folder's shown above; running ones first, then the latest. */
export function otherSessions(tasks: readonly Task[], folders: readonly Folder[], main?: Folder | null): OtherSession[] {
  const own = new Set(folders.filter((f) => f.ownSession && f.sessionId).map((f) => f.sessionId));
  if (main?.sessionId) own.add(main.sessionId);
  const shown = [...folderRows(tasks, folders, []), ...(main ? [mainRow(tasks, folders, [], main)] : [])].map((r) => r.now?.id);
  type Found = { id: string | null; worker?: string | null; now: Task | null; cards: Map<string, Task>; model: string | null; modelAt: string; lastAt: string };
  const found = new Map<string, Found>();
  const add = (key: string, id: string | null, task: Task, at: string) => {
    const entry: Found = found.get(key) ?? { id, now: null, cards: new Map(), model: null, modelAt: '', lastAt: '' };
    entry.cards.set(task.id, task);
    if (at > entry.lastAt) entry.lastAt = at;
    found.set(key, entry);
    return entry;
  };
  for (const task of tasks) {
    if (task.archived) continue;
    for (const run of task.sessionHistory) if (run.session && !own.has(run.session)) add(run.session, run.session, task, run.endedAt);
    const live = underway(task) && !shown.includes(task.id);
    const id = task.session?.id ?? null;
    if (id ? own.has(id) : !live) continue;
    const at = latest(task);
    const entry = add(id ?? `worker:${task.claimedBy ?? task.id}`, id, task, at);
    // only a card's latest run says who worked it, and on which model
    entry.worker = task.claimedBy ?? entry.worker ?? null;
    if (task.model && at > entry.modelAt) (entry.model = task.model), (entry.modelAt = at);
    if (live && entry.now?.column !== 'in-progress') entry.now = task;
  }
  return [...found]
    .map(([key, e]): OtherSession => {
      const cards = [...e.cards.values()].sort((a, b) => a.number - b.number);
      const ids = new Set(cards.map((t) => effectiveFolder(t, folders)));
      return {
        id: e.id,
        key,
        kind: e.worker === MAIN_SESSION ? 'main' : folders.some((f) => e.id && f.sessionId === e.id) ? 'off' : ofFolderSession(e.worker) ? 'reset' : e.worker === undefined ? 'unknown' : 'terminal',
        worker: e.worker === MAIN_SESSION || ofFolderSession(e.worker) ? null : (e.worker ?? null),
        now: e.now,
        waiting: Boolean(e.now && needsUser(e.now)),
        cards,
        folders: [...(ids.has(null) ? [null] : []), ...folders.filter((f) => ids.has(f.id))],
        model: e.model,
        lastAt: e.lastAt,
      };
    })
    .sort((a, b) => Number(Boolean(b.now)) - Number(Boolean(a.now)) || b.lastAt.localeCompare(a.lastAt));
}

/** Sessions at work right now, also those waiting for the user's answer. */
export function runningCount(rows: readonly FolderRow[], others: readonly OtherSession[]): number {
  return rows.filter((r) => r.state === 'running' || r.state === 'waiting').length + others.filter((s) => s.now).length;
}

/** From here on a session is large enough that starting afresh may save more than it costs. */
export const LARGE_SESSION = 200_000;
export const MEDIUM_SESSION = 100_000;

export const tokensShort = (n: number) => (n < 1000 ? String(n) : `${Math.round(n / 1000)}k`);
