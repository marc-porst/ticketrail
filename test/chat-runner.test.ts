import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../src/core/store.ts';
import { openOffer, unansweredMessages } from '../src/core/task.ts';
import { BoardChat } from '../src/core/board-chat.ts';
import { createContext } from '../src/core/context.ts';
import { BOARD_CHAT, ChatRunner, type ChatRunnerOptions } from '../src/server/chat-runner.ts';
import { startServer } from '../src/server/server.ts';
import { nextCommand } from '../src/cli/commands/work.ts';

let root: string;
let home: string;
let store: Store;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-chat-'));
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-chat-home-'));
  vi.stubEnv('TICKETRAIL_HOME', home);
  vi.stubEnv('CLAUDE_CONFIG_DIR', path.join(home, 'claude'));
  store = Store.init(root);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  for (const dir of [root, home]) fs.rmSync(dir, { recursive: true, force: true });
});

/** A claude that does nothing until the test says what it answers. */
class FakeClaude extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  prompt = '';
  killed = false;
  constructor(readonly args: string[]) {
    super();
    this.stdin.on('data', (c) => (this.prompt += c));
  }
  kill() {
    this.killed = true;
    this.exit(143);
    return true;
  }
  say(record: unknown) {
    this.stdout.write(JSON.stringify(record) + '\n');
  }
  exit(code: number) {
    setImmediate(() => {
      this.emit('exit', code);
      this.emit('close', code);
    });
  }
  answer(reply: string, next = 'none') {
    this.say({ type: 'result', subtype: 'success', is_error: false, structured_output: { reply, next } });
    this.exit(0);
  }
}

const settle = () => new Promise((r) => setTimeout(r, 30));

function setup(options: ChatRunnerOptions = {}) {
  const calls: FakeClaude[] = [];
  const runner = new ChatRunner(store, {
    claudeBin: process.execPath, // any file that exists
    spawn: ((_bin: string, args: string[]) => {
      const child = new FakeClaude(args);
      calls.push(child);
      return child;
    }) as any,
    ...options,
  });
  return { runner, calls };
}

