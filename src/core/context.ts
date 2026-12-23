import fs from 'node:fs';
import path from 'node:path';
import { refuse, type Store } from './store.ts';
import { effectiveFolder } from './folder.ts';
import { withLock } from './lock.ts';
import { skillVersion, writeAtomic } from './skills.ts';
import type { Task } from './task.ts';
import {
  aboutText,
  CLAUDE_MD,
  contextNameFrom,
  countLines,
  estimateTokens,
  isContextMode,
  isContextName,
  MAX_CONTEXT_BYTES,
  PROJECT_SCOPE,
  sameName,
  textForClaude,
  type ContextDoc,
  type ContextListing,
  type ContextMode,
  type ContextSummary,
} from './context-rules.ts';

/**
 * Context files: Markdown the user wants Claude to know on every card of the
 * project, or of one folder.
 *
 *   <root>/CLAUDE.md                             Claude Code reads it by itself
 *   .ticketrail/context/project/<name>.md        with every card
 *   .ticketrail/context/folders/<id>/<name>.md   with that folder's cards only
 *
 * `next` hands the last two over with a card. Nothing here reads or writes
 * outside those places, whatever name, folder id or symlink it is given.
 */

/** Most context text one `next` prints; Claude Code cuts long command output. */
export const CONTEXT_TEXT_LIMIT = 12_000;

const FOLDER_ID = /^d_[a-z0-9]+$/;

// ------------------------------------------------------------------ places

interface Place {
  scope: string;
  dir: string;
  /** Symlinks are looked for below this directory; how the user got there is their business. */
  base: string;
}

function placeOf(store: Store, scope: string): Place {
  const base = store.paths.data;
  if (scope === PROJECT_SCOPE) return { scope, dir: path.join(store.paths.context, 'project'), base };
  if (!FOLDER_ID.test(scope) || !store.folders().some((f) => f.id === scope)) throw refuse(404, `No folder with id "${scope}"`);
  return { scope, dir: path.join(store.paths.context, 'folders', scope), base };
}

const lstat = (file: string) => fs.lstatSync(file, { throwIfNoEntry: false });

/** Is anything between `base` and `file`, the file included, a symlink? */
function linkedBelow(base: string, file: string): boolean {
  let at = base;
  for (const part of path.relative(base, file).split(path.sep)) {
    at = path.join(at, part);
    if (lstat(at)?.isSymbolicLink()) return true;
  }
  return false;
}

/** The project's CLAUDE.md: at the root, unless only `.claude/CLAUDE.md` exists. */
function claudeMdFile(root: string): string {
  const top = path.join(root, CLAUDE_MD);
  const inner = path.join(root, '.claude', CLAUDE_MD);
  return !lstat(top) && lstat(inner) ? inner : top;
}

interface Found {
  scope: string;
  name: string;
  file: string;
  builtIn: boolean;
  linked: boolean;
  exists: boolean;
}

/** Where a file is or would be, or a refusal if the name could lead anywhere else. */
function locate(store: Store, scope: string, name: unknown): Found {
  const place = placeOf(store, scope);
  if (!isContextName(name)) {
    throw refuse(400, `"${String(name).slice(0, 100)}" is not a usable file name: letters, digits, spaces, ".", "_" and "-", ending in .md`);
  }
  if (scope === PROJECT_SCOPE && sameName(name, CLAUDE_MD)) {
    const file = claudeMdFile(store.root);
    return { scope, name: CLAUDE_MD, file, builtIn: true, linked: linkedBelow(store.root, file), exists: Boolean(lstat(file)) };
  }
  const actual = entries(place.dir).find((e) => sameName(e, name));
  const file = path.join(place.dir, actual ?? name);
  return { scope, name: actual ?? name, file, builtIn: false, linked: linkedBelow(place.base, file), exists: Boolean(actual) };
}

function entries(dir: string): string[] {
  try {
    return fs.readdirSync(dir).filter(isContextName);
  } catch {
    return [];
  }
}

function existing(store: Store, scope: string, name: unknown): Found {
  const found = locate(store, scope, name);
  if (!found.exists) throw refuse(404, `No context file "${found.name}"`);
  return found;
}

function writable(store: Store, scope: string, name: unknown): Found {
  const found = existing(store, scope, name);
  if (found.linked) throw refuse(403, `"${found.name}" is reached through a symlink; edit it where it lives`);
  return found;
}

