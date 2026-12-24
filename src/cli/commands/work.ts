import fs from 'node:fs';
import type { Store } from '../../core/store.ts';
import { waitFor } from '../../core/watch.ts';
import { startHeartbeat, touchWorker } from '../../core/presence.ts';
import { terminalActive, terminalClaims, terminalOnDuty, terminalWaits, type TerminalWorker } from '../../core/terminal.ts';
import { isWorkerName, workedSince, type ActivityKind, type Message, type Task } from '../../core/task.ts';
import { flagBool, flagList, flagNumber, flagString, type Args } from '../args.ts';
import { printCompact, printJson, textInput } from '../io.ts';
import { forWorker, relatedContext } from './attach.ts';
import { deliverContext } from '../../core/context.ts';
import { agentExists, readAgent } from '../../core/agents.ts';
import { describeFilter, isEmptyFilter, matchesFilter, parseFilter, type WorkFilter } from '../../core/filter.ts';
import { folderWorkerName, MAIN_SESSION, mayClaim, type Folder } from '../../core/folder.ts';
import { envVar, findWorktree } from '../../core/paths.ts';
import { rightsKey } from '../../core/permissions.ts';
import { ensureHooks } from '../../core/board-init.ts';
import { describeNews, hasNews, markSeen, unseenNews } from '../../core/news.ts';

/**
 * Finishing a card with notes the user left mid-run would ignore them. Stop
 * once, hand them over, and let the worker run the same command again.
 */
function refuseWithNews(store: Store, id: string, command: string): void {
  const task = store.get(id);
  if (!task || task.column !== 'in-progress') return;
  const news = unseenNews(store, task);
  if (!hasNews(news)) return;
  markSeen(store, task);
  throw new Error(
    `${describeNews(news)}\n\nNot finished yet: read the above, adjust your work if it changes anything, ` +
      `then run \`ticketrail ${command} ${id} ...\` again.`,
  );
}

/**
 * Has the CLI been rebuilt since this process started? A worker can wait for
 * hours, and a waiting process keeps the code it started with; without this
 * it would go on matching cards by rules the board has since replaced.
 */
export function codeChanged(script: string | undefined = process.argv[1]): () => boolean {
  const stamp = (): number | null => {
    try {
      return script ? fs.statSync(fs.realpathSync(script)).mtimeMs : null;
    } catch {
      return null;
    }
  };
  const started = stamp();
  return () => {
    if (started === null) return false;
    const now = stamp();
    return now !== null && now !== started;
  };
}

const UPDATED_NOTE = 'ticketrail was updated while this worker waited. Run next again; it uses the new version.';

/** `--worker <name>`, `--only <filter>` and `--folder <name>`: who this worker is and which cards it takes. */
interface WorkerSpec {
  name: string | null;
  filter: WorkFilter | null;
  /** The filter as the board header shows it. */
  label: string | null;
  /** `--folder`: this worker is that folder's own session, and takes only its cards. MAIN_SESSION names the board's main one. */
  folder: Folder | null;
  /** The same, as the main session needs to know it to leave this worker its cards. */
  terminal: TerminalWorker;
}

function workerSpec(store: Store, args: Args): WorkerSpec {
  let name = flagString(args, 'worker') ?? null;
  if (name !== null && !isWorkerName(name)) {
    throw new Error(`"${name}" is not a usable worker name: letters, digits, ".", "_" and "-", at most 40 characters`);
  }
  const folders = store.folders();
  const folderRef = flagString(args, 'folder');
  let folder: Folder | null = null;
  if (folderRef !== undefined) {
    folder = folderRef === MAIN_SESSION ? store.main() : store.findFolder(folderRef);
    if (!folder) throw new Error(`No folder "${folderRef}" for --folder. See: ticketrail folders`);
    name ??= folderWorkerName(folder);
  }
  const only = flagList(args, 'only');
  const filter = parseFilter(only, folders);
  const parts = [folder && folder.id !== MAIN_SESSION ? `folder:${folder.name}` : '', isEmptyFilter(filter) ? '' : describeFilter(filter, folders)].filter(Boolean);
  return {
    name,
    filter: isEmptyFilter(filter) ? null : filter,
    label: parts.join(',') || null,
    folder,
    terminal: { name, only, folder: folder?.id ?? null },
  };
}

