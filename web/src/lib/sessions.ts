import {
  effectiveFolder,
  folderWorkerName,
  laneOrder,
  modelLabel,
  needsUser,
  type Folder,
  type FolderSessionState,
  type Task,
} from './types.ts';

/** Which Claude session worked which cards, from what the board itself knows. */

/** `new`: switched on, but no card has started it yet. */
export type FolderState = 'running' | 'waiting' | 'error' | 'idle' | 'new';

/** A folder that has its own session. */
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
}

/** `reset`: once a folder's own. `off`: a folder's own, which is switched off. `unknown`: only older runs, which do not say. */
export type OtherKind = 'reset' | 'off' | 'terminal' | 'unknown';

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

/** The model that worked the latest card of the folder's present session, as its transcript had it. */
export function lastUsed(folder: Folder, tasks: readonly Task[]): string | null {
  const mine = tasks.filter((t) => t.model && t.startedAt && folder.sessionId && t.session?.id === folder.sessionId);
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

export function folderRows(tasks: readonly Task[], folders: readonly Folder[], sessions: readonly FolderSessionState[]): FolderRow[] {
  const visible = tasks.filter((t) => !t.archived);
  const rank: Record<FolderState, number> = { waiting: 0, running: 0, error: 1, idle: 2, new: 3 };
  return folders
    .filter((f) => f.ownSession)
    .map((folder): FolderRow => {
      const live = sessions.find((s) => s.folder === folder.id);
      const its = (t: Task) => (t.session && folder.sessionId ? t.session.id === folder.sessionId : t.claimedBy === folderWorkerName(folder));
      const inFolder = visible.filter((t) => effectiveFolder(t, folders) === folder.id);
      const onIt = inFolder.filter((t) => underway(t) && its(t));
      const now = onIt.find((t) => t.column === 'in-progress') ?? onIt[0] ?? null;
      const cards = visible
        .filter((t) => folder.sessionId && (t.session?.id === folder.sessionId || t.sessionHistory.some((r) => r.session === folder.sessionId)))
        .sort((a, b) => latest(a).localeCompare(latest(b)));
      const state: FolderState =
        now && needsUser(now) ? 'waiting'
        : now || live?.status === 'running' ? 'running'
        : live?.status === 'error' ? 'error'
        : folder.sessionId ? 'idle'
        : 'new';
      return {
        folder,
        state,
        now,
        // the order it claims them in: Implement before Plan, each from the top
        next: (['implement', 'plan'] as const).flatMap((column) => laneOrder(inFolder.filter((t) => t.column === column), folders)),
        cards,
        model: folderModel(folder, visible),
        isDefault: !folder.model,
        lastAt: cards.length ? latest(cards[cards.length - 1]) : null,
        error: live?.status === 'error' ? live.lastError : null,
      };
    })
    .sort((a, b) => rank[a.state] - rank[b.state]);
}

/** Every session that is not the present one of a folder shown above; running ones first, then the latest. */
export function otherSessions(tasks: readonly Task[], folders: readonly Folder[]): OtherSession[] {
  const own = new Set(folders.filter((f) => f.ownSession && f.sessionId).map((f) => f.sessionId));
  const shown = folderRows(tasks, folders, []).map((r) => r.now?.id);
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
        kind: folders.some((f) => e.id && f.sessionId === e.id) ? 'off' : ofFolderSession(e.worker) ? 'reset' : e.worker === undefined ? 'unknown' : 'terminal',
        worker: ofFolderSession(e.worker) ? null : (e.worker ?? null),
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