/** A linked file is only read when it leads to a Markdown file of this project, such as an AGENTS.md. */
function readText(store: Store, found: Found): string {
  if (found.linked) {
    let real = '';
    try {
      real = path.relative(fs.realpathSync(store.root), fs.realpathSync(found.file));
    } catch {
      /* a dangling link */
    }
    if (!real || real.startsWith('..') || path.isAbsolute(real) || !real.endsWith('.md')) {
      throw refuse(403, `"${found.name}" is a symlink that leads out of the project's Markdown files`);
    }
  }
  const stat = fs.statSync(found.file);
  if (!stat.isFile()) throw refuse(404, `"${found.name}" is not a file`);
  if (stat.size > MAX_CONTEXT_BYTES) throw refuse(413, `"${found.name}" is too large to be a context file`);
  return fs.readFileSync(found.file, 'utf8');
}

// ------------------------------------------------------------------- modes

function readModes(store: Store): Record<string, ContextMode> {
  try {
    const modes = JSON.parse(fs.readFileSync(store.paths.contextSettings, 'utf8'))?.modes;
    if (!modes || typeof modes !== 'object') return {};
    return Object.fromEntries(Object.entries(modes).filter((e): e is [string, ContextMode] => isContextMode(e[1])));
  } catch {
    return {};
  }
}

const keyOf = (scope: string, name: string) => `${scope}/${name}`;

/** Only what differs from `always` is stored. */
function saveModes(store: Store, change: (modes: Record<string, ContextMode>) => void): void {
  const modes = readModes(store);
  const before = JSON.stringify(modes);
  change(modes);
  for (const [key, mode] of Object.entries(modes)) if (mode === 'always') delete modes[key];
  if (JSON.stringify(modes) === before) return;
  if (linkedBelow(store.paths.data, store.paths.contextSettings)) throw refuse(403, 'The context directory is a symlink.');
  fs.mkdirSync(store.paths.context, { recursive: true });
  writeAtomic(store.paths.contextSettings, `${JSON.stringify({ version: 1, modes }, null, 2)}\n`);
}

// ----------------------------------------------------------- read and write

function load(store: Store, found: Found, modes = readModes(store)): ContextDoc {
  const raw = readText(store, found);
  return {
    scope: found.scope,
    name: found.name,
    path: path.relative(store.root, found.file).split(path.sep).join('/'),
    mode: found.builtIn ? 'always' : (modes[keyOf(found.scope, found.name)] ?? 'always'),
    builtIn: found.builtIn,
    readonly: found.linked,
    about: aboutText(raw),
    tokens: estimateTokens(textForClaude(raw, found.builtIn)),
    lines: countLines(raw),
    updatedAt: fs.statSync(found.file).mtime.toISOString(),
    raw,
    version: skillVersion(raw),
  };
}

/** A scope's files, CLAUDE.md first; one that cannot be read is left out. */
function docsOf(store: Store, scope: string): ContextDoc[] {
  const names = entries(placeOf(store, scope).dir).filter((n) => scope !== PROJECT_SCOPE || !sameName(n, CLAUDE_MD));
  names.sort((a, b) => Number(sameName(b, CLAUDE_MD)) - Number(sameName(a, CLAUDE_MD)) || a.localeCompare(b));
  if (scope === PROJECT_SCOPE) names.unshift(CLAUDE_MD);
  const modes = readModes(store);
  const docs: ContextDoc[] = [];
  for (const name of names) {
    try {
      docs.push(load(store, existing(store, scope, name), modes));
    } catch {
      /* not there, unreadable, or a link out of the project */
    }
  }
  return docs;
}

const summary = ({ raw: _raw, version: _version, ...rest }: ContextDoc): ContextSummary => rest;

export function listContext(store: Store): ContextListing {
  return {
    project: docsOf(store, PROJECT_SCOPE).map(summary),
    folders: Object.fromEntries(
      store
        .folders()
        .filter((f) => FOLDER_ID.test(f.id))
        .map((f) => [f.id, docsOf(store, f.id).map(summary)]),
    ),
  };
}

export function readContext(store: Store, scope: string, name: string): ContextDoc {
  return load(store, existing(store, scope, name));
}

function checkText(raw: unknown): string {
  if (typeof raw !== 'string') throw refuse(400, 'A context file needs its text');
  if (Buffer.byteLength(raw) > MAX_CONTEXT_BYTES) throw refuse(413, `A context file holds at most ${MAX_CONTEXT_BYTES / 1024} KB`);
  return raw;
}

const locked = <T>(store: Store, fn: () => T): T => withLock(store.paths.boardLock, fn);