/** The worker's filter alone; mayClaim adds the rules for sent cards and own-session folders. */
function matcher(spec: WorkerSpec): (task: Task) => boolean {
  const filter = spec.filter;
  return filter ? (task) => matchesFilter(task, filter) : () => true;
}

/** Would this worker claim the card? The same rule claimNext applies, for `wait`. */
function claimable(spec: WorkerSpec): (task: Task, folders: Folder[]) => boolean {
  const who = { worker: spec.name, folder: spec.folder?.id ?? null, match: matcher(spec) };
  return (task, folders) => mayClaim(task, folders, who);
}

const DEFAULT_TIMEOUT_S = 500; // stays under the 600s ceiling of Claude Code's Bash tool

function timeoutMs(args: Args): number {
  return Math.max(0, flagNumber(args, 'timeout', DEFAULT_TIMEOUT_S)) * 1000;
}

/**
 * Block until Implement or Plan holds a card, without claiming it. This is what
 * an idle worker runs in the background: it costs nothing while it waits, and
 * because it never moves a card, a session closed mid-wait leaves nothing
 * stranded in In Progress. `--timeout 0` means no limit.
 */
export async function waitCommand(store: Store, args: Args): Promise<void> {
  const seconds = Math.max(0, flagNumber(args, 'timeout', 0));
  const spec = workerSpec(store, args);
  const claims = claimable(spec);
  const updated = codeChanged();
  // a filtered worker is only woken by cards it would actually claim
  const probe = (): { updated: true } | { implement: number; plan: number } | null => {
    if (updated()) return { updated: true };
    const folders = store.folders();
    const implement = store.column('implement').filter((t) => claims(t, folders)).length;
    const plan = store.column('plan').filter((t) => claims(t, folders)).length;
    return implement || plan ? { implement, plan } : null;
  };
  // the heartbeat is what lights up "worker ready" in the board header
  const stop = startHeartbeat(store, { name: spec.name, filter: spec.label, folder: spec.folder?.id ?? null });
  const leave = terminalWaits(store, spec.terminal);
  let ready: Awaited<ReturnType<typeof probe>>;
  try {
    ready = await waitFor(store, probe, seconds === 0 ? Infinity : seconds * 1000);
  } finally {
    leave();
    stop();
  }
  touchWorker(store);
  if (ready && 'updated' in ready) return printJson({ status: 'updated', note: UPDATED_NOTE });
  printJson(ready ? { status: 'ready', ...ready } : { status: 'timeout' });
}

/** Has this run of a session the board started had a card already? One that is reset after each card gets no second. */
function workedACard(store: Store, spec: WorkerSpec): boolean {
  const since = envVar('FOLDER_RUN');
  if (!since) return false;
  const by = { worker: spec.name, session: store.session?.id ?? null };
  return store.list().some((t) => workedSince(t, by, since));
}

/**
 * Has the user turned off "own session" on the folder whose session this is?
 * Then it takes no more cards: ordinary workers do now. Same when its rights changed. Only for a session the
 * board started (it sets the variable); a terminal worker may name any folder.
 */
function switchedOff(store: Store, spec: WorkerSpec): boolean {
  if (!spec.folder || envVar('FOLDER_SESSION') !== spec.folder.id) return false;
  const folder = store.sessionFolder(spec.folder.id);
  if (!folder?.ownSession) return true;
  // Claude Code reads a folder's rights when it starts. Changed since: take no more
  // cards, so the session ends and the board starts it again with the new ones.
  if (folder.freshSession && workedACard(store, spec)) return true;
  const rights = envVar('FOLDER_RIGHTS');
  return rights !== undefined && rights !== rightsKey(folder);
}

/**
 * Claim the next card a worker can act on. A card naming an agent whose file is
 * gone goes straight back to the user rather than being worked by the wrong hands.
 */
function claimWorkable(store: Store, spec: WorkerSpec): Task | null {
  if (switchedOff(store, spec)) return null;
  // the board's main session leaves a worker in a terminal its cards
  const theirs = spec.folder?.id === MAIN_SESSION ? terminalClaims(store, store.folders()) : () => false;
  const mine = matcher(spec);
  for (;;) {
    const task = store.claimNext({ worker: spec.name, folder: spec.folder?.id ?? null, match: (t) => mine(t) && !theirs(t) });
    if (!task?.agent || agentExists(store.root, task.agent)) return task;
    store.fail(
      task.id,
      `This card is assigned to the agent "${task.agent}", but .claude/agents/${task.agent}.md does not exist. ` +
        'Create that agent, pick another one, or clear the agent field, then move the card back.',
    );
  }
}

