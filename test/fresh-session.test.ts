import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../src/core/store.ts';
import { MAIN_SESSION, folderWorkerName, normalizeFolders, normalizeMain } from '../src/core/folder.ts';
import { grantsFor } from '../src/core/permissions.ts';
import { folderCommand } from '../src/cli/commands/board.ts';
import { nextCommand } from '../src/cli/commands/work.ts';
import { FolderRunner, folderPrompt } from '../src/server/folder-runner.ts';

let root: string;
let store: Store;
let runner: FolderRunner | null;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-fresh-'));
  store = Store.init(root);
  runner = null;
  vi.stubEnv('CLAUDE_CODE_SESSION_ID', '');
  vi.stubEnv('CLAUDE_CONFIG_DIR', path.join(root, 'home'));
  vi.stubEnv('TICKETRAIL_HOME', path.join(root, 'registry'));
});
afterEach(async () => {
  await runner?.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

class FakeChild extends EventEmitter {
  pid = 4242;
  stderr = new PassThrough();
  kill() {
    queueMicrotask(() => this.emit('exit', null));
    return true;
  }
}
type Call = { args: string[]; env: Record<string, string>; child: FakeChild };

function start(extra = {}) {
  const calls: Call[] = [];
  const claude = path.join(root, 'claude');
  fs.writeFileSync(claude, '');
  const spawn = ((_bin: string, args: string[], opts: any) => {
    const child = new FakeChild();
    calls.push({ args, env: opts.env, child });
    return child;
  }) as any;
  runner = new FolderRunner(store, { claudeBin: claude, cli: 'node cli.js', spawn, pollMs: 60_000, ...extra }).start();
  return { calls, r: runner };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 10));
const resumed = (call: Call) => call.args.includes('--resume');
const idOf = (call: Call) => call.args[call.args.findIndex((a) => a === '--session-id' || a === '--resume') + 1];
const transcriptOf = (id: string) => path.join(root, 'home', 'projects', 'x', `${id}.jsonl`);

/** The run claims as the real one does: through `next`, in the environment the board gave it. */
async function next(call: Call, folder: string) {
  const id = idOf(call);
  fs.mkdirSync(path.dirname(transcriptOf(id)), { recursive: true });
  fs.appendFileSync(transcriptOf(id), '{}\n');
  for (const name of ['TICKETRAIL_FOLDER_SESSION', 'TICKETRAIL_FOLDER_RIGHTS', 'TICKETRAIL_FOLDER_RUN']) vi.stubEnv(name, call.env[name]);
  store.session = { id, transcript: transcriptOf(id) };
  const out: string[] = [];
  const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: any) => (out.push(String(chunk)), true));
  try {
    await nextCommand(store, { positional: [], flags: { folder } } as any);
  } finally {
    spy.mockRestore();
    store.session = null;
  }
  return JSON.parse(out.join(''));
}

const own = (fresh = true) => {
  const folder = store.createFolder({ name: 'A', ownSession: true });
  return store.updateFolder(folder.id, { freshSession: fresh });
};
const queue = (title: string, folder: string | null, column: 'plan' | 'implement' = 'implement') =>
  store.create({ title, column, ...(folder ? { folder } : {}) });

describe('the setting', () => {
  it('is off unless switched on, for old boards and new folders, and is kept', () => {
    expect(normalizeFolders([{ id: 'd', name: 'A', ownSession: true }])[0].freshSession).toBe(false);
    expect(normalizeMain({}).freshSession).toBe(false);
    const a = store.createFolder({ name: 'A', ownSession: true });
    expect(a.freshSession).toBe(false);
    store.updateFolder(a.id, { freshSession: true });
    store.updateFolder(MAIN_SESSION, { freshSession: true });
    store.updateFolder(a.id, { name: 'B' });
    expect(new Store(root).findFolder('B')!.freshSession).toBe(true);
    expect(new Store(root).main().freshSession).toBe(true);
    expect(() => store.updateFolder(a.id, { freshSession: 'yes' as any })).toThrow(/true or false/);
  });

  it('can be switched on the command line', () => {
    const say = vi.spyOn(console, 'log').mockImplementation(() => {});
    const a = store.createFolder({ name: 'A', ownSession: true });
    const run = (...positional: string[]) => folderCommand(store, { positional, flags: {} } as any, positional);
    run('fresh', 'A', 'on');
    expect(store.findFolder(a.id)!.freshSession).toBe(true);
    expect(say).toHaveBeenLastCalledWith(expect.stringMatching(/reset after each card/));
    run('fresh', 'A', 'off');
    expect(store.findFolder(a.id)!.freshSession).toBe(false);
    run('fresh', MAIN_SESSION, 'on');
    expect(store.main().freshSession).toBe(true);
    expect(() => run('fresh', 'A', 'maybe')).toThrow(/Usage/);
  });

  it('tells the session to work one card, and a prompt that a permission ends with it', () => {
    const a = own();
    expect(folderPrompt(a, 'cli')).toMatch(/Do not run it again/);
    expect(folderPrompt({ ...a, freshSession: false }, 'cli')).toMatch(/then run it again/);
    const grants = (fresh: boolean) =>
      grantsFor(
        { tool: 'WebSearch', suggestions: [{ type: 'addRules', behavior: 'allow', rules: [{ toolName: 'WebSearch' }] }] },
        { root, folder: { name: 'A', rules: a.rules, fresh } },
      ).find((g) => g.scope === 'session')!.description;
    expect(grants(true)).toMatch(/Only for this card/);
    expect(grants(false)).toMatch(/Until you reset the session/);
  });
});