/** Make Claude Code "still have" a session. */
function keepTranscript(id: string) {
  const dir = path.join(home, 'claude', 'projects', 'p');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${id}.jsonl`), '{}\n');
}

describe('chat answers', () => {
  it('answers without moving the card, with tools that can only read', async () => {
    const card = store.create({ title: 'CSV export', description: 'Export the board' });
    store.message(card.id, 'Is this hard?', 'user');
    const { runner, calls } = setup();
    expect(runner.ask(card.id)).toBe(true);
    expect(runner.states()).toEqual([{ task: card.id, status: 'thinking', detail: null, error: null }]);
    await settle();
    const [run] = calls;
    expect(run.args[run.args.indexOf('--tools') + 1]).toBe('Read,Grep,Glob');
    expect(run.args).toContain('--strict-mcp-config');
    expect(run.args[run.args.indexOf('--permission-mode') + 1]).toBe('dontAsk');
    expect(run.prompt).toContain('CSV export');
    expect(run.prompt).toContain('[User] Is this hard?');

    run.say({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: path.join(root, 'src/a.ts') } }] } });
    await settle();
    expect(runner.states()[0].detail).toBe('Reading src/a.ts');
    run.answer('No, one function.');
    await settle();

    const after = store.get(card.id)!;
    expect(after.column).toBe('backlog');
    expect(after.messages.at(-1)).toMatchObject({ role: 'claude', text: 'No, one function.', chat: true });
    expect(after.messages.at(-1)!.needsAnswer).toBeUndefined();
    expect(runner.states()).toEqual([]);
  });

  it('continues the same session and tells it only what is new', async () => {
    const card = store.create({ title: 'CSV export', description: 'Export the board' });
    store.message(card.id, 'first question', 'user');
    const { runner, calls } = setup();
    runner.ask(card.id);
    await settle();
    calls[0].answer('first answer');
    await settle();
    const id = store.get(card.id)!.chatSession!.id;
    keepTranscript(id);

    store.message(card.id, 'second question', 'user');
    runner.ask(card.id);
    await settle();
    expect(calls[1].args.slice(1, 3)).toEqual(['--resume', id]);
    expect(calls[1].prompt).toContain('second question');
    expect(calls[1].prompt).not.toContain('first question');
    expect(calls[1].prompt).not.toContain('Export the board');
    calls[1].answer('second answer');
    await settle();

    store.patch(card.id, { description: 'Export as CSV' });
    store.message(card.id, 'third question', 'user');
    runner.ask(card.id);
    await settle();
    expect(calls[2].prompt).toContain('The card has changed');
    expect(calls[2].prompt).toContain('Export as CSV');
    calls[2].answer('ok');
    await settle();
  });

  it('starts over from the whole thread when the session is gone', async () => {
    const card = store.create({ title: 'x' });
    store.message(card.id, 'first question', 'user');
    const { runner, calls } = setup();
    runner.ask(card.id);
    await settle();
    calls[0].answer('first answer');
    await settle();
    store.message(card.id, 'second question', 'user');
    runner.ask(card.id);
    await settle();
    expect(calls[1].args[1]).toBe('--session-id');
    expect(calls[1].prompt).toContain('first question');
    expect(calls[1].prompt).toContain('[You] first answer');
    calls[1].answer('ok');
    await settle();
  });

  it('answers messages sent meanwhile together in the next run', async () => {
    const card = store.create({ title: 'x' });
    store.message(card.id, 'one', 'user');
    const { runner, calls } = setup();
    runner.ask(card.id);
    store.message(card.id, 'two', 'user');
    runner.ask(card.id);
    store.message(card.id, 'three', 'user');
    runner.ask(card.id);
    expect(calls).toHaveLength(1);
    calls[0].answer('to one');
    await settle();
    expect(calls).toHaveLength(2);
    expect(calls[1].prompt).toContain('two');
    expect(calls[1].prompt).toContain('three');
    calls[1].answer('to both');
    await settle();
    expect(calls).toHaveLength(2);
    expect(store.get(card.id)!.messages.filter((m) => m.chat)).toHaveLength(2);
  });

  it('writes at most two answers at once', async () => {
    const cards = ['a', 'b', 'c'].map((title) => store.create({ title }));
    const { runner, calls } = setup();
    for (const c of cards) {
      store.message(c.id, 'hi', 'user');
      runner.ask(c.id);
    }
    expect(calls).toHaveLength(2);
    expect(runner.states().find((s) => s.task === cards[2].id)?.status).toBe('queued');
    calls[0].answer('hello');
    await settle();
    expect(calls).toHaveLength(3);
    await runner.close();
  });

  it('stops without an answer, and keeps the message', async () => {
    const card = store.create({ title: 'x' });
    store.message(card.id, 'hi', 'user');
    const { runner, calls } = setup();
    runner.ask(card.id);
    expect(runner.stop(card.id)).toBe(true);
    await settle();
    expect(calls[0].killed).toBe(true);
    expect(runner.states()).toEqual([]);
    expect(store.get(card.id)!.messages).toHaveLength(1);
  });

  it('shows why an answer failed, and can try again', async () => {
    const card = store.create({ title: 'x' });
    store.message(card.id, 'hi', 'user');
    const { runner, calls } = setup();
    runner.ask(card.id);
    calls[0].stderr.write('Not logged in\n');
    await settle();
    calls[0].exit(1);
    await settle();
    expect(runner.states()).toEqual([{ task: card.id, status: 'error', detail: null, error: 'Not logged in' }]);
    expect(runner.ask(card.id)).toBe(true);
    calls[1].answer('hello');
    await settle();
    expect(runner.states()).toEqual([]);
  });

  it('gives up after the time limit, and says when claude is missing', async () => {
    const card = store.create({ title: 'x' });
    store.message(card.id, 'hi', 'user');
    const slow = setup({ timeoutMs: 10 });
    slow.runner.ask(card.id);
    await new Promise((r) => setTimeout(r, 80));
    expect(slow.runner.states()[0]).toMatchObject({ status: 'error', error: expect.stringMatching(/too long/) });

    const none = setup({ claudeBin: '/nonexistent/claude' });
    none.runner.ask(card.id);
    expect(none.runner.states()[0]).toMatchObject({ status: 'error', error: expect.stringMatching(/not found/) });
  });

  it('leaves a card alone that is being worked, waits on a question, or has replies switched off', () => {
    const { runner, calls } = setup();
    const working = store.create({ title: 'w', column: 'implement' });
    store.claimNext();
    store.message(working.id, 'note', 'user');
    expect(runner.ask(working.id)).toBe(false);

    const asked = store.create({ title: 'q' });
    store.message(asked.id, 'hello', 'user');
    store.ask(asked.id, 'Which one?');
    expect(runner.ask(asked.id)).toBe(false);

    const off = store.create({ title: 'off' });
    store.message(off.id, 'note', 'user');
    store.updateSettings({ chatReplies: false });
    expect(runner.ask(off.id)).toBe(false);
    expect(calls).toHaveLength(0);
  });
});

describe('a chat left alone for long', () => {
  /** One answer in a conversation of this size, given this long ago. */
  async function answered(tokens: number, minutes: number) {
    const card = store.create({ title: 'x' });
    store.message(card.id, 'first question', 'user');
    const { runner, calls } = setup();
    runner.ask(card.id);
    await settle();
    // a subagent's own turn says nothing about the conversation
    calls[0].say({ type: 'assistant', message: { content: [], usage: { input_tokens: 5, cache_read_input_tokens: tokens - 10, output_tokens: 5 } } });
    calls[0].say({ type: 'assistant', parent_tool_use_id: 'x', message: { content: [], usage: { input_tokens: 999_999 } } });
    calls[0].answer('first answer');
    await settle();
    const session = store.get(card.id)!.chatSession!;
    expect(session.tokens).toBe(tokens);
    keepTranscript(session.id);
    store.update(card.id, (t) => void (t.chatSession!.at = new Date(Date.now() - minutes * 60_000).toISOString()));
    store.message(card.id, 'second question', 'user');
    runner.ask(card.id);
    await settle();
    await runner.close();
    return calls[1];
  }

  it('starts anew from the thread once its cache is gone and it is long', async () => {
    const next = await answered(60_000, 61);
    expect(next.args[1]).toBe('--session-id');
    expect(next.prompt).toContain('first question');
    expect(next.prompt).toContain('[You] first answer');
    expect(next.prompt).toContain('You are Claude');
  });

  it('goes on when it is short, or the pause was', async () => {
    expect((await answered(20_000, 600)).args[1]).toBe('--resume');
    expect((await answered(60_000, 50)).args[1]).toBe('--resume');
  });
});

describe('chat offers', () => {
  it('offers without blocking the card, and starts on a click', () => {
    const card = store.create({ title: 'x' });
    store.message(card.id, 'Can it do CSV?', 'user');
    const offered = store.chatReply(card.id, { text: 'Yes. Shall I?', offer: true });
    expect(offered.column).toBe('backlog');
    expect(openOffer(offered)?.text).toBe('Yes. Shall I?');
    const started = store.startFromChat(card.id, 'plan');
    expect(started.column).toBe('plan');
    expect(started.messages.at(-1)!.offerTaken).toBe('plan');
    expect(started.activity.at(-1)!.text).toBe('Moved to Plan from the chat.');
    expect(() => store.startFromChat(card.id, 'implement')).toThrow(/not open/);
  });

  it('takes a typed go-ahead only after an offer', () => {
    const card = store.create({ title: 'x' });
    store.message(card.id, 'build it', 'user');
    const first = store.chatReply(card.id, { text: 'Shall I?', start: 'implement' });
    expect(first.column).toBe('backlog');
    expect(openOffer(first)).not.toBeNull();
    store.message(card.id, 'yes', 'user');
    const second = store.chatReply(card.id, { text: 'On its way.', start: 'implement' });
    expect(second.column).toBe('implement');
    expect(second.messages.at(-1)!.offer).toBeUndefined();
  });

  it('never moves a card a worker has taken, and drops an offer a later run overtook', async () => {
    const card = store.create({ title: 'x' });
    store.chatReply(card.id, { text: 'Shall I?', offer: true });
    await settle();
    store.move(card.id, 'implement');
    store.claimNext();
    expect(() => store.startFromChat(card.id, 'plan')).toThrow(/already working/);
    expect(store.chatReply(card.id, { text: 'ok', start: 'plan' }).column).toBe('in-progress');
    store.finish(card.id, 'done');
    expect(() => store.startFromChat(card.id, 'implement')).toThrow(/not open/);
  });

  it('never offers to implement a card that must not change code', () => {
    const card = store.create({ title: 'x', type: 'investigation' });
    store.chatReply(card.id, { text: 'Shall I?', offer: true });
    expect(() => store.startFromChat(card.id, 'implement')).toThrow(/never write code/);
    expect(store.chatReply(card.id, { text: 'Hm', start: 'implement' }).column).toBe('backlog');
    expect(store.startFromChat(card.id, 'plan').column).toBe('plan');
    const question = store.create({ title: 'q', type: 'question' });
    expect(openOffer(store.chatReply(question.id, { text: 'A', offer: true }))).toBeNull();
  });

  it('does not count answers to questions as waiting for a chat reply', () => {
    const card = store.create({ title: 'x' });
    store.ask(card.id, 'Which?');
    expect(unansweredMessages(store.message(card.id, 'this one', 'user').task)).toEqual([]);
    expect(unansweredMessages(store.message(card.id, 'and also', 'user').task)).toHaveLength(1);
  });
});

it('tells the worker that chat messages after the plan come first', async () => {
  vi.stubEnv('CLAUDE_CODE_SESSION_ID', '');
  const card = store.create({ title: 'x' });
  store.savePlan(card.id, 'the plan');
  await settle();
  store.message(card.id, 'use tabs instead', 'user');
  store.move(card.id, 'implement');
  const out: string[] = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: any) => (out.push(String(chunk)), true));
  await nextCommand(store, { flags: {}, positional: [] } as any);
  vi.restoreAllMocks();
  expect(JSON.parse(out.join('')).guidance).toMatch(/1 chat message\(s\) since the last plan.*messages win/);
});

it('answers over HTTP, and starts from the button', async () => {
  const calls: FakeClaude[] = [];
  const card = store.create({ title: 'x' });
  const server = await startServer(store, {
    port: 0,
    chat: { claudeBin: process.execPath, spawn: ((_b: string, args: string[]) => (calls.push(new FakeClaude(args)), calls.at(-1))) as any },
  });
  const post = (p: string, body: unknown = {}) =>
    fetch(`http://127.0.0.1:${server.port}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  try {
    const board = await (await fetch(`http://127.0.0.1:${server.port}/api/board`)).json();
    expect(board).toMatchObject({ chatReplies: true, chatLocal: true, chat: [] });
    const base = `/api/projects/${board.project.id}/tasks/${card.id}`;
    expect((await post(`${base}/messages`, { text: 'hi' })).status).toBe(201);
    expect(calls).toHaveLength(1);
    calls[0].answer('Shall I?', 'offer');
    await settle();
    expect((await post(`${base}/chat/start`, { mode: 'done' })).status).toBe(400);
    expect((await (await post(`${base}/chat/start`, { mode: 'implement' })).json()).column).toBe('implement');
    expect((await post(`${base}/chat/start`, { mode: 'plan' })).status).toBe(409);
  } finally {
    await server.close();
  }
});

