import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../src/core/store.ts';
import { normalizeFolders } from '../src/core/folder.ts';
import {
  SENSITIVE_RULES,
  catchesCommand,
  grantsFor,
  parseRule,
  rightsKey,
  ruleText,
  sessionPermissions,
  toRule,
} from '../src/core/permissions.ts';
import { pendingQuestion } from '../src/core/task.ts';
import { runHook, type PermissionOutput } from '../src/cli/commands/hook.ts';
import { nextCommand } from '../src/cli/commands/work.ts';
import { FolderRunner } from '../src/server/folder-runner.ts';
import { startServer, type ServerHandle } from '../src/server/server.ts';

const SESSION = '0f8fad5b-d9cb-469f-a165-70867728950e';
let root: string;
let store: Store;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-perm-'));
  store = Store.init(root);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

/** What Claude Code 2.1 sends along for `command`: one rule per part of it. */
const suggest = (...contents: string[]) => [
  { type: 'addRules', rules: contents.map((ruleContent) => ({ toolName: 'Bash', ruleContent })), behavior: 'allow', destination: 'localSettings' },
];

function claimed(folder: string | null, sid = SESSION) {
  const transcript = path.join(root, 's.jsonl');
  fs.writeFileSync(transcript, '{}\n');
  store.create({ title: 'card', column: 'implement', folder });
  store.session = { id: sid, transcript };
  const card = store.claimNext({ folder })!;
  store.session = null;
  return card;
}

/** Run the permission hook and click the option whose label matches. */
async function prompt(id: string, command: string, suggestions: unknown, pick: RegExp | string, sid = SESSION) {
  let seen: { label: string; description?: string; grant?: string }[] = [];
  const timer = setInterval(() => {
    const q = pendingQuestion(store.get(id)!);
    if (!q) return;
    clearInterval(timer);
    seen = q.options ?? [];
    const label = typeof pick === 'string' ? undefined : seen.find((o) => pick.test(o.label))?.label;
    store.message(id, label ?? String(pick), 'user', { answers: q.id, ...(label ? { choices: [label] } : {}) });
  }, 20);
  const out = (await runHook(
    store,
    'permission',
    { session_id: sid, tool_name: 'Bash', tool_input: { command }, permission_suggestions: suggestions },
    { timeoutMs: 5000 },
  )) as PermissionOutput;
  clearInterval(timer);
  return { decision: out.hookSpecificOutput.decision as any, options: seen };
}

describe('rules', () => {
  it('takes a typed command as that command with any arguments, and a rule as it is', () => {
    expect(toRule(' npm test ')).toBe('Bash(npm test *)');
    expect(toRule('git log *')).toBe('Bash(git log *)');
    expect(toRule('WebFetch(domain:example.com)')).toBe('WebFetch(domain:example.com)');
    expect(toRule('mcp__github')).toBe('mcp__github');
    expect(toRule('Bash')).toBe('Bash');
  });

  it('refuses chained commands and half-written rules', () => {
    for (const bad of ['npm test && rm -rf /', 'a; b', 'a | b', 'echo $(id)', 'a\nb', 'Bash(npm test', '', 7]) expect(toRule(bad)).toBeNull();
  });

  it('writes brackets the way Claude Code does, and reads them back', () => {
    const rule = { toolName: 'Bash', ruleContent: 'node -e "f(1)" \\x' };
    expect(ruleText(rule)).toBe('Bash(node -e "f\\(1\\)" \\\\x)');
    expect(parseRule(ruleText(rule))).toEqual(rule);
    expect(parseRule('Bash')).toEqual({ toolName: 'Bash' });
  });

  it('knows which rules would stop the board itself', () => {
    const cli = 'node /x/dist/cli.js';
    for (const r of ['Bash', 'Bash(*)', 'Bash(node *)', 'Bash(node:*)', 'Bash(node /x/*)']) expect(catchesCommand(r, cli)).toBe(true);
    for (const r of ['Bash(rm *)', 'Bash(nodemon *)', 'Bash(git push *)', 'WebFetch']) expect(catchesCommand(r, cli)).toBe(false);
  });
});

