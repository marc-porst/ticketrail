import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Store } from '../core/store.ts';
import { isHeld, type Task } from '../core/task.ts';
import { folderWorkerName, mayClaim, type Folder } from '../core/folder.ts';
import { configuredModel, findTranscript } from '../core/model.ts';
import { cliCommand } from '../core/board-init.ts';
import { failureOf, findClaude, lastLine, NO_CLAUDE } from './claude.ts';
import { rightsKey, sessionPermissions } from '../core/permissions.ts';
import type { FolderSessionState } from '../core/presence.ts';

export type { FolderSessionState };

/**
 * Runs the Claude session of every folder that has its own session, so
 * nobody has to open a terminal for it. When such a folder has a card
 * waiting in Plan or Implement, the runner starts
 *
 *   claude -p "<work this folder's cards>" --resume <the folder's session id>
 *
 * in the project. That Claude claims with `next --folder <id>` (which only
 * ever hands it this folder's cards), works them like any worker, and exits
 * once the folder has nothing left. The next card resumes the same session,
 * so a folder remembers its own earlier cards and never sees another's.
 * Between cards nothing runs: an idle folder costs nothing.
 */

export interface FolderRunnerOptions {
  /** The claude binary; found on PATH (or in ~/.local/bin) when left out. */
  claudeBin?: string;
  /** How the child runs ticketrail, e.g. `node /…/dist/cli.js`. */
  cli?: string;
  /** Most folder sessions of this board running at once. */
  maxSessions?: number;
  /** For tests. */
  spawn?: typeof nodeSpawn;
  /** How often to look for work besides board events. */
  pollMs?: number;
  /** After a failed run, wait this long before trying the folder again. */
  retryMs?: number;
  /** After two failed runs in a row, wait this long. */
  backoffMs?: number;
  /** Called whenever a folder's state changes, so the server can push it. */
  onChange?: () => void;
}

export const DEFAULT_MAX_SESSIONS = 3;
const POLL_MS = 15_000;
/** A failed run is retried after this long, so the error stays readable on the board meanwhile. */
const RETRY_MS = 30_000;
/** Two failures in a row pause a folder this long before it is tried again. */
const BACKOFF_MS = 5 * 60_000;
const STOP_GRACE_MS = 10_000;

interface Run {
  child: ChildProcess;
  /** The Claude session id this run works in; its claims carry it in task.session.id. */
  sessionId: string;
  /** The worker name its claims carry, as it was when the run started. */
  worker: string;
  startedAt: string;
  /** The folder's rights and model as this run got them. */
  rights: string;
  model: string | null;
  /** Where this run's output is, and where in that file it starts. */
  log: { file: string; from: number } | null;
  stderr: string;
  stopped: boolean;
}

/** The instructions a folder session starts with on every run. */
export function folderPrompt(folder: Folder, cli: string): string {
  const next = `${cli} next --folder ${folder.id}`;
  return [
    `You are the dedicated Claude session for the Ticketrail folder "${folder.name}". The board started you; nobody is watching a terminal.`,
    'Follow the `ticketrail` skill for how to work a card (plan vs implement, Investigation and Question types, attachments, related cards, agents, log, ask, done, fail).',
    `Loop: run \`${next}\`. If it says "claimed", work that card to the end (finish with plan, done or fail), then run it again.`,
    'When it says "none", stop: end your turn with one line saying what you finished. Do not wait, do not start `wait`, do not poll: the board starts you again when this folder gets its next card.',
    `Only ever claim with exactly \`--folder ${folder.id}\`. Never run next or wait without it.`,
    `Run every ticketrail command as a Bash call of its own, starting with \`${cli}\` and never chained with && or pipes: ` +
      'those run without asking, while anything else waits for the user to approve it on the card. ' +
      'Pass plan and summary text with --text "..." rather than through a temporary file.',
    'For anything that is the user\'s decision, use `ticketrail ask <id> "..." --option ... --wait` so it shows on the card; never AskUserQuestion or plan mode.',
  ].join('\n');
}

