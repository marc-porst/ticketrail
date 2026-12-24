import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../src/core/store.ts';
import { MAIN_SESSION, mayClaim } from '../src/core/folder.ts';
import { SENSITIVE_RULES } from '../src/core/permissions.ts';
import { pendingQuestion } from '../src/core/task.ts';
import { initBoard } from '../src/core/board-init.ts';
import { terminalActive, terminalOnDuty } from '../src/core/terminal.ts';
import { doneCommand, nextCommand, waitCommand } from '../src/cli/commands/work.ts';
import { runHook, type PermissionOutput } from '../src/cli/commands/hook.ts';
import { FolderRunner, folderPrompt } from '../src/server/folder-runner.ts';
import { startServer, type ServerHandle } from '../src/server/server.ts';

let root: string;
let store: Store;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-main-'));
  store = Store.init(root);
  vi.stubEnv('CLAUDE_CODE_SESSION_ID', '');
  vi.stubEnv('TICKETRAIL_HOME', path.join(root, 'registry'));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
  fs.rmSync(root, { recursive: true, force: true });
});

class FakeChild extends EventEmitter {
  pid = 4242;
  stderr = new PassThrough();
  killed: string[] = [];
  kill(signal: string) {
    this.killed.push(signal);
    queueMicrotask(() => this.emit('exit', null));
    return true;
  }
}

function fakeSpawn() {
  const calls: { args: string[]; env: Record<string, string>; child: FakeChild }[] = [];
  const spawn = ((_bin: string, args: string[], opts: any) => {
    const child = new FakeChild();
    calls.push({ args, env: opts.env, child });
    return child;
  }) as any;
  const claude = path.join(root, 'claude');
  fs.writeFileSync(claude, '');
  return { spawn, calls, claude };
}

/** What the commands print, parsed. */
function printed() {
  const out: string[] = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: any) => (out.push(String(chunk)), true));
  vi.spyOn(console, 'log').mockImplementation((line: any) => void out.push(`${line}\n`));
  return () => out.join('').split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l));
}

const settle = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));
const args = (flags: Record<string, unknown> = {}) => ({ positional: [], flags }) as any;

function board(extra = {}) {
  const fake = fakeSpawn();
  const runner = new FolderRunner(store, { claudeBin: fake.claude, cli: 'node cli.js', spawn: fake.spawn, pollMs: 60_000, ...extra });
  const main = () => runner.states().find((s) => s.folder === MAIN_SESSION);
  return { ...fake, runner, main };
}

const idOf = (call: { args: string[] }) => call.args[call.args.findIndex((a) => a === '--session-id' || a === '--resume') + 1];
/** What the session the board started does first. */
function claimAsMain(sessionId: string) {
  store.session = { id: sessionId, transcript: path.join(root, 'none.jsonl') };
  const task = store.claimNext({ worker: MAIN_SESSION, folder: MAIN_SESSION });
  store.session = null;
  return task;
}

describe('the main session: settings', () => {
  it('is on without any setup, with the rights of a new folder, and is no folder', () => {
    expect(store.main()).toMatchObject({ id: MAIN_SESSION, ownSession: true, permissionMode: 'default', sessionId: null, model: null });
    expect(store.main().rules).toEqual(store.createFolder({ name: 'A' }).rules);
    expect(store.main().rules.ask).toEqual(expect.arrayContaining([...SENSITIVE_RULES]));
    expect(store.folders().map((f) => f.name)).toEqual(['A']);
  });

  it('keeps its settings through every change to the folders', () => {
    store.updateFolder(MAIN_SESSION, { ownSession: false, model: 'sonnet', permissionMode: 'acceptEdits', addRule: { list: 'allow', rule: 'WebSearch' } });
    const a = store.createFolder({ name: 'A' });
    store.updateFolder(a.id, { name: 'B' });
    store.deleteFolder(a.id);
    const again = new Store(root).main();
    expect(again).toMatchObject({ ownSession: false, model: 'sonnet', permissionMode: 'acceptEdits' });
    expect(again.rules.allow).toContain('WebSearch');
  });

  it('cannot be renamed, sorted or deleted, and no card can be filed in it', () => {
    expect(() => store.updateFolder(MAIN_SESSION, { name: 'X' })).toThrow(/not a folder/);
    expect(() => store.deleteFolder(MAIN_SESSION)).toThrow(/No folder/);
    expect(() => store.create({ title: 'x', folder: MAIN_SESSION })).toThrow(/No folder/);
  });
});

