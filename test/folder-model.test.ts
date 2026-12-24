import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../src/core/store.ts';
import { folderWorkerName, normalizeFolders, readFolderModel } from '../src/core/folder.ts';
import { configuredModel } from '../src/core/model.ts';
import { rightsKey } from '../src/core/permissions.ts';
import { folderCommand } from '../src/cli/commands/board.ts';
import { nextCommand } from '../src/cli/commands/work.ts';
import { FolderRunner } from '../src/server/folder-runner.ts';
import { failureOf } from '../src/server/claude.ts';
import { startServer } from '../src/server/server.ts';

let root: string;
let home: string;
let store: Store;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-fmodel-'));
  home = path.join(root, 'claude-home');
  fs.mkdirSync(home);
  vi.stubEnv('CLAUDE_CONFIG_DIR', home);
  vi.stubEnv('ANTHROPIC_MODEL', undefined);
  vi.stubEnv('TICKETRAIL_FOLDER_SESSION', undefined);
  vi.stubEnv('TICKETRAIL_FOLDER_RIGHTS', undefined);
  store = Store.init(root);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

const writeJson = (file: string, value: unknown) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
};

describe('a folder model as stored', () => {
  it('takes aliases and full names, and reads default as no choice', () => {
    for (const name of ['sonnet', 'claude-sonnet-5-6', 'opus[1m]', 'us.anthropic.claude-opus-5-6-v1:0', 'claude-opus-5@20260101'])
      expect(readFolderModel(name)).toBe(name);
    expect(readFolderModel(' haiku ')).toBe('haiku');
    for (const none of [null, '', '  ', 'default', 'Default']) expect(readFolderModel(none)).toBeNull();
  });

  it('refuses what could be a flag or is no name', () => {
    for (const bad of ['--dangerously-skip-permissions', '-p', 'a b', 'a;b', 'a\nb', 'x'.repeat(201), 5, {}, true, undefined])
      expect(readFolderModel(bad)).toBeUndefined();
  });

  it('is saved on the folder, and older or damaged files have none', () => {
    const a = store.createFolder({ name: 'A', ownSession: true });
    expect(a.model).toBeNull();
    store.updateFolder(a.id, { model: 'sonnet' });
    expect(new Store(root).findFolder('A')?.model).toBe('sonnet');
    store.updateFolder(a.id, { name: 'A2' });
    expect(store.findFolder('A2')?.model).toBe('sonnet');
    expect(() => store.updateFolder(a.id, { model: '--resume' })).toThrow(/not a model name/);
    expect(store.findFolder('A2')?.model).toBe('sonnet');
    expect(store.updateFolder(a.id, { model: 'default' }).model).toBeNull();
    expect(normalizeFolders([{ id: 'd', name: 'Old' }, { id: 'e', name: 'Bad', model: '--x' }]).map((f) => f.model)).toEqual([null, null]);
  });

  it('is part of what a running session compares, but leaves the key of a folder without one as it was', () => {
    const a = store.createFolder({ name: 'A', ownSession: true });
    const { model: _, ...before } = a;
    expect(rightsKey(a)).toBe(rightsKey(before));
    expect(rightsKey({ ...a, model: 'opus' })).not.toBe(rightsKey(a));
  });

  it('is set on the command line', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    store.createFolder({ name: 'A', ownSession: true });
    folderCommand(store, { flags: {}, positional: [] } as any, ['model', 'A', 'sonnet']);
    expect(store.findFolder('A')?.model).toBe('sonnet');
    expect(log).toHaveBeenLastCalledWith(expect.stringContaining('on sonnet'));
    folderCommand(store, { flags: {}, positional: [] } as any, ['model', 'A', 'default']);
    expect(store.findFolder('A')?.model).toBeNull();
    expect(() => folderCommand(store, { flags: {}, positional: [] } as any, ['model', 'A'])).toThrow(/Usage/);
  });
});