export class FolderRunner {
  private readonly store: Store;
  private readonly options: FolderRunnerOptions;
  private readonly runs = new Map<string, Run>();
  private readonly errors = new Map<string, { message: string; at: string; failures: number; model: string | null }>();
  private timer: NodeJS.Timeout | null = null;
  private closed = false;

  constructor(store: Store, options: FolderRunnerOptions = {}) {
    this.store = store;
    this.options = options;
  }

  /** Put back what a previous server left half done, then start looking for work. */
  start(): this {
    this.recover();
    this.tick();
    this.timer = setInterval(() => this.tick(), this.options.pollMs ?? POLL_MS);
    this.timer.unref?.();
    return this;
  }

  /** What the board shows: one entry per own-session folder. */
  states(): FolderSessionState[] {
    return this.store
      .folders()
      .filter((f) => f.ownSession || this.runs.has(f.id))
      .map((f) => this.stateOf(f.id));
  }

  private stateOf(id: string): FolderSessionState {
    const run = this.runs.get(id);
    if (run) return { folder: id, status: 'running', pid: run.child.pid ?? null, since: run.startedAt, lastError: null };
    const error = this.errors.get(id);
    if (error) return { folder: id, status: 'error', pid: null, since: error.at, lastError: error.message };
    return { folder: id, status: 'idle', pid: null, since: null, lastError: null };
  }

  /** Look for folders with work and no session, and start what the cap allows. */
  tick(): void {
    if (this.closed) return;
    this.stopPulled();
    let folders: Folder[];
    let tasks: Task[];
    try {
      folders = this.store.folders();
      if (!folders.some((f) => f.ownSession)) return;
      tasks = this.store.list().filter((t) => t.column === 'plan' || t.column === 'implement');
    } catch {
      return; // a board mid-write or gone: try again next time
    }
    this.forgetOldModels(folders);
    const max = this.options.maxSessions ?? DEFAULT_MAX_SESSIONS;
    for (const folder of folders) {
      if (!folder.ownSession || this.runs.has(folder.id)) continue;
      if (this.runs.size >= max) break;
      if (this.backingOff(folder.id)) continue;
      const who = { worker: folderWorkerName(folder), folder: folder.id, match: () => true };
      if (!tasks.some((t) => mayClaim(t, folders, who))) continue;
      this.launch(folder);
    }
  }

  /**
   * End the session of a card the user took back to Backlog, by hand or from a
   * chat, rather than let it work on until it looks. The card is out of the
   * run by then, so it stays in Backlog; the folder's next card starts it again.
   */
  private stopPulled(): void {
    for (const [id, run] of this.runs) {
      if (run.stopped) continue;
      try {
        const mine = this.store.list().filter((t) => t.claimedBy === run.worker && (t.startedAt ?? '') >= run.startedAt);
        // it noticed by itself and is on another card already
        if (mine.some(isHeld)) continue;
        const latest = mine.sort((a, b) => a.startedAt!.localeCompare(b.startedAt!)).at(-1);
        if (latest?.column === 'backlog') this.stop(id);
      } catch {
        /* a board mid-write: the next look finds it */
      }
    }
  }

  /** Stop a folder's session. Its card goes back to the lane it came from. */
  stop(folderId: string): boolean {
    const run = this.runs.get(folderId);
    if (!run) return false;
    run.stopped = true;
    run.child.kill('SIGTERM');
    const force = setTimeout(() => run.child.kill('SIGKILL'), STOP_GRACE_MS);
    force.unref?.();
    return true;
  }

  /** Stop every session, and wait for them to go. Their cards go back to their lanes. */
  async close(): Promise<void> {
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    const exits = [...this.runs.entries()].map(
      ([id, run]) => new Promise<void>((resolve) => {
        run.child.once('exit', () => resolve());
        this.stop(id);
      }),
    );
    await Promise.all(exits);
  }

  /** Another model was chosen since a folder failed: that error is settled, and there is nothing to wait for. */
  private forgetOldModels(folders: Folder[]): void {
    let settled = false;
    for (const folder of folders) {
      const error = this.errors.get(folder.id);
      if (error && error.model !== folder.model) settled = this.errors.delete(folder.id) || settled;
    }
    if (settled) this.changed();
  }