describe('which cards the main session claims', () => {
  it('takes cards without a folder and those in folders without their own session, and nothing else', () => {
    const own = store.createFolder({ name: 'Own', ownSession: true });
    const plain = store.createFolder({ name: 'Plain' });
    const take = (extra: object) => {
      const task = store.create({ title: 'x', column: 'implement', ...extra });
      return mayClaim(task, store.folders(), { worker: MAIN_SESSION, folder: MAIN_SESSION, match: () => true });
    };
    expect(take({})).toBe(true);
    expect(take({ folder: plain.id })).toBe(true);
    expect(take({ folder: own.id })).toBe(false);
    // a card sent to a named worker waits for that worker
    expect(take({ worker: 'fe' })).toBe(false);
  });

  it('claims with `next --folder main-session` and says whose session it is', async () => {
    const plain = store.createFolder({ name: 'Plain' });
    store.create({ title: 'in a folder', column: 'implement', folder: plain.id });
    const lines = printed();
    await nextCommand(store, args({ folder: MAIN_SESSION }));
    const [out] = lines();
    expect(out).toMatchObject({ status: 'claimed', worker: MAIN_SESSION, folderSession: { id: MAIN_SESSION } });
    expect(out.folderSessionNote).toMatch(/main session/);
    expect(store.list()[0].claimedBy).toBe(MAIN_SESSION);
  });

  it('claims nothing more once it is switched off, or its rights changed', async () => {
    const card = store.create({ title: 'x', column: 'implement' });
    vi.stubEnv('TICKETRAIL_FOLDER_SESSION', MAIN_SESSION);
    vi.stubEnv('TICKETRAIL_FOLDER_RIGHTS', 'other');
    const lines = printed();
    await nextCommand(store, args({ folder: MAIN_SESSION }));
    store.updateFolder(MAIN_SESSION, { ownSession: false });
    await nextCommand(store, args({ folder: MAIN_SESSION }));
    expect(lines().map((l) => l.status)).toEqual(['none', 'none']);
    expect(store.get(card.id)?.column).toBe('implement');
  });
});