describe.each([
  ['a folder', () => own().id],
  ['the main session', () => store.updateFolder(MAIN_SESSION, { freshSession: true }).id],
])('a session that is reset after each card: %s', (_name, make) => {
  let id: string;
  const session = () => store.sessionFolder(id)!;
  const add = (title: string, column?: 'plan' | 'implement') => queue(title, id === MAIN_SESSION ? null : id, column);
  const state = () => runner!.states().find((s) => s.folder === id)!;
  beforeEach(() => {
    store.admitMain();
    id = make();
  });

  it('runs two cards in two sessions, the second by itself and at once', async () => {
    add('two', 'plan');
    const one = add('one');
    const { calls } = start({ retryMs: 60_000 });
    expect((await next(calls[0], id)).task.id).toBe(one.id);
    store.keepGrant('session', ['Bash(ls *)'], { folder: id, session: idOf(calls[0]) });
    store.finish(one.id, 'ok');
    expect(await next(calls[0], id)).toEqual({ status: 'none' });
    calls[0].child.emit('exit', 0);

    expect(calls).toHaveLength(2);
    expect(state()).toMatchObject({ status: 'running', lastError: null });
    expect(resumed(calls[1])).toBe(false);
    expect(idOf(calls[1])).not.toBe(idOf(calls[0]));
    expect(session().sessionRules).toEqual([]);
    const claimed = await next(calls[1], id);
    expect(claimed.task.title).toBe('two');
    expect(claimed.folderSessionNote).toMatch(/this card alone/);
    store.savePlan(claimed.task.id, 'plan');
    calls[1].child.emit('exit', 0);
    expect(calls).toHaveLength(2);
    expect(session().sessionId).toBeNull();
    expect(state()).toMatchObject({ status: 'idle', lastError: null });
    // what the card keeps of its run does not depend on the session
    expect(store.get(one.id)!.session?.id).toBe(idOf(calls[0]));
  });

  it('starts afresh for the same card, too, when it is sent back', async () => {
    const card = add('one');
    const { calls, r } = start();
    await next(calls[0], id);
    store.finish(card.id, 'ok');
    calls[0].child.emit('exit', 0);
    store.move(card.id, 'implement');
    r.tick();
    expect(calls).toHaveLength(2);
    expect(resumed(calls[1])).toBe(false);
  });

  it('resets after a failed card as well', async () => {
    const card = add('one');
    const { calls } = start();
    await next(calls[0], id);
    store.fail(card.id, 'no');
    calls[0].child.emit('exit', 0);
    expect(session().sessionId).toBeNull();
    expect(store.get(card.id)!.continues).toBeNull();
  });

  it('keeps the session of a card that waits for an answer, and goes on in it, even after other cards', async () => {
    add('two');
    const one = add('one');
    const { calls, r } = start();
    await next(calls[0], id);
    store.ask(one.id, 'Which?');
    r.tick();
    expect(calls).toHaveLength(1);
    expect(session().sessionId).toBe(idOf(calls[0]));

    // Claude stopped waiting: the next card gets a session of its own
    calls[0].child.emit('exit', 0);
    expect(store.get(one.id)).toMatchObject({ column: 'user-input', continues: idOf(calls[0]) });
    expect(calls).toHaveLength(2);
    expect(resumed(calls[1])).toBe(false);
    const two = await next(calls[1], id);
    expect(two.task.title).toBe('two');
    store.message(one.id, 'This one', 'user');
    store.finish(two.task.id, 'ok');
    calls[1].child.emit('exit', 0);

    expect(calls).toHaveLength(3);
    expect(resumed(calls[2])).toBe(true);
    expect(idOf(calls[2])).toBe(idOf(calls[0]));
    expect((await next(calls[2], id)).task.id).toBe(one.id);
    expect(store.get(one.id)!.continues).toBeNull();
    store.finish(one.id, 'ok');
    calls[2].child.emit('exit', 0);
    expect(session().sessionId).toBeNull();
  });

  it('goes on in the same session with a card the board was closed on', async () => {
    const one = add('one');
    const { calls, r } = start();
    await next(calls[0], id);
    await r.close();
    expect(store.get(one.id)).toMatchObject({ column: 'implement', continues: idOf(calls[0]) });
    const again = start();
    expect(resumed(again.calls[0])).toBe(true);
    expect(again.calls[0].args[1]).toMatch(/claim it with the command above/);
    expect(idOf(again.calls[0])).toBe(idOf(calls[0]));
  });

  it.each(['finishes', 'fails'])('counts a card it goes on with and %s without claiming it again', async (how) => {
    add('two');
    const one = add('one');
    const first = start();
    await next(first.calls[0], id);
    await first.r.close();
    await settle();
    const { calls } = start();
    if (how === 'fails') store.fail(one.id, 'no');
    else store.finish(one.id, 'ok');
    expect(store.get(one.id)!.continues).toBeNull();
    expect(await next(calls[0], id)).toEqual({ status: 'none' });
    calls[0].child.emit('exit', 0);
    expect(state()).toMatchObject({ status: 'running', lastError: null });
    expect(resumed(calls[1])).toBe(false);
    expect((await next(calls[1], id)).task.title).toBe('two');
  });

  it('switched on during a run: that card is finished in its session, and the next one starts afresh', async () => {
    store.updateFolder(id, { freshSession: false });
    add('three');
    add('two');
    const one = add('one');
    const { calls } = start();
    await next(calls[0], id);
    store.finish(one.id, 'ok');
    const two = await next(calls[0], id);
    expect(two.task.title).toBe('two');
    store.updateFolder(id, { freshSession: true });
    runner!.tick();
    expect(session().sessionId).toBe(idOf(calls[0]));
    expect(store.get(two.task.id)!.column).toBe('in-progress');
    store.finish(two.task.id, 'ok');
    expect(await next(calls[0], id)).toEqual({ status: 'none' });
    calls[0].child.emit('exit', 0);
    expect(calls).toHaveLength(2);
    expect(resumed(calls[1])).toBe(false);
    expect((await next(calls[1], id)).task.title).toBe('three');
  });

  it('switched on while idle: the next card does not get the old memory', async () => {
    store.updateFolder(id, { freshSession: false });
    const one = add('one');
    const { calls, r } = start();
    await next(calls[0], id);
    store.finish(one.id, 'ok');
    calls[0].child.emit('exit', 0);
    store.updateFolder(id, { freshSession: true });
    expect(session().sessionId).toBe(idOf(calls[0]));
    add('two');
    r.tick();
    expect(resumed(calls[1])).toBe(false);
  });

  it('a run that takes no card is still an error, not a loop', () => {
    add('one');
    const { calls, r } = start();
    calls[0].child.emit('exit', 0);
    r.tick();
    expect(calls).toHaveLength(1);
    expect(state().status).toBe('error');
  });
});

