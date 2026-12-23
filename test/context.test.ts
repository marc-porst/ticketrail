import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../src/core/store.ts';
import {
  appendContext,
  changeContext,
  CONTEXT_TEXT_LIMIT,
  contextText,
  createContext,
  deleteContext,
  listContext,
  readContext,
  writeContext,
} from '../src/core/context.ts';
import { textForClaude, withoutHints } from '../src/core/context-rules.ts';
import { CONTEXT_TEMPLATES } from '../src/core/context-templates.ts';
import { createAgent } from '../src/core/agents.ts';
import { sessionPermissions } from '../src/core/permissions.ts';
import { settleAction } from '../src/core/chat-actions.ts';
import { BoardChat } from '../src/core/board-chat.ts';
import { nextCommand } from '../src/cli/commands/work.ts';
import { startServer, type ServerHandle } from '../src/server/server.ts';

let root: string;
let store: Store;

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pk-context-')));
  vi.stubEnv('TICKETRAIL_HOME', path.join(root, 'home'));
  vi.stubEnv('TICKETRAIL_FOLDER_SESSION', undefined);
  vi.stubEnv('TICKETRAIL_FOLDER_RIGHTS', undefined);
  vi.stubEnv('CLAUDE_CODE_SESSION_ID', '');
  store = Store.init(root);
  store.saveConfig({ ...store.config(), hooks: false } as any);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

const at = (...parts: string[]) => path.join(root, ...parts);
const status = (fn: () => unknown): number | string => {
  try {
    fn();
    return 'ok';
  } catch (err) {
    return (err as { status?: number }).status ?? String(err);
  }
};