describe('running it', () => {
  it('starts by itself for a card without a folder, and resumes the same session for the next', async () => {
    const { runner, calls, main } = board();
    runner.start();
    expect(main()).toMatchObject({ status: 'idle' });
    store.create({ title: 'first', column: 'implement' });
    runner.tick();
    expect(calls).toHaveLength(1);
    expect(main()).toMatchObject({ status: 'running' });
    expect(calls[0].args[1]).toContain(`next --folder ${MAIN_SESSION}`);
    expect(calls[0].env.TICKETRAIL_FOLDER_SESSION).toBe(MAIN_SESSION);
    expect(calls[0].args[calls[0].args.indexOf('--permission-mode') + 1]).toBe('default');
    const session = idOf(calls[0]);
    expect(store.main().sessionId).toBe(session);

    store.finish(claimAsMain(session)!.id, 'ok');
    calls[0].child.emit('exit', 0);
    expect(main()).toMatchObject({ status: 'idle', lastError: null });

    fs.mkdirSync(path.join(root, 'home', 'projects', 'x'), { recursive: true });
    fs.writeFileSync(path.join(root, 'home', 'projects', 'x', `${session}.jsonl`), '');
    vi.stubEnv('CLAUDE_CONFIG_DIR', path.join(root, 'home'));
    store.create({ title: 'second', column: 'plan' });
    runner.tick();
    expect(calls[1].args).toContain('--resume');
    expect(idOf(calls[1])).toBe(session);
    await runner.close();
  });

  it('does not start while it is switched off', async () => {
    const { runner, calls, main } = board();
    store.updateFolder(MAIN_SESSION, { ownSession: false });
    runner.start();
    store.create({ title: 'x', column: 'implement' });
    runner.tick();
    expect(calls).toHaveLength(0);
    expect(main()).toBeUndefined();
    await runner.close();
  });

  it('counts as one of the sessions that may run at once, and says when it waits for a place', async () => {
    const { runner, calls, main } = board({ maxSessions: 1 });
    const own = store.createFolder({ name: 'Own', ownSession: true });
    store.create({ title: 'theirs', column: 'implement', folder: own.id });
    runner.start();
    store.create({ title: 'mine', column: 'implement' });
    runner.tick();
    expect(calls).toHaveLength(1);
    expect(main()).toMatchObject({ status: 'idle', waitsFor: 'slot' });
    await runner.close();
  });

  it('hands a card it left half done to the user', async () => {
    const { runner, calls } = board();
    runner.start();
    store.create({ title: 'x', column: 'implement' });
    runner.tick();
    const card = claimAsMain(idOf(calls[0]))!;
    calls[0].child.emit('exit', 1);
    expect(store.get(card.id)).toMatchObject({ column: 'user-input' });
    expect(pendingQuestion(store.get(card.id)!)?.text).toMatch(/The main session ended before finishing/);
    await runner.close();
  });

  it('Stop ends the run and keeps the card waiting until the user starts it', async () => {
    const { runner, calls } = board();
    runner.start();
    store.create({ title: 'x', column: 'plan' });
    runner.tick();
    const card = claimAsMain(idOf(calls[0]))!;
    expect(runner.stop(MAIN_SESSION)).toBe(true);
    await settle();
    expect(store.get(card.id)).toMatchObject({ column: 'plan', hold: 'stopped' });
    runner.tick();
    expect(calls).toHaveLength(1);
    expect(store.release([card.id])).toBe(1);
    runner.tick();
    expect(calls).toHaveLength(2);
    await runner.close();
  });

  it('goes on after a restart, also when the board was killed in the middle of a card', async () => {
    const first = board();
    first.runner.start();
    store.create({ title: 'x', column: 'implement' });
    first.runner.tick();
    const card = claimAsMain(idOf(first.calls[0]))!;

    // stopped in an orderly way: the card is back in its lane, and not on hold
    await first.runner.close();
    expect(store.get(card.id)).toMatchObject({ column: 'implement', hold: null });

    // killed: the card is still In Progress in a session that is gone
    claimAsMain(store.main().sessionId!);
    const second = board();
    second.runner.start();
    expect(second.calls).toHaveLength(1);
    expect(store.get(card.id)).toMatchObject({ column: 'implement', hold: null });
    await second.runner.close();
  });

  it('is told that it is the main session, and only to claim as such', () => {
    const prompt = folderPrompt(store.main(), 'node cli.js');
    expect(prompt).toMatch(/main Claude session/);
    expect(prompt).toContain(`exactly \`--folder ${MAIN_SESSION}\``);
    expect(prompt).not.toMatch(/this folder/);
  });
});

describe('the first start on a board that was there before', () => {
  it('puts the waiting cards on hold, and starts by itself for cards moved there afterwards', async () => {
    const own = store.createFolder({ name: 'Own', ownSession: true });
    const old = store.create({ title: 'old', column: 'implement' });
    const theirs = store.create({ title: 'folder card', column: 'implement', folder: own.id });
    const sent = store.create({ title: 'for a worker', column: 'plan', worker: 'fe' });
    const date = store.get(old.id)!.updatedAt;
    const { runner, calls } = board();
    runner.start();
    // the folder's own session goes on as before
    expect(calls.map((c) => c.env.TICKETRAIL_FOLDER_SESSION)).toEqual([own.id]);
    expect(store.get(old.id)).toMatchObject({ hold: 'update', updatedAt: date });
    expect(store.get(theirs.id)?.hold).toBeNull();
    expect(store.get(sent.id)?.hold).toBeNull();

    const fresh = store.create({ title: 'new', column: 'backlog' });
    store.move(fresh.id, 'implement');
    runner.tick();
    expect(calls).toHaveLength(2);
    expect(claimAsMain(idOf(calls[1]))?.id).toBe(fresh.id);
    expect(claimAsMain(idOf(calls[1]))).toBeNull();
    await runner.close();
  });

  it('moving a card on this computer, or starting it, ends the hold; it is only done once', () => {
    const moved = store.create({ title: 'a', column: 'plan' });
    const kept = store.create({ title: 'b', column: 'plan' });
    store.admitMain();
    store.patch(kept.id, { title: 'edited', before: null, after: null });
    expect(store.get(kept.id)?.hold).toBe('update');
    expect(store.move(moved.id, 'implement').hold).toBeNull();
    expect(store.release()).toBe(1);
    new Store(root).admitMain();
    expect(store.list().map((t) => t.hold)).toEqual([null, null]);
  });

  it('holds nothing back from a worker in a terminal', () => {
    const old = store.create({ title: 'old', column: 'implement' });
    store.admitMain();
    expect(store.claimNext({ worker: null })).toMatchObject({ id: old.id, hold: null });
  });

  it('a new board has nothing to hold: its first queued card starts', () => {
    const dir = path.join(root, 'new');
    fs.mkdirSync(dir);
    initBoard(dir);
    const made = new Store(dir);
    const [welcome] = made.list();
    expect(welcome.description).not.toMatch(/ticketrail-work/);
    made.move(welcome.id, 'plan');
    made.admitMain();
    expect(made.get(welcome.id)?.hold).toBeNull();
  });
});