describe('without the setting', () => {
  it('a folder works card after card in one run and keeps its session', async () => {
    const a = own(false);
    queue('two', a.id);
    const one = queue('one', a.id);
    const { calls, r } = start();
    await next(calls[0], a.id);
    store.finish(one.id, 'ok');
    const two = await next(calls[0], a.id);
    expect(two.task.title).toBe('two');
    expect(two.folderSessionNote).toMatch(/earlier cards are in your context/);
    store.finish(two.task.id, 'ok');
    calls[0].child.emit('exit', 0);
    expect(store.findFolder('A')!.sessionId).toBe(idOf(calls[0]));
    queue('three', a.id);
    r.tick();
    expect(resumed(calls[1])).toBe(true);
    expect(idOf(calls[1])).toBe(idOf(calls[0]));
  });

  it('an answer that comes after the run has ended still gets the card worked', async () => {
    const a = own(false);
    const one = queue('one', a.id);
    const { calls, r } = start();
    await next(calls[0], a.id);
    store.ask(one.id, 'Which?');
    calls[0].child.emit('exit', 0);
    r.tick();
    expect(calls).toHaveLength(1);
    store.message(one.id, 'This one', 'user');
    r.tick();
    await settle();
    expect(calls).toHaveLength(2);
    expect(idOf(calls[1])).toBe(idOf(calls[0]));
    expect((await next(calls[1], a.id)).task.id).toBe(one.id);
    expect(folderWorkerName(a)).toBe(store.get(one.id)!.claimedBy);
  });
});