describe('the model set in Claude Code', () => {
  it('is found where Claude Code looks, nearest first', () => {
    const managed = path.join(root, 'managed.json');
    const find = () => configuredModel(root, home, [managed]);
    expect(find()).toBe('default');
    writeJson(path.join(home, 'settings.json'), { model: 'opus' });
    expect(find()).toBe('opus');
    writeJson(path.join(root, '.claude', 'settings.json'), { model: 'sonnet' });
    expect(find()).toBe('sonnet');
    fs.writeFileSync(path.join(root, '.claude', 'settings.local.json'), '{ broken');
    expect(find()).toBe('sonnet');
    writeJson(path.join(root, '.claude', 'settings.local.json'), { model: 'haiku' });
    expect(find()).toBe('haiku');
    writeJson(managed, { model: 'fable' });
    expect(find()).toBe('fable');
    vi.stubEnv('ANTHROPIC_MODEL', 'claude-opus-5-6');
    expect(find()).toBe('claude-opus-5-6');
    writeJson(path.join(home, 'settings.json'), { env: { ANTHROPIC_MODEL: 'claude-sonnet-5-6' } });
    expect(find()).toBe('claude-sonnet-5-6');
  });
});

class FakeChild extends EventEmitter {
  pid = 4242;
  stderr = new PassThrough();
  kill() {
    queueMicrotask(() => this.emit('exit', null));
    return true;
  }
}

describe('starting sessions on a model', () => {
  let calls: { args: string[]; env: Record<string, string>; child: FakeChild }[];
  let runner: FolderRunner;

  beforeEach(() => {
    calls = [];
    const bin = path.join(root, 'claude');
    fs.writeFileSync(bin, '');
    const spawn = ((_: string, args: string[], opts: any) => {
      const child = new FakeChild();
      calls.push({ args, env: opts.env, child });
      return child;
    }) as any;
    runner = new FolderRunner(store, { claudeBin: bin, cli: 'node cli.js', spawn, pollMs: 60_000 });
  });
  afterEach(() => runner.close());

  const modelOf = (n: number) => {
    const at = calls[n].args.indexOf('--model');
    return at < 0 ? null : calls[n].args[at + 1];
  };
  const sessionOf = (n: number) => calls[n].args[Math.max(calls[n].args.indexOf('--session-id'), calls[n].args.indexOf('--resume')) + 1];

  /** Work the folder's next card as run n would, end the run, and leave a transcript to resume. */
  const work = (folderId: string, n: number) => {
    const folder = store.folders().find((f) => f.id === folderId)!;
    store.session = { id: sessionOf(n), transcript: path.join(root, 'none.jsonl') };
    store.finish(store.claimNext({ worker: folderWorkerName(folder), folder: folderId })!.id, 'ok');
    const file = path.join(home, 'projects', 'x', `${sessionOf(n)}.jsonl`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '');
  };

  it('gives each folder its own, and none to a folder without a choice', () => {
    for (const [name, model] of [['A', 'haiku'], ['B', 'claude-sonnet-5-6'], ['C', null]] as const) {
      const f = store.createFolder({ name, ownSession: true });
      store.updateFolder(f.id, { model });
      store.create({ title: name, column: 'implement', folder: f.id });
    }
    runner.start();
    expect(calls.map((_, n) => modelOf(n))).toEqual(['haiku', 'claude-sonnet-5-6', null]);
    expect(calls[2].args).not.toContain('--model');
  });

  it('resumes on the choice, and back on Default follows what is set in Claude Code now', () => {
    const a = store.createFolder({ name: 'A', ownSession: true });
    store.updateFolder(a.id, { model: 'haiku' });
    const card = () => store.create({ title: 'x', column: 'implement', folder: a.id });
    card();
    runner.start();
    work(a.id, 0);
    calls[0].child.emit('exit', 0);

    card();
    runner.tick();
    expect(calls[1].args).toContain('--resume');
    expect(sessionOf(1)).toBe(sessionOf(0));
    expect(modelOf(1)).toBe('haiku');
    work(a.id, 1);
    calls[1].child.emit('exit', 0);

    store.updateFolder(a.id, { model: null });
    writeJson(path.join(root, '.claude', 'settings.local.json'), { model: 'sonnet' });
    card();
    runner.tick();
    expect(calls[2].args).toContain('--resume');
    expect(modelOf(2)).toBe('sonnet');
  });

  it('changes over at the next card, though more were waiting', async () => {
    const a = store.createFolder({ name: 'A', ownSession: true });
    store.create({ title: 'one', column: 'implement', folder: a.id });
    store.create({ title: 'two', column: 'implement', folder: a.id });
    runner.start();
    work(a.id, 0);
    store.updateFolder(a.id, { model: 'sonnet' });
    expect(calls).toHaveLength(1); // the run goes on

    vi.stubEnv('CLAUDE_CODE_SESSION_ID', '');
    vi.stubEnv('TICKETRAIL_FOLDER_SESSION', a.id);
    const next = async () => {
      const out: string[] = [];
      const spy = vi.spyOn(process.stdout, 'write').mockImplementation((c: any) => (out.push(String(c)), true));
      await nextCommand(store, { flags: { folder: a.id }, positional: [] } as any);
      spy.mockRestore();
      return JSON.parse(out.join('')).status;
    };
    vi.stubEnv('TICKETRAIL_FOLDER_RIGHTS', calls[0].env.TICKETRAIL_FOLDER_RIGHTS);
    expect(await next()).toBe('none');
    calls[0].child.emit('exit', 0);
    expect(calls).toHaveLength(2);
    expect(modelOf(1)).toBe('sonnet');
    expect(sessionOf(1)).toBe(sessionOf(0));
    expect(runner.states().at(-1)!).toMatchObject({ status: 'running', lastError: null });
    vi.stubEnv('TICKETRAIL_FOLDER_RIGHTS', calls[1].env.TICKETRAIL_FOLDER_RIGHTS);
    expect(await next()).toBe('claimed');
  });

  it('says on the folder that a model is not available, and tries again once another is chosen', () => {
    const a = store.createFolder({ name: 'A', ownSession: true });
    store.updateFolder(a.id, { model: 'claude-nope-9' });
    store.create({ title: 'x', column: 'implement', folder: a.id });
    runner.start();
    const log = path.join(store.paths.runtime, 'folder-runs', `${a.id}.log`);
    fs.appendFileSync(log, `${JSON.stringify({ type: 'assistant', error: 'model_not_found', message: {} })}\n${JSON.stringify({ type: 'result', is_error: true, result: 'There is an issue' })}\n`);
    calls[0].child.stderr.write('[claude-code:unrecognized_model] {}\n');
    calls[0].child.emit('exit', 1);
    expect(runner.states().at(-1)!).toMatchObject({ status: 'error', lastError: expect.stringContaining('cannot use the model "claude-nope-9"') });
    runner.tick();
    expect(calls).toHaveLength(1);

    store.updateFolder(a.id, { model: 'sonnet' });
    runner.tick();
    expect(modelOf(1)).toBe('sonnet');
    expect(runner.states().at(-1)!).toMatchObject({ status: 'running', lastError: null });
  });
});