/** Create a file. One that is there already is never touched. */
export function createContext(store: Store, scope: string, input: { name?: unknown; raw?: unknown }): ContextDoc {
  const raw = checkText(input.raw ?? '');
  return locked(store, () => {
    const found = locate(store, scope, typeof input.name === 'string' ? contextNameFrom(input.name) : input.name);
    if (found.exists) throw refuse(409, `There is already a file called "${found.name}" here`);
    if (found.linked) throw refuse(403, 'This place is reached through a symlink; nothing is written there');
    fs.mkdirSync(path.dirname(found.file), { recursive: true });
    fs.writeFileSync(found.file, raw, { encoding: 'utf8', flag: 'wx' });
    // a file of this name may have been here before, with another setting
    if (!found.builtIn) saveModes(store, (modes) => delete modes[keyOf(scope, found.name)]);
    return load(store, found);
  });
}

/**
 * Save the whole file. `expectedVersion` is the version the editor loaded;
 * if the file changed since, nothing is written unless `force` is set.
 */
export function writeContext(store: Store, scope: string, name: string, raw: unknown, expectedVersion?: string, force = false): ContextDoc {
  const text = checkText(raw);
  return locked(store, () => {
    const found = writable(store, scope, name);
    if (!force && skillVersion(readText(store, found)) !== expectedVersion) {
      throw refuse(409, `"${found.name}" changed on disk since you opened it`);
    }
    writeAtomic(found.file, text);
    return load(store, found);
  });
}

/**
 * Add text to the end of a file. It is opened for appending only, so what is
 * in it stays byte for byte, even if someone else has just changed it.
 */
export function appendContext(store: Store, scope: string, name: string, raw: unknown): ContextDoc {
  const text = checkText(raw).trim();
  if (!text) throw refuse(400, 'There is no text to add');
  return locked(store, () => {
    const found = writable(store, scope, name);
    const before = readText(store, found);
    // a blank line in between, so that the new text never runs into the old
    const gap = !before || /\n\r?\n$/.test(before) ? '' : before.endsWith('\n') ? '\n' : '\n\n';
    const added = `${gap}${text}\n`;
    if (fs.statSync(found.file).size + Buffer.byteLength(added) > MAX_CONTEXT_BYTES) {
      throw refuse(413, `"${found.name}" would grow past the ${MAX_CONTEXT_BYTES / 1024} KB a context file can hold`);
    }
    fs.appendFileSync(found.file, added, 'utf8');
    return load(store, found);
  });
}

/** Rename a file, or change when Claude gets it. */
export function changeContext(store: Store, scope: string, name: string, changes: { name?: unknown; mode?: unknown }): ContextDoc {
  if (changes.mode !== undefined && !isContextMode(changes.mode)) throw refuse(400, `Unknown mode "${changes.mode}"`);
  return locked(store, () => {
    let found = existing(store, scope, name);
    if (found.builtIn) throw refuse(409, `Claude Code always loads the project's ${CLAUDE_MD}, under that name only`);
    if (changes.name !== undefined) {
      found = writable(store, scope, name);
      const target = locate(store, scope, typeof changes.name === 'string' ? contextNameFrom(changes.name) : changes.name);
      if (target.builtIn) throw refuse(409, `Create the project's ${CLAUDE_MD} as a new file instead`);
      // the same file under another case is no clash
      if (target.exists && target.file !== found.file) throw refuse(409, `There is already a file called "${target.name}" here`);
      const to = contextNameFrom(changes.name as string);
      const file = path.join(path.dirname(found.file), to);
      if (to !== found.name) {
        fs.renameSync(found.file, file);
        const from = found.name;
        saveModes(store, (modes) => {
          const mode = modes[keyOf(scope, from)];
          delete modes[keyOf(scope, from)];
          delete modes[keyOf(scope, to)];
          if (mode) modes[keyOf(scope, to)] = mode;
        });
        found = { ...found, name: to, file };
      }
    }
    if (changes.mode !== undefined) saveModes(store, (modes) => (modes[keyOf(scope, found.name)] = changes.mode as ContextMode));
    return load(store, found);
  });
}

export function deleteContext(store: Store, scope: string, name: string): { removed: string } {
  return locked(store, () => {
    const found = writable(store, scope, name);
    fs.rmSync(found.file);
    if (!found.builtIn) saveModes(store, (modes) => delete modes[keyOf(scope, found.name)]);
    return { removed: found.name };
  });
}

/** How many context files a folder has. */
export function countFolderContext(store: Store, folderId: string): number {
  return FOLDER_ID.test(folderId) ? entries(path.join(store.paths.context, 'folders', folderId)).length : 0;
}

