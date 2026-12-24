import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../src/core/store.ts';
import { MAIN_SESSION, folderWorkerName, mayClaim, normalizeFolders } from '../src/core/folder.ts';
import { startHeartbeat, workerPresence } from '../src/core/presence.ts';
import { nextCommand, waitCommand } from '../src/cli/commands/work.ts';
import { FolderRunner, folderPrompt } from '../src/server/folder-runner.ts';
import { startServer, type ServerHandle } from '../src/server/server.ts';
import type { Task } from '../src/core/task.ts';

let root: string;
let store: Store;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-fsession-'));
  store = Store.init(root);
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

const any = () => true;

describe('own-session folders: data', () => {
  it('reads older folders.json as not having their own session', () => {
    const [f] = normalizeFolders({ folders: [{ id: 'd1', name: 'A' }] });
    expect(f).toMatchObject({ ownSession: false, sessionId: null, permissionMode: 'default' });
    const [g] = normalizeFolders([
      { id: 'd2', name: 'B', ownSession: true, sessionId: '0f8fad5b-d9cb-469f-a165-70867728950e', permissionMode: 'acceptEdits' },
    ]);
    expect(g).toMatchObject({ ownSession: true, sessionId: '0f8fad5b-d9cb-469f-a165-70867728950e', permissionMode: 'acceptEdits' });
    expect(normalizeFolders([{ id: 'd3', name: 'C', sessionId: 'not-a-uuid', permissionMode: 'bypass' }])[0]).toMatchObject({
      sessionId: null,
      permissionMode: 'default',
    });
  });

  it('creates and switches the flag, and validates it', () => {
    const a = store.createFolder({ name: 'A', ownSession: true });
    expect(a.ownSession).toBe(true);
    expect(store.createFolder({ name: 'B' }).ownSession).toBe(false);
    expect(() => store.createFolder({ name: 'C', ownSession: 'yes' as any })).toThrow(/true or false/);
    expect(() => store.updateFolder(a.id, { ownSession: 1 as any })).toThrow(/true or false/);
    expect(() => store.updateFolder(a.id, { permissionMode: 'bypassPermissions' as any })).toThrow(/permission mode/);

    store.updateFolder(a.id, { sessionId: '0f8fad5b-d9cb-469f-a165-70867728950e', permissionMode: 'acceptEdits' });
    expect(store.findFolder('A')).toMatchObject({ sessionId: '0f8fad5b-d9cb-469f-a165-70867728950e', permissionMode: 'acceptEdits' });
    store.updateFolder(a.id, { resetSession: true });
    expect(store.findFolder('A')?.sessionId).toBeNull();
    expect(store.updateFolder(a.id, { ownSession: false }).ownSession).toBe(false);
  });

  it('names a folder session after its folder, within the worker-name rules', () => {
    expect(folderWorkerName({ id: 'd_x', name: 'UI Polish' })).toBe('folder-ui-polish');
    expect(folderWorkerName({ id: 'd_abcdef', name: '???' })).toBe('folder-abcdef');
    expect(folderWorkerName({ id: 'd', name: 'x'.repeat(48) }).length).toBeLessThanOrEqual(40);
  });
});

