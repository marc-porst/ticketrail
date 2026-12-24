import fs from 'node:fs';
import path from 'node:path';
import type { Store } from '../core/store.ts';
import type { FolderSessionState } from '../core/presence.ts';
import { withLock } from '../core/lock.ts';

/**
 * One server runs a board's sessions. Every server looks after every board on
 * the switcher, so with two of them running, both would start the same
 * session. The first one writes its name in .runtime/ and renews it with each
 * look for work; the other leaves the board's sessions alone, shows what the
 * owner says about them, and takes over once the owner is gone.
 */

const RENEW_MS = 5_000;
/** An owner whose process lives but has not renewed for this long may be another program that got its pid. */
const SILENT_MS = 60_000;
/** After a laptop wakes, the real owner needs a moment to renew. */
const DOUBT_MS = 30_000;

interface OwnerRecord {
  pid: number;
  at: number;
  sessions: FolderSessionState[];
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export class SessionsOwner {
  private readonly file: string;
  private readonly lock: string;
  private readonly board: string;
  private doubt: { at: number; since: number } | null = null;

  constructor(store: Store) {
    this.file = store.paths.sessionsOwner;
    this.board = store.paths.tasks;
    this.lock = path.join(store.paths.locks, 'sessions-owner');
  }

  private read(): OwnerRecord | null {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return Number.isInteger(raw?.pid) && Number.isFinite(raw?.at) && Array.isArray(raw?.sessions) ? raw : null;
    } catch {
      return null;
    }
  }

  private write(record: OwnerRecord): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(record));
    fs.renameSync(tmp, this.file);
  }

  /** Does another live server own them? */
  private taken(owner: OwnerRecord | null): boolean {
    if (!owner || owner.pid === process.pid || !alive(owner.pid)) return false;
    if (Date.now() - owner.at < SILENT_MS) return true;
    if (this.doubt?.at !== owner.at) this.doubt = { at: owner.at, since: Date.now() };
    return Date.now() - this.doubt.since < DOUBT_MS;
  }

  /** Take the sessions, or keep them. False while another server has them, or when the board cannot be written. */
  claim(): boolean {
    try {
      // a board that was deleted must not come back as an empty folder
      if (!fs.existsSync(this.board)) return false;
      const current = this.read();
      if (current?.pid === process.pid && Date.now() - current.at < RENEW_MS) return true;
      return withLock(this.lock, () => {
        const owner = this.read();
        if (this.taken(owner)) return false;
        this.write({ pid: process.pid, at: Date.now(), sessions: owner?.pid === process.pid ? owner.sessions : [] });
        return true;
      });
    } catch {
      return false;
    }
  }

  /** Tell the other servers how the sessions are doing. */
  publish(sessions: FolderSessionState[]): void {
    try {
      const owner = this.read();
      if (owner?.pid !== process.pid || JSON.stringify(owner.sessions) === JSON.stringify(sessions)) return;
      this.write({ pid: process.pid, at: Date.now(), sessions });
    } catch {
      /* only what another server shows */
    }
  }

  /** What the owner says about the sessions when it is another server, else null. */
  elsewhere(): FolderSessionState[] | null {
    const owner = this.read();
    return owner && this.taken(owner) ? owner.sessions : null;
  }

  release(): void {
    if (this.read()?.pid === process.pid) fs.rmSync(this.file, { force: true });
  }
}