describe('the board chat', () => {
  const suggest = (child: FakeClaude, reply: string, cards: unknown[] = []) => {
    child.say({ type: 'result', subtype: 'success', is_error: false, structured_output: { reply, cards } });
    child.exit(0);
  };

  it('knows the cards, answers without touching them, and carries on in one session', async () => {
    const card = store.create({ title: 'CSV export', description: 'Export the board', column: 'implement' });
    const before = JSON.stringify(store.get(card.id));
    const chat = new BoardChat(store);
    chat.say('What is open?');
    const onBoardReply = vi.fn();
    const { runner, calls } = setup({ onBoardReply });
    expect(runner.ask(BOARD_CHAT)).toBe(true);
    expect(runner.states()).toMatchObject([{ task: 'board', status: 'thinking' }]);
    await settle();
    expect(calls[0].args[calls[0].args.indexOf('--tools') + 1]).toBe('Read,Grep,Glob');
    expect(calls[0].prompt).toContain('CSV export');
    expect(calls[0].prompt).toContain('What is open?');
    suggest(calls[0], 'Only #2.');
    await settle();
    expect(onBoardReply).toHaveBeenCalledOnce();
    expect(chat.read().messages.map((m) => [m.role, m.text])).toEqual([['user', 'What is open?'], ['claude', 'Only #2.']]);
    expect(JSON.stringify(store.get(card.id))).toBe(before);

    const session = chat.read().session!.id;
    keepTranscript(session);
    chat.say('And after that?');
    runner.ask(BOARD_CHAT);
    await settle();
    expect(calls[1].args).toContain('--resume');
    expect(calls[1].args).toContain(session);
    expect(calls[1].prompt).toContain('And after that?');
    expect(calls[1].prompt).not.toContain('CSV export');
    await runner.close();
  });

  describe('once it knows the board', () => {
    const usage = (n: number) => ({ type: 'assistant', message: { content: [], usage: { input_tokens: n } } });

    /** Ask, look at the prompt, and answer. */
    async function turn(s: ReturnType<typeof setup>, tokens = 1000) {
      new BoardChat(store).say('Well?');
      s.runner.ask(BOARD_CHAT);
      await settle();
      const call = s.calls.at(-1)!;
      call.say(usage(tokens));
      suggest(call, 'Hm.');
      await settle();
      keepTranscript(new BoardChat(store).read().session!.id);
      return call.prompt;
    }
    const filler = () => Array.from({ length: 8 }, (_, i) => store.create({ title: `Filler ${i}`, description: `quiet ${i} `.repeat(40) }));

    it('names finished cards, and shows the open ones', async () => {
      const done = store.create({ title: 'Old work', description: 'LONG-GONE' });
      store.finish(done.id, 'OLD-RESULT');
      store.create({ title: 'Open work', description: 'STILL-OPEN' });
      const prompt = await turn(setup());
      expect(prompt).toContain(`Old work (id ${done.id}`);
      expect(prompt).not.toMatch(/LONG-GONE|OLD-RESULT/);
      expect(prompt).toContain('STILL-OPEN');
    });

    it('is told only the cards that changed, are new or are gone', async () => {
      const [edited, moved, deleted] = filler();
      const s = setup();
      const all = await turn(s);
      expect(all).toContain('Filler 7');

      store.patch(edited.id, { description: 'NEW-WORDS' });
      store.move(moved.id, 'implement');
      store.finish(moved.id, 'BUILT-IT');
      store.deleteTask(deleted.id);
      const added = store.create({ title: 'Brand new', description: 'x', column: 'plan' });
      const some = await turn(s);
      expect(some).toContain('This is all that is different');
      expect(some).toContain('NEW-WORDS');
      expect(some).toMatch(/## Done\nNew here or changed:\n- #\d+ Filler 1 [^]*BUILT-IT/);
      expect(some).toMatch(new RegExp(`## Plan\\nNow holds, top first: #${added.number}\\n`));
      expect(some).toContain(`Deleted or archived: #${deleted.number}`);
      expect(some).not.toMatch(/Filler [3-7]/);
      expect(some.length).toBeLessThan(all.length / 2);

      // and it remembers that too
      expect(await turn(s)).not.toMatch(/has changed|NEW-WORDS/);
    });

    it('hears a new order, and changed context files', async () => {
      const cards = filler().slice(0, 3);
      for (const c of cards) store.move(c.id, 'implement');
      const s = setup();
      await turn(s);
      store.move(cards[0].id, 'implement', null, store.column('implement')[0].order);
      const [a, b, c] = store.column('implement').map((t) => `#${t.number}`);
      expect(a).toBe(`#${cards[0].number}`);
      createContext(store, 'project', { name: 'style.md', raw: 'USE-TABS' });
      const prompt = await turn(s);
      expect(prompt).toContain('USE-TABS');
      expect(prompt).toContain(`Now holds, top first: ${a}, ${b}, ${c}`);
      expect(prompt).not.toContain('quiet 5');
    });

    it('is told all of it again when Claude Code compacted the conversation', async () => {
      const [card] = filler();
      const s = setup();
      await turn(s, 200_000);
      await turn(s, 40_000);
      store.patch(card.id, { description: 'NEW-WORDS' });
      const prompt = await turn(s, 50_000);
      expect(prompt).toContain('It now reads');
      expect(prompt).toContain('Filler 7');
    });
  });

  it('creates a suggested card only on request, and only once', async () => {
    const chat = new BoardChat(store);
    chat.say('We need a dark mode');
    const { runner, calls } = setup();
    runner.ask(BOARD_CHAT);
    const count = store.list().length;
    suggest(calls[0], 'Good idea.', [{ title: 'Dark mode', description: 'Add it', type: 'feature', created: 'x' }, { title: ' ' }]);
    await settle();
    const answer = chat.read().messages[1];
    expect(answer.cards).toEqual([{ title: 'Dark mode', description: 'Add it', type: 'feature', created: null }]);
    expect(store.list()).toHaveLength(count);

    const made = chat.createCard(answer.id, 0);
    expect(made).toMatchObject({ title: 'Dark mode', description: 'Add it', type: 'feature', column: 'backlog' });
    expect(chat.createCard(answer.id, 0).id).toBe(made.id);
    expect(store.list()).toHaveLength(count + 1);
    expect(() => chat.createCard(answer.id, 7)).toThrow(/gone/);
  });

  it('answers a message sent right after stopping', async () => {
    const chat = new BoardChat(store);
    chat.say('One');
    const { runner, calls } = setup();
    runner.ask(BOARD_CHAT);
    runner.stop(BOARD_CHAT);
    chat.say('Two');
    runner.ask(BOARD_CHAT);
    await settle();
    expect(calls).toHaveLength(2);
    expect(calls[1].prompt).toContain('Two');
    await runner.close();
  });

  it('works over the API, and starting over stops Claude and empties it', async () => {
    const calls: FakeClaude[] = [];
    const server = await startServer(store, {
      port: 0,
      folderRunner: false,
      chat: { claudeBin: process.execPath, spawn: ((_b: string, args: string[]) => (calls.push(new FakeClaude(args)), calls.at(-1))) as any },
    });
    try {
      const { projects } = (await (await fetch(`${server.url}/api/projects`)).json()) as any;
      const base = `${server.url}/api/projects/${projects[0].id}`;
      const post = (p: string, body: unknown) =>
        fetch(`${base}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      expect((await post('/chat/messages', { text: ' ' })).status).toBe(400);
      expect((await post('/chat/messages', { text: 'We need a dark mode' })).status).toBe(201);
      await settle();
      suggest(calls[0], 'Good idea.', [{ title: 'Dark mode', description: 'Add it' }]);
      await settle();
      const { boardChat } = (await (await fetch(`${base}/board`)).json()) as any;
      expect(boardChat).toHaveLength(2);
      const made = await post('/chat/cards', { message: boardChat[1].id, index: 0 });
      expect(made.status).toBe(201);
      expect(((await made.json()) as any).title).toBe('Dark mode');

      await post('/chat/messages', { text: 'More?' });
      await settle();
      expect((await fetch(`${base}/chat`, { method: 'DELETE' })).status).toBe(200);
      await settle();
      expect(calls[1].killed).toBe(true);
      expect(((await (await fetch(`${base}/board`)).json()) as any).boardChat).toEqual([]);

      store.updateSettings({ chatReplies: false });
      expect((await post('/chat/messages', { text: 'Hi' })).status).toBe(409);
    } finally {
      await server.close();
    }
  });
});