/** For `Store.deleteFolder`, which holds the lock: a folder's files go with it. */
export function removeFolderContext(store: Store, folderId: string): void {
  if (!FOLDER_ID.test(folderId)) return;
  const dir = path.join(store.paths.context, 'folders', folderId);
  if (linkedBelow(store.paths.data, dir)) return;
  fs.rmSync(dir, { recursive: true, force: true });
  saveModes(store, (modes) => {
    for (const key of Object.keys(modes)) if (key.startsWith(`${folderId}/`)) delete modes[key];
  });
}

// --------------------------------------------------------- what a card gets

/**
 * The files that apply to a card: the project's and its own folder's, never
 * another folder's. `raw` is the text for Claude, without a template's hints;
 * a file with nothing written in it yet is left out.
 */
export function contextOf(store: Store, task: Pick<Task, 'folder'>): { project: ContextDoc[]; folder: { id: string; name: string; files: ContextDoc[] } | null } {
  const active = (scope: string) =>
    docsOf(store, scope)
      .filter((d) => !d.builtIn && d.mode !== 'off')
      .map((d) => {
        const raw = textForClaude(d.raw);
        return { ...d, raw, version: skillVersion(raw) };
      })
      .filter((d) => d.raw.trim());
  const folders = store.folders();
  const id = effectiveFolder(task, folders);
  return {
    project: active(PROJECT_SCOPE),
    folder: id && FOLDER_ID.test(id) ? { id, name: folders.find((f) => f.id === id)!.name, files: active(id) } : null,
  };
}

/**
 * One file as `next` hands it over. `text`: here it is. `read`: did not fit,
 * open it. `unchanged`: this session got it with an earlier card. `on-demand`:
 * open it when it helps.
 */
export interface DeliveredFile {
  name: string;
  path: string;
  status: 'text' | 'read' | 'unchanged' | 'on-demand';
  about?: string;
  text?: string;
}

export interface DeliveredContext {
  note: string;
  project?: DeliveredFile[];
  folder?: { name: string; files: DeliveredFile[] };
  /** Given to this session before, and removed or switched off since. */
  noLongerValid?: string[];
  /** The project's CLAUDE.md changed since this session last heard of it. */
  claudeMd?: { path: string; note: string };
}

/** What a session was given, as `scope/name` -> version. */
type Seen = Record<string, string>;

const SEEN_DAYS = 30;

function seenFile(store: Store, session: string | undefined): string | null {
  return session && /^[\w-]{1,100}$/.test(session) ? path.join(store.paths.runtime, 'context-seen', `${session}.json`) : null;
}

function readSeen(file: string | null): Seen | null {
  try {
    const seen = file && JSON.parse(fs.readFileSync(file, 'utf8'));
    return seen && typeof seen === 'object' ? seen : null;
  } catch {
    return null;
  }
}

function saveSeen(file: string | null, seen: Seen): void {
  if (!file) return;
  try {
    const dir = path.dirname(file);
    fs.mkdirSync(dir, { recursive: true });
    writeAtomic(file, JSON.stringify(seen));
    const old = Date.now() - SEEN_DAYS * 86_400_000;
    for (const entry of fs.readdirSync(dir)) {
      if (fs.statSync(path.join(dir, entry)).mtimeMs < old) fs.rmSync(path.join(dir, entry), { force: true });
    }
  } catch {
    /* best effort: at worst the session gets a file twice */
  }
}

/**
 * The context `next` prints with a card. `session` is the Claude session it
 * goes to: what that session has already is not repeated. `pointers` leaves
 * all text out, for a worker that only hands the card on to an agent.
 * `worktree`: the session reads another checkout's CLAUDE.md, not this one.
 */