describe('why a run failed', () => {
  it('is read from this run only, and a run that ended well has no reason', () => {
    const file = path.join(root, 'run.log');
    const failed = `${JSON.stringify({ type: 'result', is_error: true, result: 'Usage limit reached' })}\n`;
    fs.writeFileSync(file, failed);
    expect(failureOf({ file, from: 0 }, null)).toBe('Usage limit reached');
    expect(failureOf({ file, from: failed.length }, null)).toBeNull();
    fs.appendFileSync(file, `not json\n{"cut":\n${JSON.stringify({ type: 'result', is_error: false, result: 'fine' })}\n`);
    expect(failureOf({ file, from: 0 }, null)).toBeNull();
    expect(failureOf(null, null)).toBeNull();
    expect(failureOf({ file: path.join(root, 'gone'), from: 0 }, null)).toBeNull();
  });
});

describe('the model over HTTP', () => {
  it('is checked by the server', async () => {
    vi.stubEnv('TICKETRAIL_HOME', path.join(root, 'tr-home'));
    const server = await startServer(store, { port: 0, folderRunner: false, chat: { claudeBin: '/nonexistent' } });
    try {
      const base = `http://127.0.0.1:${server.port}`;
      const { defaultId } = await (await fetch(`${base}/api/projects`)).json();
      const folder = store.createFolder({ name: 'A', ownSession: true });
      const patch = (model: unknown) =>
        fetch(`${base}/api/projects/${defaultId}/folders/${folder.id}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model }),
        });
      expect(await (await patch('sonnet')).json()).toMatchObject({ model: 'sonnet' });
      for (const bad of ['--resume', 'a b', 7]) expect((await patch(bad)).status).toBe(400);
      expect(store.findFolder('A')?.model).toBe('sonnet');
      expect(await (await patch(null)).json()).toMatchObject({ model: null });
    } finally {
      await server.close();
    }
  });
});
