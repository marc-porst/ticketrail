import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../src/core/store.ts';
import { EXCERPT_LIMIT, memoryExcerpt, readMemory, readMemoryRun } from '../src/core/folder-memory.ts';
import { EXCERPT_TOKENS } from '../web/src/lib/types.ts';
import { startServer } from '../src/server/server.ts';

const S1 = '0f8fad5b-d9cb-469f-a165-70867728950e';
const S2 = '1f8fad5b-d9cb-469f-a165-70867728950e';
const S3 = '2f8fad5b-d9cb-469f-a165-70867728950e';

let root: string;
let home: string;
let store: Store;
let a: string;
let b: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-memory-'));
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-memory-home-'));
  vi.stubEnv('TICKETRAIL_HOME', home);
  vi.stubEnv('CLAUDE_CONFIG_DIR', path.join(home, 'claude'));
  vi.stubEnv('CLAUDE_CODE_SESSION_ID', '');
  store = Store.init(root);
  a = store.createFolder({ name: 'A', ownSession: true }).id;
  b = store.createFolder({ name: 'B', ownSession: true }).id;
  store.updateFolder(a, { sessionId: S1 });
  store.updateFolder(b, { sessionId: S2 });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  for (const dir of [root, home]) fs.rmSync(dir, { recursive: true, force: true });
});

const fileOf = (session: string, project = 'p') => path.join(home, 'claude', 'projects', project, `${session}.jsonl`);

/** Append records to a session's transcript; returns where each one starts. */
function write(session: string, records: object[], cwd = root): number[] {
  const file = fileOf(session);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return records.map((r) => {
    const at = fs.existsSync(file) ? fs.statSync(file).size : 0;
    fs.appendFileSync(file, `${JSON.stringify({ cwd, timestamp: '2026-12-01T10:00:00.000Z', ...r })}\n`);
    return at;
  });
}

const says = (text: string, tokens = 100) => ({
  type: 'assistant',
  message: { content: [{ type: 'text', text }], usage: { input_tokens: 1, cache_read_input_tokens: tokens, output_tokens: 2 } },
});
const claimed = (card: { id: string; number: number; title: string }, mode = 'implement') => {
  const { id, number, title } = card;
  return JSON.stringify({ status: 'claimed', mode, type: null, worker: 'w', task: { id, number, title } }, null, 2);
};
const claim = (text: string, extra: object = {}) => ({
  type: 'user',
  message: { content: [{ type: 'tool_result', tool_use_id: 't', content: text }] },
  ...extra,
});
const compact = (text: string) => ({ type: 'user', isCompactSummary: true, message: { content: text } });
const texts = (entries: { text?: string }[]) => entries.flatMap((e) => e.text ?? []);

