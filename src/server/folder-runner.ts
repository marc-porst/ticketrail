import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { refuse, type Store } from '../core/store.ts';
import { isHeld, workedSince, type Task } from '../core/task.ts';
import { claimOrder, folderWorkerName, MAIN_SESSION, mayClaim, sessionLabel, type Folder } from '../core/folder.ts';
import { configuredModel, findTranscript } from '../core/model.ts';
import { cliCommand } from '../core/board-init.ts';
import { failureOf, findClaude, lastLine, NO_CLAUDE } from './claude.ts';
import { rightsKey, sessionPermissions } from '../core/permissions.ts';
import type { FolderSessionState } from '../core/presence.ts';
import { terminalClaims } from '../core/terminal.ts';
import { SessionsOwner } from './sessions-owner.ts';

export type { FolderSessionState };

/**
 * Runs the board's main session and the session of every folder that has its
 * own, so nobody has to open a terminal. The main one is handled like a
 * folder that holds every card no other session takes. When one has a card
 * waiting in Plan or Implement, the runner starts
 *
 *   claude -p "<work this folder's cards>" --resume <the folder's session id>
 *
 * in the project. That Claude claims with `next --folder <id>` (which only
 * ever hands it this folder's cards), works them like any worker, and exits
 * once the folder has nothing left. The next card resumes the same session,
 * so a folder remembers its own earlier cards and never sees another's.
 * With `freshSession` a run ends after one card, and the next card gets a new
 * session. Only a card that was cut off goes on in the one it had.
 * Between cards nothing runs: an idle folder costs nothing.
 */