describe('folder rights: data', () => {
  it('loads older folders, asking for risky commands; an emptied list stays empty', () => {
    const [old] = normalizeFolders([{ id: 'a', name: 'A', ownSession: true, permissionMode: 'acceptEdits' }]);
    expect(old).toMatchObject({ permissionMode: 'acceptEdits', rules: { allow: [], ask: [...SENSITIVE_RULES], deny: [] }, sessionRules: [] });
    const [set] = normalizeFolders([{ id: 'a', name: 'A', rules: { allow: ['Bash', 'nonsense(', 5, 'Bash'], ask: [] }, sessionRules: 'x' }]);
    expect(set).toMatchObject({ rules: { allow: ['Bash'], ask: [], deny: [] }, sessionRules: [] });
  });

  it('adds, moves and removes rules, for one folder only', () => {
    const a = store.createFolder({ name: 'A', ownSession: true });
    const b = store.createFolder({ name: 'B', ownSession: true });
    store.updateFolder(a.id, { addRule: { list: 'allow', rule: 'Bash(git push *)' } });
    const now = store.findFolder('A')!;
    expect(now.rules.allow).toEqual(['Bash(git push *)']);
    expect(now.rules.ask).not.toContain('Bash(git push *)');
    expect(store.findFolder('B')).toEqual(b);
    store.updateFolder(a.id, { removeRule: { list: 'allow', rule: 'Bash(git push *)' } });
    expect(store.findFolder('A')!.rules.allow).toEqual([]);
    expect(() => store.updateFolder(a.id, { addRule: { list: 'allow', rule: 'rm' } })).toThrow(/not a permission rule/);
    expect(() => store.updateFolder(a.id, { addRule: { list: 'x' as any, rule: 'Bash' } })).toThrow(/Unknown list/);
  });

  it('drops what was allowed for the session when the session is reset or replaced', () => {
    const a = store.createFolder({ name: 'A', ownSession: true });
    const give = () => store.keepGrant('session', ['Bash(npm test *)'], { folder: null, session: SESSION });
    store.updateFolder(a.id, { sessionId: SESSION });
    give();
    expect(store.findFolder('A')!.sessionRules).toEqual(['Bash(npm test *)']);
    store.updateFolder(a.id, { name: 'A2' });
    expect(store.findFolder('A2')!.sessionRules).toHaveLength(1);
    store.updateFolder(a.id, { resetSession: true });
    expect(store.findFolder('A2')!.sessionRules).toEqual([]);
  });
});

describe('what a prompt offers', () => {
  const folder = { name: 'A', rules: { allow: [], ask: ['Bash(git push *)'], deny: ['Bash(rm *)'] } };

  it('offers similar and everything, for the session and the folder, spelled out', () => {
    const grants = grantsFor({ tool: 'Bash', suggestions: suggest('npm test *', 'touch a.txt') }, { root: '/p', folder });
    expect(grants.map((g) => [g.scope, g.rules.map(ruleText)])).toEqual([
      ['session', ['Bash(npm test *)', 'Bash(touch a.txt)']],
      ['session', ['Bash']],
      ['folder', ['Bash(npm test *)', 'Bash(touch a.txt)']],
      ['folder', ['Bash']],
    ]);
    expect(grants[0].description).toContain('npm test *  ·  touch a.txt');
    expect(grants[3].description).toContain('Not included: git push, rm');
  });

  it('offers nothing when an ask rule caused the prompt: no permission would silence it', () => {
    expect(grantsFor({ tool: 'Bash', suggestions: undefined }, { root: '/p', folder })).toEqual([]);
    expect(grantsFor({ tool: 'Bash', suggestions: [] }, { root: '/p', folder })).toEqual([]);
  });

  it('never passes on a suggested mode, and does not offer what it cannot show in full', () => {
    const mode = [{ type: 'setMode', mode: 'bypassPermissions', destination: 'session' }];
    expect(grantsFor({ tool: 'Bash', suggestions: mode }, { root: '/p', folder: null }).map((g) => g.rules.map(ruleText))).toEqual([['Bash']]);
    const long = suggest('x'.repeat(200) + ' *', 'y'.repeat(200) + ' *');
    expect(grantsFor({ tool: 'Bash', suggestions: long }, { root: '/p', folder: null }).map((g) => g.rules.map(ruleText))).toEqual([['Bash']]);
  });

  it('keeps file changes to the project', () => {
    const [g] = grantsFor({ tool: 'Write', suggestions: [{ type: 'setMode', mode: 'acceptEdits' }] }, { root: '/p', folder: null });
    expect(g.rules.map(ruleText)).toEqual(['Edit(//p/**)']);
    expect(g.label).toContain('all file changes in this project');
  });
});