describe("what a folder's session remembers", () => {
  it("is its own session's, never another folder's or another project's", async () => {
    const inA = store.create({ title: 'Card A', folder: a });
    const inB = store.create({ title: 'Card B', folder: b });
    write(S1, [claim(claimed(inA)), says('word KIEFER', 4_000)]);
    const [runB] = write(S2, [claim(claimed(inB)), says('word BIRKE')]);
    const memory = await readMemory(store, a);
    expect(memory).toMatchObject({ status: 'ready', tokens: 4_003, compact: null });
    expect(memory.runs.map((r) => r.card.title)).toEqual(['Card A']);
    expect(texts((await readMemoryRun(store, a, memory.runs[0].id, null)).entries)).toEqual(['word KIEFER']);
    await expect(readMemoryRun(store, a, String(runB + 1), null)).rejects.toMatchObject({ status: 404 });

    write(S3, [claim(claimed(inA)), says('SECRET')], path.join(home, 'elsewhere'));
    store.updateFolder(a, { sessionId: S3 });
    expect(await readMemory(store, a)).toMatchObject({ status: 'foreign', runs: [], compact: null });
    await expect(readMemoryRun(store, a, '0', null)).rejects.toMatchObject({ status: 404 });
    expect(await memoryExcerpt(store, a)).toBeNull();
  });

  it('says why there is nothing', async () => {
    expect((await readMemory(store, a)).status).toBe('gone');
    store.updateFolder(a, { resetSession: true });
    expect((await readMemory(store, a)).status).toBe('none');
    store.updateFolder(a, { ownSession: false });
    expect((await readMemory(store, a)).status).toBe('off');
    await expect(readMemory(store, 'd_nope')).rejects.toMatchObject({ status: 404 });
  });

  it('lists every run: repeated, cut short, of a deleted card, and ignores look-alikes', async () => {
    const one = store.create({ title: 'One "quoted"', folder: a });
    const gone = store.create({ title: 'Gone', folder: a });
    write(S1, [
      claim(claimed(one, 'plan')),
      says('planned'),
      claim(claimed(gone)),
      claim(`I read: ${claimed(gone)}`),
      claim(claimed(gone), { isSidechain: true }),
      claim(`<persisted-output>\nOutput too large (31KB). Full output saved to: /x\n\nPreview (first 2KB):\n${claimed(one).replace(/\s*\}\s*\}$/, ',\n    "description": "cut he')}\n...\n</persisted-output>`),
      says('built'),
    ]);
    store.deleteTask(gone.id);
    const { runs } = await readMemory(store, a);
    expect(runs.map((r) => [r.card.title, r.card.exists, r.mode])).toEqual([
      ['One "quoted"', true, 'implement'],
      ['Gone', false, 'implement'],
      ['One "quoted"', true, 'plan'],
    ]);
    expect(texts((await readMemoryRun(store, a, runs[2].id, null)).entries)).toEqual(['planned']);
  });

  it('knows a run from the card when the transcript does not name it, and keeps where past runs were', async () => {
    write(S1, [says('before')]);
    const worker = new Store(root, { session: { id: S1, transcript: fileOf(S1) } });
    store.create({ title: 'Card', folder: a, column: 'implement' });
    const first = worker.claimNext({ worker: 'w', folder: a } as any)!;
    const now = new Date().toISOString();
    write(S1, [claim('{\n  "status": "claimed",\n  "mode": "implement",\n  "context": "long and cut', { timestamp: now }), says('worked')]);
    expect((await readMemory(store, a)).runs.map((r) => r.card.title)).toEqual(['Card']);

    store.finish(first.id, 'done');
    store.move(first.id, 'implement');
    worker.claimNext({ worker: 'w', folder: a } as any);
    const past = store.get(first.id)!.sessionHistory[0];
    expect(past).toMatchObject({ session: S1, from: first.session!.from });
    expect(past.to).toBeGreaterThan(past.from!);

    // Claude Code cleans up: what the card kept is still there
    fs.rmSync(fileOf(S1));
    const memory = await readMemory(store, a);
    expect(memory.status).toBe('gone');
    const kept = memory.runs.find((r) => r.id === past.run)!;
    expect(texts((await readMemoryRun(store, a, kept.id, null)).entries)).toEqual(['worked']);
  });

  it("shows the last of Claude Code's own summaries, and which cards came before it", async () => {
    const cards = ['Old', 'Across', 'New'].map((title) => store.create({ title, folder: a }));
    write(S1, [claim(claimed(cards[0])), compact('FIRST'), claim(claimed(cards[1])), says('x')]);
    expect((await readMemory(store, a)).compact?.text).toBe('FIRST');
    // the file is only searched from where the last look ended
    write(S1, [compact('This session is being continued from a previous conversation.\nSECOND <system-reminder>no</system-reminder>'), says('y'), claim(claimed(cards[2]))]);
    const memory = await readMemory(store, a);
    expect(memory.compact?.text).toBe('SECOND');
    expect(memory.runs.map((r) => [r.card.title, r.inMemory])).toEqual([
      ['New', true],
      ['Across', true],
      ['Old', false],
    ]);
  });

  it('reads a long run in pieces that join up', async () => {
    const card = store.create({ title: 'Long', folder: a });
    const filler = 'x'.repeat(100_000);
    write(S1, [claim(claimed(card)), ...Array.from({ length: 60 }, (_, i) => ({ ...says(`step ${i}`), filler })), { type: 'other', filler: 'y'.repeat(3_000_000) }]);
    const [run] = (await readMemory(store, a)).runs;
    let all: string[] = [];
    let pages = 0;
    for (let before: number | null = null; ; pages++) {
      const page = await readMemoryRun(store, a, run.id, before);
      all = [...texts(page.entries), ...all];
      if (page.before === null) break;
      before = page.before;
    }
    expect(pages).toBeGreaterThan(1);
    expect(all).toEqual(Array.from({ length: 60 }, (_, i) => `step ${i}`));
  });

  it("shows Claude Code's memory files, but follows no links", async () => {
    write(S1, [says('x')]);
    const dir = path.join(path.dirname(fileOf(S1)), 'memory');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'user.md'), 'likes tea');
    fs.writeFileSync(path.join(dir, 'MEMORY.md'), '- index');
    fs.writeFileSync(path.join(dir, 'x.json'), '{}');
    fs.writeFileSync(path.join(home, 'secret.md'), 'secret');
    fs.symlinkSync(path.join(home, 'secret.md'), path.join(dir, 'link.md'));
    expect((await readMemory(store, a)).files.map((f) => f.name)).toEqual(['MEMORY.md', 'user.md']);
  });

  it('takes an excerpt of what counts, within its limit', async () => {
    const card = store.create({ title: 'Card', description: 'DESCRIPTION', folder: a });
    store.message(card.id, 'USER-WISH', 'user');
    write(S1, [says('FORGOTTEN'), compact('COMPACT'), claim(claimed(card)), ...Array.from({ length: 40 }, (_, i) => says(`say-${i} ${'z'.repeat(3_000)}`))]);
    const excerpt = (await memoryExcerpt(store, a))!;
    for (const part of ['COMPACT', 'DESCRIPTION', 'USER-WISH', 'say-39']) expect(excerpt.text).toContain(part);
    expect(excerpt.text).not.toContain('FORGOTTEN');
    expect(excerpt.text).not.toContain('say-0 ');
    expect(excerpt.text.length).toBeLessThanOrEqual(EXCERPT_LIMIT);
    expect(EXCERPT_TOKENS).toBe(EXCERPT_LIMIT / 4);
  });
});