/** Claim the top card of the highest-priority queue, blocking until one shows up. */
export async function nextCommand(store: Store, args: Args): Promise<void> {
  // a worker on a new machine or worktree gets the hooks on its first claim
  const hooks = ensureHooks(store);
  const say = (out: Record<string, unknown>) =>
    printCompact(
      hooks
        ? {
            ...out,
            hooksNote:
              `Ticketrail just installed its Claude Code hooks into ${hooks}. They take effect in the next ` +
              'Claude Code session: tell the user to restart this worker session when convenient, so questions ' +
              'and permission prompts show up on the board.',
          }
        : out,
    );
  const spec = workerSpec(store, args);
  touchWorker(store);
  let task: Task | null;
  if (flagBool(args, 'wait')) {
    // a long wait must not claim with code that has since been replaced
    const updated = codeChanged();
    const stop = startHeartbeat(store, { name: spec.name, filter: spec.label, folder: spec.folder?.id ?? null });
    const leave = terminalWaits(store, spec.terminal);
    let got: Task | 'updated' | null;
    try {
      got = await waitFor<Task | 'updated'>(store, () => (updated() ? 'updated' : claimWorkable(store, spec)), timeoutMs(args));
    } finally {
      leave();
      stop();
    }
    touchWorker(store);
    if (got === 'updated') return say({ status: 'none', reason: 'updated', note: UPDATED_NOTE });
    task = got;
  } else {
    task = claimWorkable(store, spec);
  }

  terminalOnDuty(store, spec.terminal, task ? 'busy' : 'between');
  if (!task) return say({ status: 'none' });
  const related = relatedContext(store, task);
  const folder = task.folder ? store.findFolder(task.folder) : null;
  const agent = task.agent ? readAgent(store.root, task.agent) : null;
  const worktree = findWorktree();
  const context = deliverContext(store, task, {
    session: process.env.CLAUDE_CODE_SESSION_ID,
    pointers: Boolean(agent),
    worktree: Boolean(worktree),
  });
  say({
    status: 'claimed',
    mode: task.mode,
    type: task.type,
    ...(spec.name ? { worker: spec.name } : {}),
    // before the card: long output is cut at the end, and this must arrive
    ...(context ? { context } : {}),
    task: forWorker(store, task),
    ...(worktree
      ? {
          worktree: { path: worktree.path, branch: worktree.branch },
          worktreeNote:
            `You are working in the git worktree ${worktree.path}` +
            (worktree.branch ? ` on branch ${worktree.branch}` : '') +
            '. Make your changes there, not in the main checkout, and name the worktree and branch in your summary ' +
            'so the user can review and merge them.',
        }
      : {}),
    ...(folder ? { folderName: folder.name } : {}),
    ...(spec.folder
      ? {
          folderSession: { id: spec.folder.id, name: spec.folder.name },
          folderSessionNote: spec.folder.freshSession
            ? 'This session is for this card alone: it is reset afterwards, and earlier cards are not in your context. What the card, ' +
              'its chat, the related cards and the context files say is all there is. When the card is finished, end your turn; do not run next again.'
            : spec.folder.id === MAIN_SESSION
            ? "This is the board's main session: it takes the cards without a folder and those in folders without their own " +
              'session. Its earlier cards are in your context. Keep claiming with the same --folder flag.'
            : `This session belongs to the folder "${spec.folder.name}" alone. Its earlier cards are in your context; ` +
            'cards from other folders never come here. Keep claiming with the same --folder flag.',
        }
      : {}),
    ...(task.attachments.length
      ? { attachmentNote: `This card has ${task.attachments.length} file(s). Read each attachments[].path before you start.` }
      : {}),
    ...(related.length
      ? {
          relatedCards: related,
          relatedNote:
            `This card links ${related.length} related card(s). Read their plan and result for context before you start. ` +
            'They are context, not work: do not edit, move or claim them.',
        }
      : {}),
    ...(agent ? { agent: { name: agent.name, description: agent.description, path: agent.path } } : {}),
    guidance: agent ? delegationFor(task, agent.path, Boolean(context?.project || context?.folder)) : guidanceFor(task),
  });
}

/**
 * A card with an agent is handed to that subagent. The worker stays a thin
 * dispatcher: the subagent's work never fills the worker's own context.
 */