describe('who may claim a card in an own-session folder', () => {
  it('keeps it for its own folder session only', () => {
    const a = store.createFolder({ name: 'A', ownSession: true });
    const b = store.createFolder({ name: 'B', ownSession: true });
    const plain = store.createFolder({ name: 'Plain' });
    const folders = store.folders();
    const inA = { folder: a.id, worker: null } as Task;
    const inASent = { folder: a.id, worker: 'fe' } as Task;
    const inPlain = { folder: plain.id, worker: null } as Task;
    const unfiled = { folder: null, worker: null } as Task;

    // any ordinary worker, however its filter reads, leaves A alone
    expect(mayClaim(inA, folders, { worker: null, folder: null, match: any })).toBe(false);
    expect(mayClaim(inA, folders, { worker: 'fe', folder: null, match: any })).toBe(false);
    expect(mayClaim(inASent, folders, { worker: 'fe', folder: null, match: any })).toBe(false);
    // B's session leaves it alone; A's session takes it, even when the Worker box names someone else
    expect(mayClaim(inA, folders, { worker: 'b', folder: b.id, match: any })).toBe(false);
    expect(mayClaim(inA, folders, { worker: 'a', folder: a.id, match: any })).toBe(true);
    expect(mayClaim(inASent, folders, { worker: 'a', folder: a.id, match: any })).toBe(true);
    // a folder session takes only its folder's cards
    expect(mayClaim(unfiled, folders, { worker: 'a', folder: a.id, match: any })).toBe(false);
    expect(mayClaim(inPlain, folders, { worker: 'a', folder: a.id, match: any })).toBe(false);
    // everything else is unchanged
    expect(mayClaim(unfiled, folders, { worker: null, folder: null, match: any })).toBe(true);
    expect(mayClaim(inPlain, folders, { worker: null, folder: null, match: any })).toBe(true);
  });

  it('claimNext skips own-session cards for other workers and hands them to their session', () => {
    const a = store.createFolder({ name: 'A', ownSession: true });
    const isolated = store.create({ title: 'in A', column: 'implement', folder: a.id });
    const loose = store.create({ title: 'unfiled', column: 'implement' });

    expect(store.claimNext()?.id).toBe(loose.id);
    expect(store.claimNext()).toBeNull();
    const got = store.claimNext({ worker: 'folder-a', folder: a.id });
    expect(got?.id).toBe(isolated.id);
    expect(got?.claimedBy).toBe('folder-a');
  });

  it('gives the cards back to every worker once the flag is off', () => {
    const a = store.createFolder({ name: 'A', ownSession: true });
    const card = store.create({ title: 'in A', column: 'plan', folder: a.id });
    expect(store.claimNext()).toBeNull();
    store.updateFolder(a.id, { ownSession: false });
    expect(store.claimNext()?.id).toBe(card.id);
  });
});

describe('next --folder in a session the board started', () => {
  afterEach(() => vi.unstubAllEnvs());

  async function runNext(folder: string) {
    const out: string[] = [];
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: any) => (out.push(String(chunk)), true));
    await nextCommand(store, { flags: { folder }, positional: [] } as any);
    spy.mockRestore();
    return JSON.parse(out.join(''));
  }

  it('takes no more cards once the folder is switched off, while a terminal worker still may', async () => {
    vi.stubEnv('CLAUDE_CODE_SESSION_ID', '');
    const a = store.createFolder({ name: 'A', ownSession: true });
    store.create({ title: 'one', column: 'implement', folder: a.id });
    store.create({ title: 'two', column: 'implement', folder: a.id });
    vi.stubEnv('TICKETRAIL_FOLDER_SESSION', a.id);
    expect((await runNext(a.id)).status).toBe('claimed');
    store.updateFolder(a.id, { ownSession: false });
    expect((await runNext(a.id)).status).toBe('none');
    vi.stubEnv('TICKETRAIL_FOLDER_SESSION', undefined);
    expect((await runNext(a.id)).status).toBe('claimed');
  });
});

describe('wait --folder', () => {
  function runWait(flags: Record<string, string>) {
    const out: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: any) => (out.push(String(chunk)), true));
    return waitCommand(store, { flags, positional: [] } as any).then(() => JSON.parse(out.join('')));
  }

  it('is not woken by an own-session card unless it is that folder', async () => {
    const a = store.createFolder({ name: 'A', ownSession: true });
    store.create({ title: 'in A', column: 'implement', folder: a.id });
    expect(await runWait({ timeout: '1' })).toEqual({ status: 'timeout' });
    vi.restoreAllMocks();
    expect(await runWait({ timeout: '1', folder: 'A' })).toEqual({ status: 'ready', implement: 1, plan: 0 });
  });

  it('refuses a folder that does not exist', async () => {
    await expect(waitCommand(store, { flags: { folder: 'nope' }, positional: [] } as any)).rejects.toThrow(/No folder "nope"/);
  });

  it('carries the folder in the heartbeat', () => {
    const stop = startHeartbeat(store, { name: 'folder-a', folder: 'd_a' });
    expect(workerPresence(store).workers?.[0]).toMatchObject({ name: 'folder-a', folder: 'd_a' });
    stop();
  });
});

/** A stand-in for the claude process: the test decides what it does and when it exits. */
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
  const calls: { bin: string; args: string[]; cwd: string; child: FakeChild }[] = [];
  const spawn = ((bin: string, args: string[], opts: { cwd: string }) => {
    const child = new FakeChild();
    calls.push({ bin, args, cwd: opts.cwd, child });
    return child;
  }) as any;
  return { spawn, calls };
}