class FakeClaude extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  prompt = '';
  constructor(readonly args: string[]) {
    super();
    this.stdin.on('data', (c) => (this.prompt += c));
  }
  kill() {
    this.exit(143);
    return true;
  }
  exit(code: number) {
    setImmediate(() => this.emit('close', code));
  }
  answer(result: string, is_error = false) {
    this.stdout.write(JSON.stringify({ type: 'result', result, is_error }));
    this.exit(is_error ? 1 : 0);
  }
}

describe('the summary', () => {
  async function serve() {
    const calls: FakeClaude[] = [];
    const server = await startServer(store, {
      port: 0,
      folderRunner: false,
      memory: { claudeBin: process.execPath, spawn: ((_: string, args: string[]) => (calls.push(new FakeClaude(args)), calls.at(-1))) as any },
    });
    const at = `http://127.0.0.1:${server.port}/api/projects/${(await (await fetch(`http://127.0.0.1:${server.port}/api/projects`)).json()).defaultId}/folders`;
    const get = async (id = a) => (await fetch(`${at}/${id}/memory`)).json();
    const summary = (method: string, id = a) => fetch(`${at}/${id}/memory/summary`, { method });
    return { server, calls, at, get, summary };
  }
  const file = () => path.join(store.paths.folderMemory, `${a}.json`);

  it('is written on request, kept, goes stale, and leaves the session alone', async () => {
    write(S1, [says('KIEFER')]);
    const before = fs.readFileSync(fileOf(S1));
    const { server, calls, get, summary } = await serve();
    try {
      expect((await get()).summary).toBeNull();
      expect(calls).toHaveLength(0);
      expect((await summary('POST')).status).toBe(202);
      await summary('POST');
      expect(calls).toHaveLength(1);
      expect((await get()).job.running).toBe(true);
      expect(calls[0].args).toContain('--no-session-persistence');
      expect(calls[0].args.join(' ')).not.toMatch(/--resume|--session-id/);
      expect(calls[0].args[calls[0].args.indexOf('--tools') + 1]).toBe('');
      await vi.waitFor(() => expect(calls[0].prompt).toContain('KIEFER'));
      calls[0].answer('## Decisions\nTea.');
      await vi.waitFor(async () => expect((await get()).summary).toMatchObject({ text: '## Decisions\nTea.', stale: false }));
      expect(fs.readFileSync(fileOf(S1)).equals(before)).toBe(true);
      expect((await get(b)).summary).toBeNull();

      write(S1, [{ type: 'mode' }]);
      expect((await get()).summary.stale).toBe(false);
      write(S1, [says('more')]);
      expect((await get()).summary.stale).toBe(true);

      store.updateFolder(a, { resetSession: true });
      expect(fs.existsSync(file())).toBe(false);
    } finally {
      await server.close();
    }
  });

  it('can be cancelled, reports a failure, and is dropped when the session was reset meanwhile', async () => {
    write(S1, [says('x')]);
    const { server, calls, get, summary } = await serve();
    try {
      await summary('POST');
      expect(await (await summary('DELETE')).json()).toEqual({ stopped: true });
      await vi.waitFor(async () => expect((await get()).job).toEqual({ running: false, error: null }));

      await summary('POST');
      calls[1].answer('Credit balance is too low', true);
      await vi.waitFor(async () => expect((await get()).job.error).toBe('Credit balance is too low'));

      await summary('POST');
      store.updateFolder(a, { sessionId: S3 });
      calls[2].answer('late');
      await vi.waitFor(async () => expect((await get()).job.running).toBe(false));
      expect(fs.existsSync(file())).toBe(false);
      expect((await summary('POST')).status).toBe(409);
    } finally {
      await server.close();
    }
  });

  it('goes with a deleted folder', () => {
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    fs.writeFileSync(file(), '{}');
    store.deleteFolder(a);
    expect(fs.existsSync(file())).toBe(false);
  });

  it('is refused to other computers', async () => {
    write(S1, [says('x')]);
    let remote = false;
    const create = http.createServer.bind(http);
    vi.spyOn(http, 'createServer').mockImplementation(((listener: http.RequestListener) =>
      create((req, res) => {
        if (remote) Object.defineProperty(req.socket, 'remoteAddress', { value: '192.168.1.5', configurable: true });
        return listener(req, res);
      })) as any);
    const { server, at, summary } = await serve();
    try {
      expect((await fetch(`${at}/${a}/memory/runs/0?before=x`)).status).toBe(400);
      remote = true;
      for (const url of [`${at}/${a}/memory`, `${at}/${a}/memory/runs/0`]) expect((await fetch(url)).status).toBe(403);
      expect((await summary('POST')).status).toBe(403);
      expect((await summary('DELETE')).status).toBe(403);
    } finally {
      await server.close();
    }
  });
});