describe('hints in a template', () => {
  it('reach nobody while the template is empty', () => {
    for (const t of CONTEXT_TEMPLATES) {
      expect(textForClaude(t.raw), t.id).toBe('');
      expect(withoutHints(t.raw), t.id).toMatch(/^# .+\n[\s\S]*\n## /);
      expect(withoutHints(t.raw), t.id).not.toContain('<!--');
    }
  });

  it('are all that goes: the user\'s own text is never touched', () => {
    for (const own of [
      '# Only a heading',
      '<!-- a note -->\n# A\n\n\n# B',
      '```\n<!-- Hint: in code -->\n```\n',
      '# A\n<!-- Hint: never closed\ntext',
      'inline <!-- Hint: x --> stays',
    ]) {
      expect(textForClaude(own)).toBe(own);
    }
    expect(textForClaude('# A\n<!-- Hint: x\ny --> mine\n## Plain')).toBe('# A\nmine\n## Plain');
    // a heading stays for what is below it, and one without a hint is text of its own
    expect(textForClaude('# A\n<!-- Hint: x -->\n\n## B\n<!-- Hint: y -->\n\n## Always use tabs')).toBe('# A\n\n## Always use tabs');
    expect(textForClaude('# A\n<!-- Hint: x -->\n```\n# not a heading\n```')).toBe('# A\n```\n# not a heading\n```');
  });
});

describe('context files', () => {
  it('keeps each file in its place', () => {
    const a = store.createFolder({ name: 'A' });
    createContext(store, 'project', { name: 'CLAUDE.md', raw: '# Root' });
    createContext(store, 'project', { name: 'Stil für Texte', raw: '# Style' });
    createContext(store, a.id, { name: 'CLAUDE.md', raw: '# A' });
    expect(fs.readFileSync(at('CLAUDE.md'), 'utf8')).toBe('# Root');
    expect(fs.existsSync(at('.ticketrail/context/project/Stil für Texte.md'))).toBe(true);
    expect(fs.existsSync(at('.ticketrail/context/folders', a.id, 'CLAUDE.md'))).toBe(true);
    const all = listContext(store);
    expect(all.project.map((f) => [f.name, f.builtIn, f.about])).toEqual([['CLAUDE.md', true, 'Root'], ['Stil für Texte.md', false, 'Style']]);
    expect(all.folders[a.id].map((f) => [f.name, f.builtIn])).toEqual([['CLAUDE.md', false]]);
  });

  it('never overwrites when creating, whatever the case of the name', () => {
    fs.writeFileSync(at('CLAUDE.md'), 'mine');
    expect(status(() => createContext(store, 'project', { name: 'claude.md' }))).toBe(409);
    expect(fs.readFileSync(at('CLAUDE.md'), 'utf8')).toBe('mine');
    createContext(store, 'project', { name: 'Style.md', raw: 'x' });
    expect(status(() => createContext(store, 'project', { name: 'STYLE.md' }))).toBe(409);
  });

  it('edits .claude/CLAUDE.md when that is the only one', () => {
    fs.mkdirSync(at('.claude'), { recursive: true });
    fs.writeFileSync(at('.claude/CLAUDE.md'), 'inner');
    const doc = readContext(store, 'project', 'CLAUDE.md');
    expect(doc.path).toBe('.claude/CLAUDE.md');
    writeContext(store, 'project', 'CLAUDE.md', 'new', doc.version);
    expect(fs.readFileSync(at('.claude/CLAUDE.md'), 'utf8')).toBe('new');
    expect(fs.existsSync(at('CLAUDE.md'))).toBe(false);
  });

  it('refuses to save over a change it has not seen', () => {
    const doc = createContext(store, 'project', { name: 'a.md', raw: 'one' });
    fs.writeFileSync(at(doc.path), 'two');
    expect(status(() => writeContext(store, 'project', 'a.md', 'three', doc.version))).toBe(409);
    expect(status(() => writeContext(store, 'project', 'a.md', 'three'))).toBe(409);
    expect(writeContext(store, 'project', 'a.md', 'three', doc.version, true).raw).toBe('three');
    expect(status(() => writeContext(store, 'project', 'a.md', 'x'.repeat(300_000), undefined, true))).toBe(413);
  });

  it('appends after what is there, with a blank line in between', () => {
    for (const [before, after] of [
      ['', 'new\n'],
      ['old', 'old\n\nnew\n'],
      ['old\n', 'old\n\nnew\n'],
      ['old\n\n', 'old\n\nnew\n'],
      ['old\r\n\r\n', 'old\r\n\r\nnew\n'],
    ]) {
      const { path: file } = createContext(store, 'project', { name: 'a.md', raw: before });
      expect(appendContext(store, 'project', 'A.md', '\n new \n\n').raw, JSON.stringify(before)).toBe(after);
      expect(fs.readFileSync(at(file), 'utf8')).toBe(after);
      deleteContext(store, 'project', 'a.md');
    }
  });

  it('appends without losing a byte, a change made meanwhile, or the setting', () => {
    const doc = createContext(store, 'project', { name: 'a.md', raw: 'one' });
    changeContext(store, 'project', 'a.md', { mode: 'on-demand' });
    const odd = Buffer.from([0x6f, 0xff, 0xfe, 0x0a]); // not valid UTF-8
    fs.writeFileSync(at(doc.path), odd);
    expect(appendContext(store, 'project', 'a.md', 'two').mode).toBe('on-demand');
    expect(fs.readFileSync(at(doc.path))).toEqual(Buffer.concat([odd, Buffer.from('\ntwo\n')]));
  });

  it('appends to a file that is there, and only what fits', () => {
    expect(status(() => appendContext(store, 'project', 'none.md', 'x'))).toBe(404);
    const doc = createContext(store, 'project', { name: 'a.md', raw: 'x'.repeat(200_000) });
    expect(status(() => appendContext(store, 'project', 'a.md', 'y'.repeat(100_000)))).toBe(413);
    expect(status(() => appendContext(store, 'project', 'a.md', ' \n'))).toBe(400);
    expect(status(() => appendContext(store, 'project', 'a.md', undefined))).toBe(400);
    expect(fs.statSync(at(doc.path)).size).toBe(200_000);
    fs.writeFileSync(at('AGENTS.md'), 'linked');
    fs.symlinkSync(at('AGENTS.md'), path.join(path.dirname(at(doc.path)), 'link.md'));
    expect(status(() => appendContext(store, 'project', 'link.md', 'x'))).toBe(403);
    expect(fs.readFileSync(at('AGENTS.md'), 'utf8')).toBe('linked');
  });

  it('renames with its setting, and not onto another file', () => {
    createContext(store, 'project', { name: 'a.md', raw: 'a' });
    createContext(store, 'project', { name: 'b.md', raw: 'b' });
    changeContext(store, 'project', 'a.md', { mode: 'off' });
    expect(status(() => changeContext(store, 'project', 'a.md', { name: 'B' }))).toBe(409);
    expect(status(() => changeContext(store, 'project', 'a.md', { name: 'CLAUDE.md' }))).toBe(409);
    expect(changeContext(store, 'project', 'a.md', { name: 'A' })).toMatchObject({ name: 'A.md', mode: 'off', raw: 'a' });
    expect(fs.readdirSync(at('.ticketrail/context/project')).sort()).toEqual(['A.md', 'b.md']);
    deleteContext(store, 'project', 'A.md');
    // a new file of an old name starts with the default
    expect(createContext(store, 'project', { name: 'A.md' }).mode).toBe('always');
    expect(status(() => changeContext(store, 'project', 'b.md', { mode: 'sometimes' }))).toBe(400);
  });

  it('survives renaming its folder and goes with deleting it', () => {
    const a = store.createFolder({ name: 'A' });
    const b = store.createFolder({ name: 'B' });
    createContext(store, a.id, { name: 'a.md', raw: 'a' });
    createContext(store, b.id, { name: 'b.md', raw: 'b' });
    changeContext(store, a.id, 'a.md', { mode: 'on-demand' });
    store.updateFolder(a.id, { name: 'Renamed' });
    expect(listContext(store).folders[a.id]).toHaveLength(1);
    store.deleteFolder(a.id);
    expect(fs.readdirSync(at('.ticketrail/context/folders'))).toEqual([b.id]);
    expect(fs.readFileSync(at('.ticketrail/context/settings.json'), 'utf8')).not.toContain(a.id);
    expect(status(() => readContext(store, a.id, 'a.md'))).toBe(404);
  });

  it('does not undo away a folder made in the chat once it has files', () => {
    const f = store.createFolder({ name: 'Made' });
    createContext(store, f.id, { name: 'a.md', raw: 'a' });
    const chat = new BoardChat(store);
    chat.say('make a folder');
    const message = chat.reply('ok', [], { id: 's', upTo: '', card: '' } as any, [
      { id: 'a1', at: new Date().toISOString(), state: 'done', text: 'Created folder Made', newFolder: f.id },
    ]);
    expect(() => settleAction(store, null, message.id, 'a1', 'undo')).toThrow(/context files/);
    expect(store.folders()).toHaveLength(1);
  });
});

describe('staying inside', () => {
  const evil = ['../x.md', '..%2fx.md', '/etc/x.md', 'a/b.md', 'a\\b.md', '.hidden.md', '..md', 'x.txt', 'x.md\0', 'x\n.md', '', 'settings.json', 'x'.repeat(100) + '.md'];

  it('refuses every other name', () => {
    for (const name of evil) {
      expect(status(() => readContext(store, 'project', name)), name).toBe(400);
      expect(status(() => writeContext(store, 'project', name, 'x', undefined, true)), name).toBe(400);
      expect(status(() => deleteContext(store, 'project', name)), name).toBe(400);
    }
    for (const name of ['../x', '/etc/x', 'a/b', '.hidden', 7, undefined]) {
      expect(status(() => createContext(store, 'project', { name })), String(name)).toBe(400);
    }
    createContext(store, 'project', { name: 'a.md' });
    expect(status(() => changeContext(store, 'project', 'a.md', { name: '../../a.md' }))).toBe(400);
  });

  it('refuses scopes that are not a folder of this board', () => {
    for (const scope of ['..', '../..', 'folders', 'd_nope', '', 'Project']) {
      expect(status(() => createContext(store, scope, { name: 'a.md' })), scope).toBe(404);
    }
    // even when folders.json itself names a path
    fs.writeFileSync(store.paths.folders, JSON.stringify({ folders: [{ id: '../../..', name: 'Evil' }] }));
    expect(status(() => createContext(store, '../../..', { name: 'a.md' }))).toBe(404);
    expect(listContext(store).folders).toEqual({});
  });

  it('shows a link inside the project, but never writes through one', () => {
    fs.writeFileSync(at('AGENTS.md'), 'shared');
    fs.symlinkSync(at('AGENTS.md'), at('CLAUDE.md'));
    expect(readContext(store, 'project', 'CLAUDE.md')).toMatchObject({ raw: 'shared', readonly: true });
    expect(status(() => writeContext(store, 'project', 'CLAUDE.md', 'x', undefined, true))).toBe(403);
    expect(status(() => deleteContext(store, 'project', 'CLAUDE.md'))).toBe(403);
  });

  it('does not read a link that leads out, nor write into a linked directory', () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-outside-'));
    try {
      fs.writeFileSync(path.join(outside, 'secret.md'), 'secret');
      createContext(store, 'project', { name: 'a.md' });
      fs.symlinkSync(path.join(outside, 'secret.md'), at('.ticketrail/context/project/link.md'));
      expect(status(() => readContext(store, 'project', 'link.md'))).toBe(403);
      expect(contextText(store, { folder: null })).not.toContain('secret');

      const a = store.createFolder({ name: 'A' });
      fs.symlinkSync(outside, at('.ticketrail/context/folders'));
      expect(status(() => createContext(store, a.id, { name: 'a.md' }))).toBe(403);
      fs.mkdirSync(path.join(outside, a.id));
      store.deleteFolder(a.id);
      expect(fs.readdirSync(outside).sort()).toEqual([a.id, 'secret.md'].sort());
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it('makes a folder session ask before it changes them', () => {
    const f = store.createFolder({ name: 'A', ownSession: true });
    expect(sessionPermissions(f, '/p', '/p/.ticketrail/folders.json').ask).toContain('Edit(//p/.ticketrail/context/**)');
  });
});

describe('what a card gets', () => {
  let a: string;
  let b: string;

  beforeEach(() => {
    a = store.createFolder({ name: 'A' }).id;
    b = store.createFolder({ name: 'B' }).id;
    createContext(store, 'project', { name: 'all.md', raw: 'WORD-PROJECT' });
    createContext(store, a, { name: 'a.md', raw: 'WORD-A' });
    createContext(store, b, { name: 'b.md', raw: 'WORD-B' });
  });

  /** Queue a card and claim it the way a worker does. */
  async function next(folder: string | null, options: { own?: boolean; agent?: string } = {}) {
    const card = store.create({ title: 'card', folder, column: 'implement', agent: options.agent });
    const out: string[] = [];
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((c: any) => (out.push(String(c)), true));
    await nextCommand(store, { flags: options.own ? { folder } : {}, positional: [] } as any);
    spy.mockRestore();
    const text = out.join('');
    const claimed = JSON.parse(text);
    expect(claimed.task.id).toBe(card.id);
    return { text, ...claimed };
  }

  it.each([false, true])('is the project and its own folder, never another (own session: %s)', async (own) => {
    for (const id of [a, b]) store.updateFolder(id, { ownSession: own });
    const inA = await next(a, { own });
    expect(inA.text).toContain('WORD-PROJECT');
    expect(inA.text).toContain('WORD-A');
    expect(inA.text).not.toContain('WORD-B');
    expect(inA.text).not.toContain('b.md');
    expect(Object.keys(inA).indexOf('context')).toBeLessThan(Object.keys(inA).indexOf('task'));

    const inB = await next(b, { own });
    expect(inB.context.folder).toMatchObject({ name: 'B', files: [{ name: 'b.md', text: 'WORD-B' }] });
    expect(inB.text).not.toContain('WORD-A');

    const unfiled = await next(null);
    expect(unfiled.context.project).toHaveLength(1);
    expect(unfiled.context.folder).toBeUndefined();
    expect(unfiled.text).not.toMatch(/WORD-[AB]/);
  });

  it('says nothing at all when there are no files', async () => {
    deleteContext(store, 'project', 'all.md');
    expect((await next(null)).context).toBeUndefined();
  });

  it('follows the switch of each file', async () => {
    changeContext(store, 'project', 'all.md', { mode: 'off' });
    writeContext(store, a, 'a.md', '# About A\nWORD-A', undefined, true);
    changeContext(store, a, 'a.md', { mode: 'on-demand' });
    const got = await next(a);
    expect(got.context.project).toBeUndefined();
    expect(got.context.folder.files).toEqual([{ name: 'a.md', path: at('.ticketrail/context/folders', a, 'a.md'), status: 'on-demand', about: 'About A' }]);
    expect(got.text).not.toContain('WORD-');
  });

  it('leaves out hints, and a template nobody filled in', async () => {
    vi.stubEnv('CLAUDE_CODE_SESSION_ID', 'session-t');
    const { raw } = CONTEXT_TEMPLATES.find((t) => t.id === 'folder')!;
    const made = createContext(store, a, { name: 'guide.md', raw });
    expect(made.raw).toBe(raw);
    expect(made.tokens).toBe(0);
    const files = async () => (await next(a)).context.folder.files;
    expect((await files()).map((f: any) => f.name)).toEqual(['a.md']);

    const filled = raw.replace(/(## Goal\n.*\n)/, '$1Sell more tea.\n');
    writeContext(store, a, 'guide.md', filled, undefined, true);
    expect((await files())[1]).toMatchObject({ status: 'text', text: '# About this area\n\n## Goal\nSell more tea.\n\n' });
    expect(contextText(store, { folder: a })).not.toContain('Hint');

    writeContext(store, a, 'guide.md', raw, undefined, true);
    expect((await next(a)).context.noLongerValid).toEqual(['guide.md']);
  });

  it('names a file that does not fit instead of cutting it', async () => {
    writeContext(store, 'project', 'all.md', 'x'.repeat(CONTEXT_TEXT_LIMIT - 3), undefined, true);
    const got = await next(a);
    expect(got.context.project[0].status).toBe('text');
    expect(got.context.folder.files[0]).toMatchObject({ status: 'read', path: at('.ticketrail/context/folders', a, 'a.md') });
    expect(got.context.note).toMatch(/read each path before you start/);
  });

  it('does not repeat itself in one session, but reports what changed or went', async () => {
    vi.stubEnv('CLAUDE_CODE_SESSION_ID', 'session-1');
    fs.writeFileSync(at('CLAUDE.md'), 'v1');
    const first = await next(a);
    expect(first.context.folder.files[0].status).toBe('text');
    expect(first.context.claudeMd).toBeUndefined();

    const second = await next(a);
    expect(second.context.folder.files[0].status).toBe('unchanged');
    expect(second.text).not.toContain('WORD-');
    expect(second.context.note).toContain(`ticketrail context ${second.task.id}`);

    writeContext(store, a, 'a.md', 'WORD-A2', undefined, true);
    deleteContext(store, 'project', 'all.md');
    fs.writeFileSync(at('CLAUDE.md'), 'v2');
    const third = await next(a);
    expect(third.context.folder.files[0]).toMatchObject({ status: 'text', text: 'WORD-A2' });
    expect(third.context.noLongerValid).toEqual(['all.md']);
    expect(third.context.claudeMd.path).toBe(at('CLAUDE.md'));

    // the same worker in another folder: told to leave A behind, without naming it
    const inB = await next(b);
    expect(inB.context.note).toMatch(/cards of other folders does not apply/);
    expect(JSON.stringify(inB.context)).not.toContain('a.md');
    expect(inB.context.claudeMd).toBeUndefined();

    vi.stubEnv('CLAUDE_CODE_SESSION_ID', 'session-2');
    expect((await next(a)).context.folder.files[0].status).toBe('text');
  });

  it('is passed on to the agent of a card, not read by the worker', async () => {
    createAgent(root, { name: 'reviewer', template: 'reviewer' });
    const got = await next(a, { agent: 'reviewer' });
    expect(got.text).not.toContain('WORD-');
    expect(got.guidance).toContain(`ticketrail context ${got.task.id}`);
    expect(contextText(store, { folder: a })).toMatch(/WORD-PROJECT[\s\S]*WORD-A/);
    expect(contextText(store, { folder: a })).not.toContain('WORD-B');
  });
});

describe('over HTTP', () => {
  let server: ServerHandle;
  let base: string;

  beforeEach(async () => {
    server = await startServer(store, { port: 0, folderRunner: false });
    base = `http://127.0.0.1:${server.port}`;
    const { projects } = (await (await fetch(`${base}/api/projects`)).json()) as any;
    base += `/api/projects/${projects[0].id}/context`;
  });
  afterEach(() => server.close());

  const send = async (method: string, url: string, body?: unknown, headers = {}) => {
    const res = await fetch(base + url, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, body: (await res.json()) as any };
  };

  it('creates, saves, renames, switches and deletes', async () => {
    const a = store.createFolder({ name: 'A' });
    const made = await send('POST', `/${a.id}`, { name: 'Über uns' });
    expect(made).toMatchObject({ status: 201, body: { name: 'Über uns.md', mode: 'always' } });
    const url = `/${a.id}/${encodeURIComponent('Über uns.md')}`;
    expect((await send('PUT', url, { raw: 'hi', version: made.body.version })).body.raw).toBe('hi');
    expect((await send('PUT', url, { raw: 'late', version: made.body.version })).status).toBe(409);
    expect((await send('POST', `${url}/append`, { raw: 'more' }))).toMatchObject({ status: 200, body: { raw: 'hi\n\nmore\n' } });
    expect((await send('POST', `/${a.id}/none.md/append`, { raw: 'more' })).status).toBe(404);
    expect((await send('PATCH', url, { mode: 'off', name: 'about.md' })).body).toMatchObject({ name: 'about.md', mode: 'off' });
    expect((await send('GET', '')).body.folders[a.id]).toHaveLength(1);
    expect((await send('DELETE', `/${a.id}/about.md`)).body).toEqual({ removed: 'about.md' });
    expect((await send('GET', '')).body.folders[a.id]).toEqual([]);
  });

  it('refuses encoded ways out and other origins', async () => {
    fs.writeFileSync(at('secret.md'), 'secret');
    for (const name of ['..%2F..%2F..%2Fsecret.md', '%2e%2e%2fsecret.md', '..%5Csecret.md', '%2Fetc%2Fhosts.md']) {
      expect((await send('GET', `/project/${name}`)).status, name).toBe(400);
      expect((await send('DELETE', `/project/${name}`)).status, name).toBe(400);
      expect((await send('POST', `/project/${name}/append`, { raw: 'x' })).status, name).toBe(400);
    }
    expect((await send('GET', '/..%2F..%2F/secret.md')).status).toBe(404);
    expect((await send('POST', '/project', { name: 'x.md' }, { origin: 'http://evil.example' })).status).toBe(403);
    expect(fs.existsSync(at('secret.md'))).toBe(true);
  });
});