describe('the folder runner', () => {
  let bin: string;
  beforeEach(() => {
    bin = path.join(root, 'claude');
    fs.writeFileSync(bin, '#!/bin/sh\n');
  });

  const runner = (spawn: any, extra = {}) =>
    new FolderRunner(store, { claudeBin: bin, cli: 'node cli.js', spawn, pollMs: 60_000, ...extra });

  /** What the real session would do: claim with --folder, as the prompt tells it to. */
  const claimAs = (folderId: string, sessionId: string) => {
    store.session = { id: sessionId, transcript: path.join(root, 'nope.jsonl') };
    const folder = store.folders().find((f) => f.id === folderId)!;
    return store.claimNext({ worker: folderWorkerName(folder), folder: folderId });
  };

  it('does nothing while no own-session folder has work and the main session is off', () => {
    const { spawn, calls } = fakeSpawn();
    store.updateFolder(MAIN_SESSION, { ownSession: false });
    store.createFolder({ name: 'A', ownSession: true });
    store.create({ title: 'unfiled', column: 'implement' });
    runner(spawn).start().close();
    expect(calls).toHaveLength(0);
  });

  it('starts a new session for the first card, then resumes the same one', async () => {
    const { spawn, calls } = fakeSpawn();
    const a = store.createFolder({ name: 'A', ownSession: true });
    store.create({ title: 'first', column: 'implement', folder: a.id });
    const r = runner(spawn).start();

    expect(calls).toHaveLength(1);
    const first = calls[0];
    expect(first.bin).toBe(bin);
    expect(first.cwd).toBe(root);
    expect(first.args).toContain('-p');
    expect(first.args).toContain('--session-id');
    const sessionId = first.args[first.args.indexOf('--session-id') + 1];
    expect(store.findFolder('A')?.sessionId).toBe(sessionId);
    expect(first.args[first.args.indexOf('-p') + 1]).toContain(`next --folder ${a.id}`);
    expect(first.args[first.args.indexOf('--allowedTools') + 1]).toBe('Bash(node cli.js:*)');
    expect(r.states()).toEqual([
      expect.objectContaining({ folder: MAIN_SESSION, status: 'idle' }),
      expect.objectContaining({ folder: a.id, status: 'running' }),
    ]);

    // the session works the card and exits cleanly
    const claimed = claimAs(a.id, sessionId)!;
    store.finish(claimed.id, 'ok');
    first.child.emit('exit', 0);
    expect(r.states().at(-1)!).toMatchObject({ status: 'idle', lastError: null });

    // a transcript for the session exists now, so the next card resumes it
    const projects = path.join(root, 'home', 'projects', 'x');
    fs.mkdirSync(projects, { recursive: true });
    fs.writeFileSync(path.join(projects, `${sessionId}.jsonl`), '');
    vi.stubEnv('CLAUDE_CONFIG_DIR', path.join(root, 'home'));
    store.create({ title: 'second', column: 'plan', folder: a.id });
    r.tick();
    expect(calls).toHaveLength(2);
    expect(calls[1].args).toContain('--resume');
    expect(calls[1].args[calls[1].args.indexOf('--resume') + 1]).toBe(sessionId);
    vi.unstubAllEnvs();
    await r.close();
  });

  it('runs one session per folder, and no more than the cap', async () => {
    const { spawn, calls } = fakeSpawn();
    for (const name of ['A', 'B', 'C']) {
      const f = store.createFolder({ name, ownSession: true });
      store.create({ title: `${name}1`, column: 'implement', folder: f.id });
      store.create({ title: `${name}2`, column: 'implement', folder: f.id });
    }
    const r = runner(spawn, { maxSessions: 2 }).start();
    expect(calls).toHaveLength(2);
    r.tick();
    expect(calls).toHaveLength(2);
    await r.close();
  });

  it('hands a card back to the user when the session dies mid-card, and does not restart in a loop', () => {
    const { spawn, calls } = fakeSpawn();
    const a = store.createFolder({ name: 'A', ownSession: true });
    store.create({ title: 'boom', column: 'implement', folder: a.id });
    store.create({ title: 'next', column: 'implement', folder: a.id });
    const r = runner(spawn).start();
    const sessionId = calls[0].args[calls[0].args.indexOf('--session-id') + 1];
    const card = claimAs(a.id, sessionId)!;
    calls[0].child.stderr.write('API Error: overloaded\n');
    calls[0].child.emit('exit', 1);

    const after = store.get(card.id)!;
    expect(after.column).toBe('user-input');
    expect(after.messages.at(-1)?.text).toMatch(/session ended before finishing/);
    expect(r.states().at(-1)!).toMatchObject({ status: 'error' });
    expect(r.states().at(-1)!.lastError).toMatch(/overloaded/);

    // not straight away: the error stays on the board for a while
    r.tick();
    expect(calls).toHaveLength(1);
    r.close();
  });

  it('retries a failed folder after the cooldown, and pauses it after two failures in a row', () => {
    const { spawn, calls } = fakeSpawn();
    const a = store.createFolder({ name: 'A', ownSession: true });
    store.create({ title: 'x', column: 'implement', folder: a.id });
    const r = runner(spawn, { retryMs: 0, backoffMs: 60_000 }).start();
    calls[0].child.emit('exit', 1); // first failure: retried at once with retryMs 0
    expect(calls).toHaveLength(2);
    calls[1].child.emit('exit', 1); // second failure: paused
    r.tick();
    expect(calls).toHaveLength(2);
    expect(r.states().at(-1)!).toMatchObject({ status: 'error' });
    r.close();
  });

  it('calls a clean exit that took no card a failure', () => {
    const { spawn, calls } = fakeSpawn();
    const a = store.createFolder({ name: 'A', ownSession: true });
    store.create({ title: 'ignored', column: 'implement', folder: a.id });
    const r = runner(spawn).start();
    calls[0].child.emit('exit', 0);
    expect(r.states().at(-1)!).toMatchObject({ status: 'error' });
    expect(r.states().at(-1)!.lastError).toMatch(/without taking a card/);
  });

  it('Stop puts the card back in its lane', async () => {
    const { spawn, calls } = fakeSpawn();
    const a = store.createFolder({ name: 'A', ownSession: true });
    store.create({ title: 'stop me', column: 'plan', folder: a.id });
    const r = runner(spawn).start();
    const sessionId = calls[0].args[calls[0].args.indexOf('--session-id') + 1];
    const card = claimAs(a.id, sessionId)!;
    expect(r.stop(a.id)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(calls[0].child.killed).toContain('SIGTERM');
    expect(store.get(card.id)?.column).toBe('plan');
    expect(store.get(card.id)?.activity.at(-1)?.text).toMatch(/session was stopped/);
    await r.close();
  });

  it('ends the session of a card taken back to Backlog, leaves the card there, and goes on with the next', async () => {
    const { spawn, calls } = fakeSpawn();
    const a = store.createFolder({ name: 'A', ownSession: true });
    store.create({ title: 'stop me', column: 'implement', folder: a.id });
    const r = runner(spawn).start();
    const card = claimAs(a.id, calls[0].args[calls[0].args.indexOf('--session-id') + 1])!;
    r.tick();
    expect(calls[0].child.killed).toEqual([]);

    store.changeFromChat(card.id, { column: 'backlog' });
    const next = store.create({ title: 'next', column: 'implement', folder: a.id });
    r.tick();
    r.tick();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(calls[0].child.killed).toEqual(['SIGTERM']);
    expect(store.get(card.id)!.column).toBe('backlog');
    expect(r.states().at(-1)!).toMatchObject({ status: 'running', lastError: null });
    expect(calls).toHaveLength(2);
    r.tick();
    expect(calls[1].child.killed).toEqual([]);
    expect(store.get(next.id)!.column).toBe('implement');
    await r.close();
  });

  it('leaves a session alone that noticed by itself and took the next card', async () => {
    const { spawn, calls } = fakeSpawn();
    const a = store.createFolder({ name: 'A', ownSession: true });
    store.create({ title: 'one', column: 'implement', folder: a.id });
    const r = runner(spawn).start();
    const sessionId = calls[0].args[calls[0].args.indexOf('--session-id') + 1];
    const one = claimAs(a.id, sessionId)!;
    store.create({ title: 'two', column: 'implement', folder: a.id });
    store.move(one.id, 'backlog');
    const two = claimAs(a.id, sessionId)!;
    store.ask(two.id, 'Which?');
    r.tick();
    expect(calls[0].child.killed).toEqual([]);
    await r.close();
  });

  it('on start, puts back a card the previous board left in its folder session', () => {
    const a = store.createFolder({ name: 'A', ownSession: true });
    const sessionId = '0f8fad5b-d9cb-469f-a165-70867728950e';
    store.updateFolder(a.id, { sessionId });
    store.create({ title: 'orphan', column: 'implement', folder: a.id });
    const card = claimAs(a.id, sessionId)!;
    const { spawn } = fakeSpawn();
    runner(spawn).start();
    expect(store.get(card.id)?.activity.some((e) => /board restarted/.test(e.text))).toBe(true);
  });

  it('reports a missing claude binary on the folder instead of starting anything', () => {
    const { spawn, calls } = fakeSpawn();
    const a = store.createFolder({ name: 'A', ownSession: true });
    store.create({ title: 'x', column: 'implement', folder: a.id });
    const r = new FolderRunner(store, { claudeBin: path.join(root, 'missing'), spawn, pollMs: 60_000 }).start();
    expect(calls).toHaveLength(0);
    expect(r.states().at(-1)!).toMatchObject({ status: 'error' });
    expect(r.states().at(-1)!.lastError).toMatch(/not found/);
  });

  it('tells the session to claim only its own folder and to stop when there is none', () => {
    const prompt = folderPrompt({ id: 'd_a', name: 'A' } as any, 'node cli.js');
    expect(prompt).toContain('node cli.js next --folder d_a');
    expect(prompt).toMatch(/says "none", stop/);
  });
});

describe('folder sessions over HTTP', () => {
  let home: string;
  let server: ServerHandle;
  let base: string;
  const { spawn, calls } = fakeSpawn();

  beforeEach(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-fhome-'));
    process.env.TICKETRAIL_HOME = home;
    const bin = path.join(home, 'claude');
    fs.writeFileSync(bin, '');
    calls.length = 0;
    server = await startServer(store, { port: 0, folderRunner: { claudeBin: bin, spawn, cli: 'node cli.js', pollMs: 60_000 } });
    base = `http://127.0.0.1:${server.port}`;
  });

  afterEach(async () => {
    await server.close();
    delete process.env.TICKETRAIL_HOME;
    fs.rmSync(home, { recursive: true, force: true });
  });

  const send = async (method: string, p: string, body?: unknown) => {
    const res = await fetch(base + p, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };

  it('creates an own-session folder, reports its session, and starts it for a card', async () => {
    const pid = (await send('GET', '/api/projects')).body.defaultId;
    const created = await send('POST', `/api/projects/${pid}/folders`, { name: 'A', ownSession: true });
    expect(created.status).toBe(201);
    expect(created.body.ownSession).toBe(true);

    store.create({ title: 'go', column: 'implement', folder: created.body.id });
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(calls.length).toBe(1);

    const board = await send('GET', '/api/board');
    expect(board.body.workers.folderSessions).toEqual([
      expect.objectContaining({ folder: MAIN_SESSION, status: 'idle' }),
      expect.objectContaining({ folder: created.body.id, status: 'running' }),
    ]);

    const stopped = await send('POST', `/api/projects/${pid}/folders/${created.body.id}/session/stop`);
    expect(stopped.body).toEqual({ stopped: true });
  });

  it('validates the new fields and never takes a session id from the browser', async () => {
    const pid = (await send('GET', '/api/projects')).body.defaultId;
    const folder = store.createFolder({ name: 'B' });
    expect((await send('PATCH', `/api/projects/${pid}/folders/${folder.id}`, { ownSession: 'on' })).status).toBe(400);
    expect((await send('PATCH', `/api/projects/${pid}/folders/${folder.id}`, { permissionMode: 'bypassPermissions' })).status).toBe(400);
    const patched = await send('PATCH', `/api/projects/${pid}/folders/${folder.id}`, {
      permissionMode: 'acceptEdits',
      sessionId: '0f8fad5b-d9cb-469f-a165-70867728950e',
    });
    expect(patched.body).toMatchObject({ permissionMode: 'acceptEdits', sessionId: null });
  });
});