  private backingOff(id: string): boolean {
    const error = this.errors.get(id);
    if (!error) return false;
    const wait = error.failures >= 2 ? (this.options.backoffMs ?? BACKOFF_MS) : (this.options.retryMs ?? RETRY_MS);
    return Date.now() - Date.parse(error.at) < wait;
  }

  private launch(folder: Folder): void {
    const claude = findClaude(this.options.claudeBin);
    if (!claude) {
      this.fault(folder.id, NO_CLAUDE, folder.model);
      return;
    }
    // resume the folder's conversation while Claude Code still has it; otherwise start a new one
    let sessionId = folder.sessionId;
    const resume = Boolean(sessionId && findTranscript(sessionId));
    let rights = folder;
    if (!resume) {
      sessionId = randomUUID();
      // a new session also starts without what was allowed for the old one
      rights = this.store.updateFolder(folder.id, { sessionId });
    }
    const cli = this.options.cli ?? cliCommand(this.store.root);
    // a new session finds the model set in Claude Code by itself; a resumed one would keep its last
    const model = folder.model ?? (resume ? configuredModel(this.store.root) : null);
    const args = [
      '-p',
      folderPrompt(folder, cli),
      resume ? '--resume' : '--session-id',
      sessionId!,
      ...(model ? ['--model', model] : []),
      '--permission-mode',
      folder.permissionMode,
      // its own board commands must never wait on a prompt: before it holds a card,
      // there is no card for the permission hook to ask on, and -p would deny it
      '--allowedTools',
      `Bash(${cli}:*)`,
      // the folder's own rights, for this run alone: no settings file is touched
      '--settings',
      JSON.stringify({ permissions: sessionPermissions(rights, this.store.root, this.store.paths.folders) }),
      '--output-format',
      'stream-json',
      '--verbose',
    ];

    const logDir = path.join(this.store.paths.runtime, 'folder-runs');
    const logFile = path.join(logDir, `${folder.id}.log`);
    let log: number | null = null;
    let from = 0;
    try {
      fs.mkdirSync(logDir, { recursive: true });
      log = fs.openSync(logFile, 'a');
      fs.writeSync(log, `\n--- ${new Date().toISOString()} ${resume ? 'resume' : 'new'} session ${sessionId}${model ? ` on ${model}` : ''}\n`);
      from = fs.fstatSync(log).size;
    } catch {
      log = null; // logging is a convenience; the run goes ahead without it
    }

    const spawn = this.options.spawn ?? nodeSpawn;
    let child: ChildProcess;
    try {
      child = spawn(claude, args, {
        cwd: this.store.root,
        // no stdin: `claude -p` otherwise waits for piped input
        stdio: ['ignore', log ?? 'ignore', 'pipe'],
        env: { ...process.env, TICKETRAIL_FOLDER_SESSION: folder.id, TICKETRAIL_FOLDER_RIGHTS: rightsKey(rights) },
      });
    } catch (err) {
      if (log !== null) fs.closeSync(log);
      this.fault(folder.id, `Could not start Claude Code: ${(err as Error).message}`, folder.model);
      return;
    }

    const run: Run = {
      child,
      sessionId: sessionId!,
      worker: folderWorkerName(folder),
      startedAt: new Date().toISOString(),
      rights: rightsKey(rights),
      model: folder.model,
      log: log === null ? null : { file: logFile, from },
      stderr: '',
      stopped: false,
    };
    this.runs.set(folder.id, run);
    this.changed();
    child.stderr?.on('data', (chunk: Buffer) => {
      run.stderr = (run.stderr + chunk.toString()).slice(-4000);
      if (log !== null) fs.writeSync(log, chunk);
    });
    let finished = false;
    const done = (code: number | null, error?: Error) => {
      if (finished) return;
      finished = true;
      if (log !== null) {
        try {
          fs.writeSync(log, `--- exited ${error ? error.message : `with code ${code}`}\n`);
          fs.closeSync(log);
        } catch {
          /* best effort */
        }
      }
      this.runs.delete(folder.id);
      this.finished(folder, run, code, error);
    };
    child.once('error', (err) => done(null, err));
    child.once('exit', (code) => done(code));
  }

