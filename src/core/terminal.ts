import fs from 'node:fs';
import path from 'node:path';
import type { Store } from './store.ts';
import type { Task } from './task.ts';
import { mayClaim, type Folder } from './folder.ts';
import { matchesFilter, parseFilter } from './filter.ts';
import { HEARTBEAT_MS } from './presence.ts';
import { envVar } from './paths.ts';

/**
 * Claudes that take cards from a terminal (`/ticketrail-work`), as the main
 * session sees them: while one is on duty, the cards it takes are its own.
 *
 * Kept apart from the heartbeats, which any waiting hook also writes and which
 * say nothing about a worker that is busy. A record says until when the worker
 * counts as there; everything it does moves that on, and nobody has to clean
 * up after one that was closed.
 */

/** Waiting: the heartbeat renews it. */
const WAITING_MS = HEARTBEAT_MS * 3;
/** Between a wait that ended, or a finished card, and the next claim. */
const BETWEEN_MS = 60_000;
/** On a card, without a sign of life. */
const BUSY_MS = 10 * 60_000;
const FORGET_MS = 24 * 60 * 60_000;

export type TerminalDuty = 'waiting' | 'between' | 'busy';
const LASTS: Record<TerminalDuty, number> = { waiting: WAITING_MS, between: BETWEEN_MS, busy: BUSY_MS };

interface TerminalRecord {
  name: string | null;
  /** Its `--only` values as typed; folders in them are looked up again on each use. */
  only: string[];
  /** `--folder`, for a terminal that takes one folder's cards. */
  folder: string | null;
  duty: TerminalDuty;
  until: string;
}

export type TerminalWorker = Pick<TerminalRecord, 'name' | 'only' | 'folder'>;

/** The board starts its own sessions with this set; they are no terminal. */
const startedByBoard = () => Boolean(envVar('FOLDER_SESSION'));

/** One file per Claude Code session, or per worker name outside of one. */
function recordFile(store: Store, name: string | null, session = process.env.CLAUDE_CODE_SESSION_ID): string {
  const key = session && /^[\w-]{1,100}$/.test(session) ? session : `worker-${name ?? 'unnamed'}`;
  return path.join(store.paths.terminals, `${key}.json`);
}

function read(file: string): TerminalRecord | null {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (typeof raw?.until !== 'string' || !(raw.duty in LASTS)) return null;
    return {
      name: typeof raw.name === 'string' ? raw.name : null,
      only: Array.isArray(raw.only) ? raw.only.filter((o: unknown) => typeof o === 'string') : [],
      folder: typeof raw.folder === 'string' ? raw.folder : null,
      duty: raw.duty,
      until: raw.until,
    };
  } catch {
    return null;
  }
}

function write(file: string, record: Omit<TerminalRecord, 'until'>): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ ...record, until: new Date(Date.now() + LASTS[record.duty]).toISOString() }));
    fs.renameSync(tmp, file);
  } catch {
    /* best effort, like all presence */
  }
}

/** A terminal worker asked for cards, waits for one, or got one. */
export function terminalOnDuty(store: Store, who: TerminalWorker, duty: TerminalDuty): void {
  if (!startedByBoard()) write(recordFile(store, who.name), { name: who.name, only: who.only, folder: who.folder, duty });
}

/** Say so again and again while it waits. The returned function ends it. */
export function terminalWaits(store: Store, who: TerminalWorker): () => void {
  terminalOnDuty(store, who, 'waiting');
  const timer = setInterval(() => terminalOnDuty(store, who, 'waiting'), HEARTBEAT_MS);
  timer.unref?.();
  return () => {
    clearInterval(timer);
    terminalOnDuty(store, who, 'between');
  };
}

/**
 * A sign of life from a worker busy with a card, or (`duty`) that it is done with it. Never puts
 * a session on duty that did not take cards itself, and never keeps one there between cards.
 */
export function terminalActive(store: Store, options: { session?: string; duty?: TerminalDuty } = {}): void {
  if (startedByBoard()) return;
  const file = recordFile(store, null, options.session ?? process.env.CLAUDE_CODE_SESSION_ID);
  const record = read(file);
  if (record && (options.duty || record.duty === 'busy')) write(file, { ...record, duty: options.duty ?? record.duty });
}

/** Which cards a terminal worker on duty will take. */
export function terminalClaims(store: Store, folders: Folder[], now = Date.now()): (task: Task) => boolean {
  let names: string[];
  try {
    names = fs.readdirSync(store.paths.terminals);
  } catch {
    return () => false;
  }
  const takes: ((task: Task) => boolean)[] = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const file = path.join(store.paths.terminals, name);
    const record = read(file);
    const left = record ? Date.parse(record.until) - now : NaN;
    if (!record || !(left > 0)) {
      // one that only went quiet may still come back
      if (left < -FORGET_MS) fs.rmSync(file, { force: true });
      continue;
    }
    try {
      const filter = parseFilter(record.only, folders);
      takes.push((task) => mayClaim(task, folders, { worker: record.name, folder: record.folder, match: (t) => matchesFilter(t, filter) }));
    } catch {
      /* its filter names a folder that is gone: it takes nothing any more */
    }
  }
  return (task) => takes.some((take) => take(task));
}