function delegationFor(task: Task, agentPath: string, hasContext: boolean): string {
  const name = task.agent!;
  return (
    `This card is assigned to the project agent "${name}". Do not do the work yourself: delegate the whole card ` +
    `to it with the Agent tool (subagent_type "${name}"). If that agent type is unknown to this session ` +
    `(it was created after the session started), use a general-purpose subagent and tell it to follow ${agentPath} ` +
    'as its instructions. In the prompt, give it the card id, title, description, plan, attachment paths and ' +
    'related-card context from this output, ' +
    (hasContext ? `tell it to run ticketrail context ${task.id} first and follow what that prints, ` : '') +
    'tell it to log milestones with ticketrail log <id> "...", ' +
    `and give it this instruction: ${guidanceFor(task)} If it cannot finish, it must run ticketrail fail <id> "reason". ` +
    'When the subagent returns, run ticketrail check <id>; if the card is still In Progress, finish it yourself ' +
    "from the subagent's report with the same command."
  );
}

/**
 * What the worker should do with the card it just claimed. Type wins over mode
 * for the two read-only types: an investigation or a question never writes code
 * whichever queue it was dragged into.
 */
function guidanceFor(task: Task): string {
  return finishFor(task) + chatNote(task);
}

/**
 * The chat often says what this run is really about: a card sent back after a
 * plan or a result carries the user's follow-up there, not in the old plan.
 */
function chatNote(task: Task): string {
  const ended = task.activity.findLast((a) => a.kind === 'status' && (a.text === 'Done.' || a.text === 'Plan ready for review.'));
  const recent = task.messages.filter((m) => m.role === 'user' && (!ended || m.at > ended.at)).length;
  if (!recent) return '';
  const since = ended ? ` since the last ${ended.text === 'Done.' ? 'result' : 'plan'}` : '';
  return (
    ` The user wrote ${recent} chat message(s)${since}: read task.messages first, including the answers marked "chat". ` +
    'Where they differ from the plan or description, the user\'s messages win.'
  );
}

function finishFor(task: Task): string {
  if (task.type === 'investigation') {
    return (
      'This is an Investigation card. Research the codebase and write your findings into the plan. ' +
      'Do not change any code and do not create or edit files outside the plan. ' +
      'Finish with: ticketrail plan <id> --file <plan.md>'
    );
  }
  if (task.type === 'question') {
    return (
      'This is a Question card. Answer it — do not change any code. ' +
      'Finish with: ticketrail done <id> --file <answer.md>, so the answer is on the card.'
    );
  }
  if (task.mode === 'plan') return 'Research and write a plan, then: ticketrail plan <id> --file <plan.md>';
  return task.plan
    ? 'Implement the plan stored on this card, then: ticketrail done <id> --file <summary.md>'
    : 'No plan on this card — implement from the description, then: ticketrail done <id> --file <summary.md>';
}

export function logCommand(store: Store, args: Args, positional: string[]): void {
  const [id, ...rest] = positional;
  const text = textInput(args, rest);
  if (!id || !text) throw new Error('Usage: ticketrail log <id> "what you just did" [--kind info|file|test|error]');
  const kind = (flagString(args, 'kind') ?? 'info') as ActivityKind;
  touchWorker(store);
  terminalActive(store);
  store.activity(id, text, kind, true);
  const task = store.get(id);
  console.log(`logged to #${task?.number ?? id}`);
  // a milestone is the natural moment to hear what the user added meanwhile
  if (task?.column === 'in-progress') {
    const news = unseenNews(store, task);
    if (hasNews(news)) {
      markSeen(store, task);
      console.log(`\n${describeNews(news)}`);
    }
  }
}