describe('next to a worker in a terminal', () => {
  it('leaves it the cards while it waits, and takes over once it is gone', async () => {
    const { runner, calls, main } = board();
    runner.start();
    terminalOnDuty(store, { name: null, only: [], folder: null }, 'waiting');
    store.create({ title: 'x', column: 'implement' });
    runner.tick();
    expect(calls).toHaveLength(0);
    expect(main()).toMatchObject({ status: 'idle', waitsFor: 'terminal' });

    vi.useFakeTimers({ now: Date.now() + 46_000, toFake: ['Date'] });
    runner.tick();
    expect(calls).toHaveLength(1);
    vi.useRealTimers();
    await runner.close();
  });

  it('takes the cards that worker does not', async () => {
    const { runner, calls } = board();
    runner.start();
    terminalOnDuty(store, { name: 'fe', only: ['label:frontend'], folder: null }, 'waiting');
    store.create({ title: 'theirs', column: 'implement', labels: ['frontend'] });
    runner.tick();
    expect(calls).toHaveLength(0);
    const mine = store.create({ title: 'mine', column: 'plan' });
    runner.tick();
    expect(calls).toHaveLength(1);
    // the same rule when the session claims, not only when it is started
    printed();
    await nextCommand(store, args({ folder: MAIN_SESSION }));
    expect(store.get(mine.id)?.claimedBy).toBe(MAIN_SESSION);
    expect(store.column('implement')).toHaveLength(1);
    await runner.close();
  });

  it('a card is never worked twice: whoever claims first has it', async () => {
    printed();
    store.create({ title: 'only one', column: 'implement' });
    await Promise.all([nextCommand(store, args()), nextCommand(new Store(root), args({ folder: MAIN_SESSION }))]);
    expect(store.column('in-progress')).toHaveLength(1);
    expect(store.list()[0].activity.filter((a) => /started/.test(a.text))).toHaveLength(1);
  });

  it('stays out of the way while the worker is on a card, and a moment after; a dead worker blocks nothing for long', async () => {
    printed();
    const { runner, calls } = board();
    runner.start();
    const first = store.create({ title: 'theirs', column: 'implement' });
    await nextCommand(store, args());
    expect(store.get(first.id)?.column).toBe('in-progress');
    store.create({ title: 'next', column: 'implement' });
    runner.tick();
    expect(calls).toHaveLength(0);

    const start = Date.now();
    vi.useFakeTimers({ now: start + 9 * 60_000, toFake: ['Date'] });
    terminalActive(store);
    vi.setSystemTime(start + 15 * 60_000);
    runner.tick();
    expect(calls).toHaveLength(0);
    doneCommand(store, args({ text: 'ok' }), [first.id]);
    vi.setSystemTime(start + 15 * 60_000 + 50_000);
    runner.tick();
    expect(calls).toHaveLength(0);
    // it did not come back for the next card
    vi.setSystemTime(start + 15 * 60_000 + 61_000);
    runner.tick();
    expect(calls).toHaveLength(1);
    vi.useRealTimers();
    await runner.close();
  });

  it('counts a waiting `wait`, but not a session the board started', async () => {
    printed();
    const files = () => (fs.existsSync(store.paths.terminals) ? fs.readdirSync(store.paths.terminals) : []);
    vi.stubEnv('TICKETRAIL_FOLDER_SESSION', MAIN_SESSION);
    await waitCommand(store, args({ timeout: '0.05', folder: MAIN_SESSION }));
    expect(files()).toEqual([]);
    vi.stubEnv('TICKETRAIL_FOLDER_SESSION', '');
    await waitCommand(store, args({ timeout: '0.05' }));
    expect(files()).toHaveLength(1);
  });
});