export function deliverContext(
  store: Store,
  task: Pick<Task, 'id' | 'folder'>,
  options: { session?: string; pointers?: boolean; worktree?: boolean } = {},
): DeliveredContext | null {
  const { project, folder } = contextOf(store, task);
  const file = seenFile(store, options.session);
  const before = readSeen(file);
  const seen: Seen = { ...before };
  const scopes = [PROJECT_SCOPE, ...(folder ? [folder.id] : [])];

  let room = CONTEXT_TEXT_LIMIT;
  const hand = (doc: ContextDoc): DeliveredFile => {
    const key = keyOf(doc.scope, doc.name);
    const at = { name: doc.name, path: path.join(store.root, doc.path) };
    if (doc.mode === 'on-demand') {
      delete seen[key];
      return { ...at, status: 'on-demand', about: doc.about };
    }
    if (options.pointers) return { ...at, status: 'read' };
    if (before?.[key] === doc.version) return { ...at, status: 'unchanged' };
    seen[key] = doc.version;
    if (doc.raw.length > room) return { ...at, status: 'read' };
    room -= doc.raw.length;
    return { ...at, status: 'text', text: doc.raw };
  };
  const handed = { project: project.map(hand), folder: folder?.files.map(hand) ?? [] };

  // only this card's scopes are named: another folder's files are none of its business
  const current = new Set([...project, ...(folder?.files ?? [])].map((d) => keyOf(d.scope, d.name)));
  const gone = Object.keys(before ?? {}).filter((k) => scopes.some((s) => k.startsWith(`${s}/`)) && !current.has(k) && k !== CLAUDE_KEY);
  for (const key of gone) delete seen[key];
  const elsewhere = Object.keys(before ?? {}).some((k) => !scopes.some((s) => k.startsWith(`${s}/`)));

  let claudeMd: DeliveredContext['claudeMd'];
  if (!options.worktree) {
    let version = 'none';
    let where = path.join(store.root, CLAUDE_MD);
    try {
      const doc = readContext(store, PROJECT_SCOPE, CLAUDE_MD);
      version = doc.version;
      where = path.join(store.root, doc.path);
    } catch {
      /* the project has none */
    }
    const known = before?.[CLAUDE_KEY];
    if (known && known !== version) {
      claudeMd = {
        path: where,
        note:
          version === 'none'
            ? "The project's CLAUDE.md was removed since your last card. What it said no longer applies."
            : "The project's CLAUDE.md changed since your last card. Read it again; the new version replaces the one you know.",
      };
    }
    seen[CLAUDE_KEY] = version;
  }
  saveSeen(file, seen);

  const files = [...handed.project, ...handed.folder];
  if (!files.length && !gone.length && !elsewhere && !claudeMd) return null;
  const has = (status: DeliveredFile['status']) => files.some((f) => f.status === status);
  const note = [
    ...(files.length ? ['Standing context the user wrote for this project and for this card\'s folder. Follow it like a CLAUDE.md.'] : []),
    ...(options.pointers && has('read') ? ['It is for the agent that works this card: pass it on, do not read it yourself.'] : []),
    ...(!options.pointers && has('read') ? ['Files marked "read" did not fit here: read each path before you start.'] : []),
    ...(has('on-demand') ? ['Files marked "on-demand" are optional: read one when what it is about matters for the card.'] : []),
    ...(has('unchanged')
      ? [`Files marked "unchanged" came with an earlier card and still apply. If you no longer have their text, run: ticketrail context ${task.id}`]
      : []),
    ...(gone.length ? ['What is listed under noLongerValid was removed or switched off: ignore what it said.'] : []),
    ...(elsewhere ? ["Context you got with cards of other folders does not apply to this card. Only what is listed here does."] : []),
  ].join(' ');
  return {
    note,
    ...(handed.project.length ? { project: handed.project } : {}),
    ...(folder && handed.folder.length ? { folder: { name: folder.name, files: handed.folder } } : {}),
    ...(gone.length ? { noLongerValid: gone.map((k) => k.slice(k.indexOf('/') + 1)) } : {}),
    ...(claudeMd ? { claudeMd } : {}),
  };
}

const CLAUDE_KEY = keyOf(PROJECT_SCOPE, CLAUDE_MD);

/** A card's whole context as Markdown, for `ticketrail context` and the chats. Text past `limit` is left as a path. */
export function contextText(store: Store, task: Pick<Task, 'folder'>, limit = Infinity): string {
  const { project, folder } = contextOf(store, task);
  let room = limit;
  const show = (doc: ContextDoc) => {
    const where = path.join(store.root, doc.path);
    if (doc.mode === 'on-demand') return `### ${doc.name}\nOptional, about "${doc.about}". Read it when it matters: ${where}`;
    if (doc.raw.length > room) return `### ${doc.name}\nToo long to show here. Read it: ${where}`;
    room -= doc.raw.length;
    return `### ${doc.name}\n${doc.raw.trim()}`;
  };
  return [
    ...(project.length ? [`## Context for the whole project\n\n${project.map(show).join('\n\n')}`] : []),
    ...(folder?.files.length ? [`## Context for the folder ${folder.name}\n\n${folder.files.map(show).join('\n\n')}`] : []),
  ].join('\n\n');
}