  /** Tidy up after a run: cards it left In Progress, and the folder's error state. */
  private finished(folder: Folder, run: Run, code: number | null, error?: Error): void {
    let reason = error?.message ?? (code === 0 ? null : failureOf(run.log, run.model)) ?? lastLine(run.stderr) ?? `Claude Code exited with code ${code}.`;
    for (const task of this.held(folder.id, run)) {
      if (run.stopped || this.closed) {
        this.requeue(task, run.stopped && !this.closed ? `Folder ${folder.name}'s session was stopped.` : 'The board stopped while this card was being worked.');
      } else {
        // the session ended without finishing the card: hand it to the user, do not loop
        try {
          this.store.fail(task.id, `Folder ${folder.name}'s session ended before finishing this card. ${reason}`.trim());
        } catch {
          /* the card is gone */
        }
      }
    }
    let ok = run.stopped || this.closed || (code === 0 && !error);
    // a clean exit that claimed nothing while work waited would only be started again and again
    if (ok && !run.stopped && !this.closed && !this.rightsChanged(folder.id, run) && !this.claimedSince(folder.id, run)) {
      ok = false;
      reason = 'The folder session ended without taking a card. Its log is in .ticketrail/.runtime/folder-runs/.';
    }
    if (ok) this.errors.delete(folder.id);
    else this.fault(folder.id, reason, run.model);
    this.changed();
    if (!this.closed) this.tick();
  }

  /** Cards of this folder still In Progress in this run's session. */
  private held(folderId: string, run: Pick<Run, 'sessionId' | 'worker'>): Task[] {
    try {
      return this.store
        .list()
        .filter(
          (t) =>
            t.column === 'in-progress' &&
            t.folder === folderId &&
            (t.session ? t.session.id === run.sessionId : t.claimedBy === run.worker),
        );
    } catch {
      return [];
    }
  }

  /** `next` hands a session with outdated rights or another model no card, so that it ends and starts again with the new ones. */
  private rightsChanged(folderId: string, run: Run): boolean {
    try {
      const folder = this.store.folders().find((f) => f.id === folderId);
      return Boolean(folder && rightsKey(folder) !== run.rights);
    } catch {
      return false;
    }
  }

  /** Did this run claim any card? A claim stamps startedAt and the worker name on it. */
  private claimedSince(folderId: string, run: Run): boolean {
    try {
      return this.store
        .list()
        .some((t) => t.folder === folderId && t.claimedBy === run.worker && t.startedAt !== null && t.startedAt >= run.startedAt);
    } catch {
      return true; // cannot tell: do not call it a failure
    }
  }

  private requeue(task: Task, why: string): void {
    try {
      this.store.move(task.id, task.mode === 'plan' ? 'plan' : 'implement');
      this.store.activity(task.id, `${why} The card went back to ${task.mode === 'plan' ? 'Plan' : 'Implement'}.`);
    } catch {
      /* the card is gone or was moved meanwhile */
    }
  }

  /** On start: a card a folder session held when the last server stopped has nobody working it now. */
  private recover(): void {
    let folders: Folder[];
    try {
      folders = this.store.folders();
    } catch {
      return;
    }
    for (const folder of folders) {
      if (!folder.sessionId || this.runs.has(folder.id)) continue;
      const held = this.held(folder.id, { sessionId: folder.sessionId, worker: folderWorkerName(folder) });
      for (const task of held) this.requeue(task, 'The board restarted while this card was being worked.');
    }
  }

  private fault(id: string, message: string, model: string | null): void {
    const previous = this.errors.get(id);
    this.errors.set(id, { message, at: new Date().toISOString(), failures: (previous?.failures ?? 0) + 1, model });
    this.changed();
  }

  private changed(): void {
    try {
      this.options.onChange?.();
    } catch {
      /* a listener's problem is not the runner's */
    }
  }
}