describe('permission prompts', () => {
  it('on a card of the main session can be allowed for all its cards', async () => {
    const session = '0f8fad5b-d9cb-469f-a165-70867728950e';
    store.updateFolder(MAIN_SESSION, { sessionId: session });
    const transcript = path.join(root, 's.jsonl');
    fs.writeFileSync(transcript, '{}\n');
    store.create({ title: 'x', column: 'implement' });
    store.session = { id: session, transcript };
    const card = store.claimNext({ worker: MAIN_SESSION, folder: MAIN_SESSION })!;
    store.session = null;
    const timer = setInterval(() => {
      const q = pendingQuestion(store.get(card.id)!);
      const option = q?.options?.find((o) => /Always allow “npm test \*” for the main session's cards/.test(o.label));
      if (!q || !option) return;
      clearInterval(timer);
      store.message(card.id, option.label, 'user', { answers: q.id, choices: [option.label] });
    }, 20);
    const suggestions = [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm test *' }], behavior: 'allow', destination: 'localSettings' }];
    const out = (await runHook(
      store,
      'permission',
      { session_id: session, tool_name: 'Bash', tool_input: { command: 'npm test' }, permission_suggestions: suggestions },
      { timeoutMs: 5000 },
    )) as PermissionOutput;
    clearInterval(timer);
    expect(out.hookSpecificOutput.decision.behavior).toBe('allow');
    expect(store.main().rules.allow).toContain('Bash(npm test *)');
    expect(store.get(card.id)?.activity.some((a) => /You allowed for the main session from now on/.test(a.text))).toBe(true);
  });
});

describe('two servers on one computer', () => {
  /** A process that is alive and is not this one. */
  const other = process.ppid;
  const owns = (at: number) =>
    fs.writeFileSync(
      store.paths.sessionsOwner,
      JSON.stringify({ pid: other, at, sessions: [{ folder: MAIN_SESSION, status: 'running', pid: 7, since: null, lastError: null }] }),
    );

  it('only one runs the sessions; the other shows them and puts no card back', async () => {
    store.updateFolder(MAIN_SESSION, { sessionId: '0f8fad5b-d9cb-469f-a165-70867728950e' });
    store.create({ title: 'worked over there', column: 'implement' });
    const card = claimAsMain(store.main().sessionId!)!;
    store.create({ title: 'x', column: 'implement' });
    owns(Date.now());
    const { runner, calls, main } = board();
    runner.start();
    expect(calls).toHaveLength(0);
    expect(store.get(card.id)?.column).toBe('in-progress');
    expect(main()).toMatchObject({ status: 'running', pid: 7 });
    expect(() => runner.stop(MAIN_SESSION)).toThrow(/Another Ticketrail server/);
    await runner.close();
    // it leaves the other server's note alone
    expect(JSON.parse(fs.readFileSync(store.paths.sessionsOwner, 'utf8')).pid).toBe(other);
  });

  it('takes over from a server that is gone', async () => {
    store.admitMain();
    store.create({ title: 'x', column: 'implement' });
    fs.writeFileSync(store.paths.sessionsOwner, JSON.stringify({ pid: 2 ** 30, at: Date.now(), sessions: [] }));
    const { runner, calls } = board();
    runner.start();
    expect(calls).toHaveLength(1);
    await runner.close();
    expect(fs.existsSync(store.paths.sessionsOwner)).toBe(false);
  });

  it('does not bring back a board that was deleted', async () => {
    const { runner } = board();
    fs.rmSync(store.paths.data, { recursive: true });
    runner.start();
    expect(fs.existsSync(store.paths.data)).toBe(false);
    await runner.close();
  });
});

describe('over HTTP', () => {
  let server: ServerHandle;
  let api: string;
  /** The requests come from another device. */
  let away: boolean;
  let calls: ReturnType<typeof fakeSpawn>['calls'];

  beforeEach(async () => {
    const fake = fakeSpawn();
    calls = fake.calls;
    away = false;
    const create = http.createServer.bind(http);
    vi.spyOn(http, 'createServer').mockImplementation(((listener: http.RequestListener) =>
      create((req, res) => {
        Object.defineProperty(req.socket, 'remoteAddress', { value: away ? '192.168.0.20' : '127.0.0.1', configurable: true });
        return listener(req, res);
      })) as any);
    server = await startServer(store, { port: 0, folderRunner: { claudeBin: fake.claude, spawn: fake.spawn, cli: 'node cli.js', pollMs: 60_000 } });
    const { defaultId } = (await (await fetch(`http://127.0.0.1:${server.port}/api/projects`)).json()) as { defaultId: string };
    api = `http://127.0.0.1:${server.port}/api/projects/${defaultId}`;
  });
  afterEach(() => server.close());

  const send = async (method: string, p: string, body?: unknown) => {
    const res = await fetch(api + p, { method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: res.status, body: (await res.json()) as any };
  };

  it('runs a card dragged to Implement, with nothing set up', async () => {
    const { body: card } = await send('POST', '/tasks', { title: 'go' });
    await send('PATCH', `/tasks/${card.id}`, { column: 'implement' });
    await vi.waitFor(() => expect(calls).toHaveLength(1), 4000);
    const { body } = await send('GET', '/board');
    expect(body.main).toMatchObject({ id: MAIN_SESSION, ownSession: true });
    expect(body.workers.folderSessions).toMatchObject([{ folder: MAIN_SESSION, status: 'running' }]);
  });

  it('a card queued from another device waits for a click on this one', async () => {
    away = true;
    const { body: card } = await send('POST', '/tasks', { title: 'from my phone', column: 'implement' });
    expect(card.hold).toBe('remote');
    // neither the start nor any setting of the session can come from there
    expect((await send('POST', '/main-session/start', {})).status).toBe(403);
    for (const change of [{ ownSession: true }, { ownSession: false }, { model: 'opus' }, { resetSession: true }, { permissionMode: 'acceptEdits' }]) {
      expect((await send('PATCH', `/folders/${MAIN_SESSION}`, change)).status).toBe(403);
    }
    // moving it about over there does not get round it
    await send('PATCH', `/tasks/${card.id}`, { column: 'backlog' });
    expect((await send('PATCH', `/tasks/${card.id}`, { column: 'plan' })).body.hold).toBe('remote');
    await settle(700);
    expect(calls).toHaveLength(0);

    away = false;
    expect((await send('POST', '/main-session/start', { cards: [card.id] })).body).toEqual({ released: 1 });
    await vi.waitFor(() => expect(calls).toHaveLength(1), 4000);
  });

  it('is switched off and on, and set up, like a folder session', async () => {
    expect((await send('PATCH', `/folders/${MAIN_SESSION}`, { ownSession: false, model: 'sonnet' })).body).toMatchObject({ ownSession: false, model: 'sonnet' });
    await send('POST', '/tasks', { title: 'x', column: 'implement' });
    await settle(700);
    expect(calls).toHaveLength(0);
    expect((await send('GET', '/board')).body.workers.folderSessions).toEqual([]);
    // lasting rights need a click in a browser, for this session too
    expect((await send('PATCH', `/folders/${MAIN_SESSION}`, { addRule: { list: 'allow', rule: 'Bash' } })).status).toBe(403);
    await send('PATCH', `/folders/${MAIN_SESSION}`, { ownSession: true });
    await vi.waitFor(() => expect(calls).toHaveLength(1), 4000);
    expect(calls[0].args[calls[0].args.indexOf('--model') + 1]).toBe('sonnet');
    expect((await send('POST', `/folders/${MAIN_SESSION}/session/stop`)).body).toEqual({ stopped: true });
  });

  it('tells an open board at once when it is switched off', async () => {
    const stop = new AbortController();
    const reader = (await fetch(`${api}/events`, { signal: stop.signal })).body!.pipeThrough(new TextDecoderStream()).getReader();
    let seen = '';
    const until = async (what: RegExp) => {
      while (!what.test(seen)) seen += (await reader.read()).value ?? '';
    };
    await until(/event: snapshot[\s\S]*"folderSessions":\[\{/);
    seen = '';
    const start = Date.now();
    await send('PATCH', `/folders/${MAIN_SESSION}`, { ownSession: false });
    await until(/event: workers[^\n]*\n[^\n]*"folderSessions":\[\]/);
    expect(Date.now() - start).toBeLessThan(2000);
    stop.abort();
  });

  it('gives a space added later its main session, and ends it with the space', async () => {
    const dir = path.join(root, 'second');
    fs.mkdirSync(dir);
    const projects = `http://127.0.0.1:${server.port}/api/projects`;
    const post = await fetch(projects, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: dir }) });
    const { project } = (await post.json()) as any;
    expect(project.mainSession).toBe(true);
    // nobody has opened it
    await settle(300);
    new Store(dir).create({ title: 'x', column: 'implement' });
    await vi.waitFor(() => expect(calls).toHaveLength(1), 4000);
    await fetch(`${projects}/${project.id}`, { method: 'DELETE' });
    expect(calls[0].child.killed).toEqual(['SIGTERM']);
  });
});