describe('answering on the card', () => {
  it('once: allows this call and keeps nothing', async () => {
    const a = store.createFolder({ name: 'A', ownSession: true });
    const card = claimed(a.id);
    const { decision, options } = await prompt(card.id, 'npm test', suggest('npm test *'), /^Allow$/);
    expect(decision).toEqual({ behavior: 'allow' });
    expect(options.map((o) => o.grant ?? '-')).toEqual(['-', 'session', 'session', 'folder', 'folder', '-']);
    expect(store.findFolder('A')).toEqual(a);
  });

  it('session: counts at once, is remembered for the next run, and noted on the card', async () => {
    const a = store.createFolder({ name: 'A', ownSession: true });
    store.updateFolder(a.id, { sessionId: SESSION });
    const card = claimed(a.id);
    const { decision } = await prompt(card.id, 'npm test', suggest('npm test *'), /npm test.*for this session/);
    expect(decision).toEqual({
      behavior: 'allow',
      updatedPermissions: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm test *' }], behavior: 'allow', destination: 'session' }],
    });
    const f = store.findFolder('A')!;
    expect(f.sessionRules).toEqual(['Bash(npm test *)']);
    expect(f.rules.allow).toEqual([]);
    expect(store.get(card.id)!.activity.at(-1)!.text).toBe('You allowed for this session of folder A: npm test *');
  });

  it('session, for a worker in a terminal: Claude Code keeps it, and risky commands still ask', async () => {
    const card = claimed(null, 'term-1');
    const { decision, options } = await prompt(card.id, 'npm test', suggest('npm test *'), /all Bash.*session/, 'term-1');
    expect(options.some((o) => o.grant === 'folder')).toBe(false);
    expect(decision.updatedPermissions.map((u: any) => [u.behavior, u.destination])).toEqual([['allow', 'session'], ['ask', 'session']]);
    expect(decision.updatedPermissions[1].rules).toContainEqual({ toolName: 'Bash', ruleContent: 'git push *' });
    expect(fs.existsSync(store.paths.folders)).toBe(false);
  });

  it('folder: kept for that folder alone, and noted on the card', async () => {
    const a = store.createFolder({ name: 'A', ownSession: true });
    const b = store.createFolder({ name: 'B', ownSession: true });
    const card = claimed(a.id);
    const { decision } = await prompt(card.id, 'npm test', suggest('npm test *'), /^Always allow .*npm test/);
    expect(decision.updatedPermissions).toHaveLength(1);
    expect(store.findFolder('A')!.rules.allow).toEqual(['Bash(npm test *)']);
    expect(store.findFolder('B')).toEqual(b);
    expect(store.get(card.id)!.activity.at(-1)!.text).toBe('You allowed for folder A from now on: npm test *');
  });

  it('typed words never give a lasting permission', async () => {
    const a = store.createFolder({ name: 'A', ownSession: true });
    const card = claimed(a.id);
    const { decision } = await prompt(card.id, 'npm test', suggest('npm test *'), 'Always allow all Bash commands in this folder');
    expect(decision.behavior).toBe('deny');
    expect(store.findFolder('A')).toEqual(a);
  });

  it('a folder without its own session gets no folder choice', async () => {
    const a = store.createFolder({ name: 'A' });
    const card = claimed(a.id);
    const { options } = await prompt(card.id, 'npm test', suggest('npm test *'), /^Deny$/);
    expect(options.some((o) => o.grant === 'folder')).toBe(false);
  });
});