/** Park the card on User Input and (optionally) block until the user answers. */
export async function askCommand(store: Store, args: Args, positional: string[]): Promise<void> {
  const [id, ...rest] = positional;
  const question = textInput(args, rest);
  if (!id || !question) {
    throw new Error('Usage: ticketrail ask <id> "your question" [--option "A" --option "B|what B means"] [--multi] [--wait]');
  }

  const { message } = store.ask(id, question, {
    options: parseOptions(flagList(args, 'option')),
    multiSelect: flagBool(args, 'multi'),
    header: flagString(args, 'header'),
  });

  if (!flagBool(args, 'wait')) {
    return printJson({ status: 'asked', questionId: message.id, task: store.get(id) });
  }

  const probe = (): { task: Task; answer: Message } | 'cancelled' | null => {
    const task = store.get(id);
    if (!task) return 'cancelled';
    const asked = task.messages.find((m) => m.id === message.id);
    // the user took the card away instead of answering
    if (!asked?.answeredBy) return task.column === 'user-input' && !asked?.withdrawn ? null : 'cancelled';
    const answer = task.messages.find((m) => m.id === asked.answeredBy);
    return answer ? { task, answer } : null;
  };

  touchWorker(store);
  terminalActive(store);
  const stop = startHeartbeat(store);
  let result: Awaited<ReturnType<typeof probe>>;
  try {
    result = await waitFor(store, probe, timeoutMs(args));
  } finally {
    stop();
  }
  touchWorker(store);
  terminalActive(store);
  if (result === 'cancelled') {
    return printJson({
      status: 'cancelled',
      questionId: message.id,
      guidance: 'The user took the card away without answering. Stop working on it, leave it where it is, and go on with `next`.',
    });
  }
  if (!result) {
    return printJson({
      status: 'pending',
      questionId: message.id,
      task: store.get(id),
      guidance:
        'Nobody answered yet. The card stays in User Input — stop working on it and tell the user you are waiting.',
    });
  }
  printJson({
    status: 'answered',
    answer: result.answer.text,
    ...(result.answer.choices?.length ? { choices: result.answer.choices } : {}),
    task: result.task,
  });
}

/** `--option "Label"` or `--option "Label|what it means"`. */
export function parseOptions(values: string[]): { label: string; description?: string }[] {
  return values.map((value) => {
    const bar = value.indexOf('|');
    if (bar === -1) return { label: value };
    const description = value.slice(bar + 1).trim();
    return description ? { label: value.slice(0, bar), description } : { label: value.slice(0, bar) };
  });
}

export function planCommand(store: Store, args: Args, positional: string[]): void {
  const [id, ...rest] = positional;
  const plan = textInput(args, rest, ['file', 'plan-file']);
  if (!id || !plan) throw new Error('Usage: ticketrail plan <id> --file <plan.md>  (or --text "..." or - for stdin)');
  touchWorker(store);
  terminalActive(store);
  refuseWithNews(store, id, 'plan');
  const task = store.savePlan(id, plan);
  terminalActive(store, { duty: 'between' });
  console.log(`#${task.number} "${task.title}" -> Planned (${plan.length} chars). Waiting for review.`);
}

export function doneCommand(store: Store, args: Args, positional: string[]): void {
  const [id, ...rest] = positional;
  const result = textInput(args, rest, ['file', 'summary-file']);
  if (!id) throw new Error('Usage: ticketrail done <id> --file <summary.md>  (or --text "..." or - for stdin)');
  touchWorker(store);
  terminalActive(store);
  refuseWithNews(store, id, 'done');
  const task = store.finish(id, result || 'Finished.');
  terminalActive(store, { duty: 'between' });
  console.log(`#${task.number} "${task.title}" -> Done.`);
}

export function failCommand(store: Store, args: Args, positional: string[]): void {
  const [id, ...rest] = positional;
  const reason = textInput(args, rest);
  if (!id || !reason) throw new Error('Usage: ticketrail fail <id> "why you stopped"');
  touchWorker(store);
  terminalActive(store);
  const task = store.fail(id, reason);
  terminalActive(store, { duty: 'between' });
  console.log(`#${task.number} "${task.title}" -> User Input. Waiting for the user.`);
}

/** Cheap mid-run check: has the user dragged the card away from In Progress? */
export function checkCommand(store: Store, positional: string[]): void {
  const [id] = positional;
  const task = id ? store.get(id) : null;
  if (!task) throw new Error(`Usage: ticketrail check <id>`);
  touchWorker(store);
  terminalActive(store);
  const working = !task.cancelRequested && task.column === 'in-progress';
  const news = working ? unseenNews(store, task) : null;
  if (news && hasNews(news)) markSeen(store, task);
  printJson({
    status: working ? 'ok' : 'cancelled',
    column: task.column,
    cancelRequested: task.cancelRequested,
    ...(news && hasNews(news)
      ? {
          news,
          newsNote: 'The user added this while you work on the card. Read the messages, open the files, and take them into account.',
        }
      : {}),
  });
}