export interface FolderRunnerOptions {
  /** The claude binary; found on PATH (or in ~/.local/bin) when left out. */
  claudeBin?: string;
  /** How the child runs ticketrail, e.g. `node /…/dist/cli.js`. */
  cli?: string;
  /** Most sessions of this board running at once, the main one included. */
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

/** Added when the card to be claimed is one this very session was on already. */
const CUT_OFF =
  'You were cut off in the middle of a card, or its answer came after you had stopped. The card is queued again: claim it with the ' +
  'command above before you go on with it, then carry on from where you were.';

/** The instructions a folder session starts with on every run. */
export function folderPrompt(folder: Folder, cli: string): string {
  const next = `${cli} next --folder ${folder.id}`;
  const main = folder.id === MAIN_SESSION;
  return [
    main
      ? "You are the main Claude session of this project's Ticketrail board. You work the cards without a folder and those in folders without their own session. The board started you; nobody is watching a terminal."
      : `You are the dedicated Claude session for the Ticketrail folder "${folder.name}". The board started you; nobody is watching a terminal.`,
    'Follow the `ticketrail` skill for how to work a card (plan vs implement, Investigation and Question types, attachments, related cards, agents, log, ask, done, fail).',
    ...(folder.freshSession
      ? [
          `Run \`${next}\` once. If it says "claimed", work that card to the end (finish with plan, done or fail), then end your turn with one line ` +
            'saying what you finished. Do not run it again, do not wait, do not poll: every card gets a new session, and the board starts it.',
          'If it says "none", end your turn at once.',
        ]
      : [
          `Loop: run \`${next}\`. If it says "claimed", work that card to the end (finish with plan, done or fail), then run it again.`,
          'When it says "none", stop: end your turn with one line saying what you finished. Do not wait, do not start `wait`, do not poll: ' +
            `the board starts you again when ${main ? 'the next card is waiting' : 'this folder gets its next card'}.`,
        ]),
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
  private readonly waits = new Map<string, 'slot' | 'terminal'>();
  private readonly owner: SessionsOwner;
  private recovered = false;
  private timer: NodeJS.Timeout | null = null;
  private closed = false;

  constructor(store: Store, options: FolderRunnerOptions = {}) {
    this.store = store;
    this.options = options;
    this.owner = new SessionsOwner(store);
  }

  /** Start looking for work. The first look puts back what a previous server left half done. */
  start(): this {
    this.tick();
    this.timer = setInterval(() => this.tick(), this.options.pollMs ?? POLL_MS);
    this.timer.unref?.();
    return this;
  }

  /** What the board shows: one entry per session that is on, the main one first. */
  states(): FolderSessionState[] {
    // another server on this machine runs them: it knows
    const elsewhere = this.owner.elsewhere();
    if (elsewhere) return elsewhere;
    return this.sessions()
      .filter((f) => f.ownSession || this.runs.has(f.id))
      .map((f) => this.stateOf(f.id));
  }

  private sessions(): Folder[] {
    return [this.store.main(), ...this.store.folders()];
  }

  private stateOf(id: string): FolderSessionState {
    const run = this.runs.get(id);
    if (run) return { folder: id, status: 'running', pid: run.child.pid ?? null, since: run.startedAt, lastError: null };
    const error = this.errors.get(id);
    if (error) return { folder: id, status: 'error', pid: null, since: error.at, lastError: error.message };
    const waitsFor = this.waits.get(id);
    return { folder: id, status: 'idle', pid: null, since: null, lastError: null, ...(waitsFor ? { waitsFor } : {}) };
  }

  /** Look for sessions with cards waiting that do not run, and start what the cap allows. */
  tick(): void {
    if (this.closed || !this.owner.claim()) return;
    if (!this.recovered) {
      this.recovered = true;
      this.recover();
    }
    this.look();
    this.owner.publish(this.states());
  }

  private look(): void {
    this.stopPulled();
    this.takeUpAnswered();
    let folders: Folder[];
    let tasks: Task[];
    try {
      // never before the cards that were here first are on hold
      this.store.admitMain();
      folders = this.sessions();
      tasks = this.store.list().filter((t) => t.column === 'plan' || t.column === 'implement');
    } catch {
      return; // a board mid-write or gone: try again next time
    }
    this.forgetOldModels(folders);
    const max = this.options.maxSessions ?? DEFAULT_MAX_SESSIONS;
    const before = JSON.stringify([...this.waits]);
    this.waits.clear();
    for (const folder of folders) {
      if (!folder.ownSession || this.runs.has(folder.id)) continue;
      const { mine, terminal } = this.waiting(folder, tasks);
      if (!mine.length) {
        if (terminal) this.waits.set(folder.id, 'terminal');
        continue;
      }
      if (this.runs.size >= max) {
        this.waits.set(folder.id, 'slot');
        continue;
      }
      if (this.backingOff(folder.id)) continue;
      this.launch(folder, claimOrder(mine, folders)[0]);
    }
    if (JSON.stringify([...this.waits]) !== before) this.changed();
  }

  /** The cards this session would claim right now, by the rules `next` uses; `terminal`: some are left to a worker there. */
  private waiting(folder: Folder, queued: Task[]): { mine: Task[]; terminal: boolean } {
    const folders = this.store.folders();
    const who = { worker: folderWorkerName(folder), folder: folder.id, match: () => true };
    const mine = queued.filter((t) => mayClaim(t, folders, who));
    if (folder.id !== MAIN_SESSION || !mine.length) return { mine, terminal: false };
    const theirs = terminalClaims(this.store, folders);
    const left = mine.filter((t) => !theirs(t));
    return { mine: left, terminal: left.length < mine.length };
  }

  /** Could this session still have taken a card? A board that cannot be read: no. */
  private hasWork(folderId: string): boolean {
    try {
      const folder = this.store.sessionFolder(folderId);
      return Boolean(folder?.ownSession && this.waiting(folder, this.store.list().filter((t) => t.column === 'plan' || t.column === 'implement')).mine.length);
    } catch {
      return false;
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

  /** An answer that came after the run that asked had ended: nobody is on that card, so it is queued again. */
  private takeUpAnswered(): void {
    try {
      for (const task of this.store.list()) {
        // a claim clears `continues`, so nobody has taken this card since
        if (task.column === 'in-progress' && task.continues) this.requeue(task, 'Claude had stopped waiting for the answer.', task.continues);
      }
    } catch {
      /* a board mid-write: the next look finds it */
    }
  }

  /** Stop a folder's session. Its card goes back to the lane it came from. */
  stop(folderId: string): boolean {
    const run = this.runs.get(folderId);
    if (!run) {
      if (this.owner.elsewhere()?.some((s) => s.folder === folderId && s.status === 'running')) {
        throw refuse(409, 'Another Ticketrail server on this computer runs this session. Stop it on the board that server shows.');
      }
      return false;
    }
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
    this.owner.release();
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

  /** `first`: the card it will claim. */
  private launch(folder: Folder, first: Task): void {
    const claude = findClaude(this.options.claudeBin);
    if (!claude) {
      this.fault(folder.id, NO_CLAUDE, folder.model);
      return;
    }
    // resume the folder's conversation while Claude Code still has it; otherwise start a new one
    let sessionId = folder.freshSession ? first.continues : folder.sessionId;
    const resume = Boolean(sessionId && findTranscript(sessionId));
    let rights = folder;
    if (!resume) sessionId = randomUUID();
    if (sessionId !== folder.sessionId) {
      // a new session also starts without what was allowed for the old one
      rights = this.store.updateFolder(folder.id, { sessionId });
    }
    const cli = this.options.cli ?? cliCommand(this.store.root);
    // a new session finds the model set in Claude Code by itself; a resumed one would keep its last
    const model = folder.model ?? (resume ? configuredModel(this.store.root) : null);
    const args = [
      '-p',
      folderPrompt(folder, cli) + (resume && first.continues === sessionId ? `\n${CUT_OFF}` : ''),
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

    const startedAt = new Date().toISOString();
    const spawn = this.options.spawn ?? nodeSpawn;
    let child: ChildProcess;
    try {
      child = spawn(claude, args, {
        cwd: this.store.root,
        // no stdin: `claude -p` otherwise waits for piped input
        stdio: ['ignore', log ?? 'ignore', 'pipe'],
        env: { ...process.env, TICKETRAIL_FOLDER_SESSION: folder.id, TICKETRAIL_FOLDER_RIGHTS: rightsKey(rights), TICKETRAIL_FOLDER_RUN: startedAt },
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
      startedAt,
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
    let cutOff = false;
    for (const task of this.held(folder.id, run)) {
      if (task.column === 'user-input') {
        // still waiting for the user's answer: the work goes on in this session once it is there
        cutOff = true;
        this.noteContinues(task, run.sessionId);
      } else if (run.stopped || this.closed) {
        cutOff = true;
        this.requeue(task, run.stopped && !this.closed ? `${sessionLabel(folder)} was stopped.` : 'The board stopped while this card was being worked.', run.sessionId);
        if (folder.id === MAIN_SESSION && run.stopped && !this.closed) this.hold(task);
      } else {
        // the session ended without finishing the card: hand it to the user, do not loop
        try {
          this.store.fail(task.id, `${sessionLabel(folder)} ended before finishing this card. ${reason}`.trim());
        } catch {
          /* the card is gone */
        }
      }
    }
    if (!cutOff) this.resetAfterCard(folder.id, run);
    let ok = run.stopped || this.closed || (code === 0 && !error);
    // a clean exit that claimed nothing while work waited would only be started again and again
    if (ok && !run.stopped && !this.closed && !this.rightsChanged(folder.id, run) && !this.claimedSince(folder.id, run) && this.hasWork(folder.id)) {
      ok = false;
      reason = 'The session ended without taking a card. Its log is in .ticketrail/.runtime/folder-runs/.';
    }
    if (ok) this.errors.delete(folder.id);
    else this.fault(folder.id, reason, run.model);
    this.changed();
    if (!this.closed) this.tick();
  }

  /** The card's run is over: with `freshSession` its session goes with it, unless another one took its place. */
  private resetAfterCard(folderId: string, run: Run): void {
    try {
      const folder = this.store.sessionFolder(folderId);
      if (folder?.freshSession && folder.sessionId === run.sessionId && this.claimedSince(folderId, run)) {
        this.store.updateFolder(folderId, { resetSession: true });
      }
    } catch {
      /* the next start takes a new session anyway */
    }
  }

  /** Cards of this folder still In Progress in this run's session, or waiting there for an answer. */
  private held(folderId: string, run: Pick<Run, 'sessionId' | 'worker'>): Task[] {
    try {
      return this.store
        .list()
        .filter(
          (t) =>
            isHeld(t) &&
            (folderId === MAIN_SESSION || t.folder === folderId) &&
            (t.session ? t.session.id === run.sessionId : t.claimedBy === run.worker),
        );
    } catch {
      return [];
    }
  }

  /** `next` hands a session with outdated rights or another model no card, so that it ends and starts again with the new ones. */
  private rightsChanged(folderId: string, run: Run): boolean {
    try {
      const folder = this.store.sessionFolder(folderId);
      return Boolean(folder && rightsKey(folder) !== run.rights);
    } catch {
      return false;
    }
  }

  /** Did this run claim or finish any card? */
  private claimedSince(folderId: string, run: Run): boolean {
    try {
      return this.store
        .list()
        .some((t) => (folderId === MAIN_SESSION || t.folder === folderId) && workedSince(t, { worker: run.worker, session: run.sessionId }, run.startedAt));
    } catch {
      return true; // cannot tell: do not call it a failure
    }
  }

  private hold(task: Task): void {
    try {
      this.store.holdStopped(task.id);
    } catch {
      /* the card is gone */
    }
  }

  private noteContinues(task: Task, session: string): void {
    try {
      this.store.noteContinues(task.id, session);
    } catch {
      /* the card is gone */
    }
  }

  /** Back to its lane. `session`: the one that was on it, for going on where it stopped. */
  private requeue(task: Task, why: string, session: string): void {
    try {
      this.store.move(task.id, task.mode === 'plan' ? 'plan' : 'implement');
      this.store.activity(task.id, `${why} The card went back to ${task.mode === 'plan' ? 'Plan' : 'Implement'}.`);
    } catch {
      return; // the card is gone or was moved meanwhile
    }
    this.noteContinues(task, session);
  }

  /** On start: a card a folder session held when the last server stopped has nobody working it now. */
  private recover(): void {
    let folders: Folder[];
    try {
      folders = this.sessions();
    } catch {
      return;
    }
    for (const folder of folders) {
      if (!folder.sessionId || this.runs.has(folder.id)) continue;
      const held = this.held(folder.id, { sessionId: folder.sessionId, worker: folderWorkerName(folder) });
      for (const task of held) {
        if (task.column === 'user-input') this.noteContinues(task, folder.sessionId);
        else this.requeue(task, 'The board restarted while this card was being worked.', folder.sessionId);
      }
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