describe('handing the rights to the session', () => {
  class FakeChild extends EventEmitter {
    pid = 1;
    stderr = new PassThrough();
    kill() {
      queueMicrotask(() => this.emit('exit', null));
      return true;
    }
  }
  const calls: { args: string[]; env: Record<string, string>; child: FakeChild }[] = [];
  const spawn = ((_bin: string, args: string[], o: any) => {
    const child = new FakeChild();
    calls.push({ args, env: o.env, child });
    return child;
  }) as any;
  const settings = (i: number) => JSON.parse(calls[i].args[calls[i].args.indexOf('--settings') + 1]).permissions;
  let runner: FolderRunner;
  beforeEach(() => {
    calls.length = 0;
    const bin = path.join(root, 'claude');
    fs.writeFileSync(bin, '');
    runner = new FolderRunner(store, { claudeBin: bin, cli: 'node cli.js', spawn, pollMs: 60_000, retryMs: 60_000 });
  });
  afterEach(() => runner.close());

  it('starts each folder with its own rules only', () => {
    const a = store.createFolder({ name: 'A', ownSession: true });
    const b = store.createFolder({ name: 'B', ownSession: true });
    store.updateFolder(a.id, { addRule: { list: 'allow', rule: 'Bash(npm test *)' } });
    store.updateFolder(b.id, { addRule: { list: 'deny', rule: 'WebFetch' } });
    store.create({ title: 'a', column: 'implement', folder: a.id });
    store.create({ title: 'b', column: 'implement', folder: b.id });
    runner.start();
    expect(settings(0).allow).toEqual(['Bash(npm test *)']);
    expect(settings(0).deny).not.toContain('WebFetch');
    expect(settings(1).allow).toEqual([]);
    expect(settings(1).deny).toContain('WebFetch');
    expect(calls[0].args).not.toContain('bypassPermissions');
  });

  it('never lets a session edit the file its rights are in', () => {
    const f = store.createFolder({ name: 'A', ownSession: true });
    const p = sessionPermissions(f, '/p', '/p/.ticketrail/folders.json');
    expect(p.deny).toEqual(['Edit(//p/.ticketrail/folders.json)']);
    expect(p.ask).toContain('Edit(//p/.claude/settings.local.json)');
  });

  it('starts the session again when its rights changed, without calling that an error', async () => {
    const a = store.createFolder({ name: 'A', ownSession: true });
    store.create({ title: 'one', column: 'implement', folder: a.id });
    runner.start();
    vi.stubEnv('TICKETRAIL_FOLDER_SESSION', a.id);
    vi.stubEnv('TICKETRAIL_FOLDER_RIGHTS', calls[0].env.TICKETRAIL_FOLDER_RIGHTS);
    vi.stubEnv('CLAUDE_CODE_SESSION_ID', '');
    const next = async () => {
      const out: string[] = [];
      const spy = vi.spyOn(process.stdout, 'write').mockImplementation((c: any) => (out.push(String(c)), true));
      await nextCommand(store, { flags: { folder: a.id }, positional: [] } as any);
      spy.mockRestore();
      return JSON.parse(out.join('')).status;
    };
    store.updateFolder(a.id, { addRule: { list: 'deny', rule: 'Bash(curl *)' } });
    expect(await next()).toBe('none');
    calls[0].child.emit('exit', 0);
    expect(calls).toHaveLength(2);
    expect(settings(1).deny).toContain('Bash(curl *)');
    vi.stubEnv('TICKETRAIL_FOLDER_RIGHTS', calls[1].env.TICKETRAIL_FOLDER_RIGHTS);
    expect(calls[1].env.TICKETRAIL_FOLDER_RIGHTS).toBe(rightsKey(store.findFolder('A')!));
    expect(await next()).toBe('claimed');
  });
});

describe('who may change rights over HTTP', () => {
  let server: ServerHandle;
  let base: string;
  beforeEach(async () => {
    vi.stubEnv('TICKETRAIL_HOME', path.join(root, 'home'));
    server = await startServer(store, { port: 0, folderRunner: false, chat: { claudeBin: '/nonexistent' } });
    base = `http://127.0.0.1:${server.port}`;
  });
  afterEach(() => server.close());
  const send = async (method: string, p: string, body: unknown, browser: boolean) => {
    const pid = (await (await fetch(`${base}/api/projects`)).json()).defaultId;
    const res = await fetch(`${base}/api/projects/${pid}${p}`, {
      method,
      headers: { 'content-type': 'application/json', ...(browser ? { origin: base } : {}) },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };

  it('changes rules from the browser, not from a script', async () => {
    const a = store.createFolder({ name: 'A', ownSession: true });
    const change = { addRule: { list: 'allow', rule: 'npm test' } };
    expect((await send('PATCH', `/folders/${a.id}`, change, false)).status).toBe(403);
    expect((await send('PATCH', `/folders/${a.id}`, { removeRule: { list: 'ask', rule: 'Bash(rm *)' } }, false)).status).toBe(403);
    expect(store.findFolder('A')).toEqual(a);
    expect((await send('PATCH', `/folders/${a.id}`, change, true)).body.rules.allow).toEqual(['Bash(npm test *)']);
    expect((await send('PATCH', `/folders/${a.id}`, { addRule: { list: 'allow', rule: 'a && b' } }, true)).status).toBe(400);
    expect((await send('PATCH', `/folders/${a.id}`, { addRule: { list: 'deny', rule: 'Bash' } }, true)).status).toBe(400);
  });

  it('takes a lasting answer on a card only from the browser; once works from anywhere', async () => {
    const card = store.create({ title: 'c', column: 'in-progress' });
    const { message } = store.ask(card.id, 'Permission?', { options: ['Allow', { label: 'Always', grant: 'folder' }] });
    const answer = (choice: string) => ({ text: choice, choices: [choice], answers: message.id });
    expect((await send('POST', `/tasks/${card.id}/messages`, answer('Always'), false)).status).toBe(403);
    expect(pendingQuestion(store.get(card.id)!)).toBeTruthy();
    expect((await send('POST', `/tasks/${card.id}/messages`, answer('Allow'), false)).status).toBe(201);
  });
});
