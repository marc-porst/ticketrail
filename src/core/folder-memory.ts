import fs from 'node:fs';
import path from 'node:path';
import type { Folder } from './folder.ts';
import { claudeHome, findTranscript } from './model.ts';
import type { Store } from './store.ts';
import type { Mode, Task } from './task.ts';
import { isTranscriptPath, readTranscript, SessionReader, type SessionEntry } from './transcript.ts';

/**
 * What a folder's own session remembers, read from its Claude Code transcript.
 * Only ever reads: the session goes on as if nobody had looked.
 *
 * Which transcript that is comes from the folder alone, never from a request,
 * and it must have been started in this project.
 */

/** `off`: no session of its own. `none`: not started yet. `gone`: Claude Code removed it. `foreign`: another project's. */
export type MemoryStatus = 'off' | 'none' | 'gone' | 'foreign' | 'ready';

/** One card's run in the folder's session. */
export interface MemoryRun {
  /** Names the run in requests; means nothing outside this folder's current session. */
  id: string;
  /** `exists`: it can be opened on the board. */
  card: { id: string | null; number: number | null; title: string; exists: boolean };
  mode: Mode | null;
  at: string | null;
  /** False when Claude knows it only through a summary it made since. */
  inMemory: boolean;
}

export interface MemoryFile {
  name: string;
  text: string;
  cut: boolean;
}

export interface MemorySummary {
  text: string;
  at: string;
  /** Claude has worked on in the session since. */
  stale: boolean;
}

export interface FolderMemory {
  status: MemoryStatus;
  lastActivity: string | null;
  /** How much the session held at Claude's last answer. */
  tokens: number | null;
  /** The last summary Claude Code made of the conversation, to make room. */
  compact: { at: string | null; text: string } | null;
  /** Newest first. */
  runs: MemoryRun[];
  /** Memory files Claude Code keeps for the whole project. */
  files: MemoryFile[];
  summary: MemorySummary | null;
}

export interface MemoryPage {
  entries: SessionEntry[];
  /** Ask for what is before this offset; null at the start of the run. */
  before: number | null;
}

/** How much of a transcript is searched at a time. */
const CHUNK = 4 * 1024 * 1024;
/** How much one page of a run reads; more only when that holds nothing to show. */
const PAGE_BYTES = [1, 4, 16].map((mb) => mb * 1024 * 1024);
const MAX_COMPACT = 60_000;
const MAX_FILES = 50;
const MAX_FILE_TEXT = 40_000;

// ------------------------------------------------------------------ the scan

interface Claim {
  offset: number;
  at: string | null;
  task: string | null;
  number: number | null;
  title: string | null;
  mode: Mode | null;
}

/** What a look through a transcript found, and how far it got. */
interface Scan {
  file: string;
  /** Just past the last complete line searched. */
  offset: number;
  cwd: string | null;
  claims: Claim[];
  compact: { offset: number; end: number; at: string | null } | null;
  /** Claude's last own answer. */
  last: { offset: number; at: string | null; tokens: number | null } | null;
}

const scans = new Map<string, Scan>();
const scanning = new Map<string, Promise<Scan>>();

/** Search a transcript, from where the last search ended. */
function scan(file: string): Promise<Scan> {
  const running = scanning.get(file);
  if (running) return running;
  const started = search(file).finally(() => scanning.delete(file));
  scanning.set(file, started);
  return started;
}

async function search(file: string): Promise<Scan> {
  const handle = await fs.promises.open(file, 'r');
  try {
    const { size } = await handle.stat();
    let found = scans.get(file);
    // shorter than before: not the file it was
    if (!found || size < found.offset) found = { file, offset: 0, cwd: null, claims: [], compact: null, last: null };
    let rest: Buffer = Buffer.alloc(0);
    let at = found.offset;
    while (at < size) {
      const chunk = Buffer.alloc(Math.min(CHUNK, size - at));
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, at);
      if (!bytesRead) break;
      at += bytesRead;
      const buf = Buffer.concat([rest, chunk.subarray(0, bytesRead)]);
      let start = 0;
      let answer: { offset: number; line: Buffer } | null = null;
      for (let end = buf.indexOf(0x0a); end >= 0; end = buf.indexOf(0x0a, start)) {
        const line = buf.subarray(start, end);
        const offset = found.offset + start;
        start = end + 1;
        if (look(found, line, offset)) answer = { offset, line };
      }
      if (answer) note(found, answer.line, answer.offset);
      found.offset += start;
      rest = buf.subarray(start);
    }
    scans.set(file, found);
    return found;
  } finally {
    await handle.close();
  }
}

/** Parses only lines that can matter. True for one of Claude's answers: just the last one is needed. */
function look(found: Scan, line: Buffer, offset: number): boolean {
  if (found.cwd === null && line.includes('"cwd":')) {
    const cwd = parse(line)?.cwd;
    if (typeof cwd === 'string') found.cwd = cwd;
  }
  if (line.includes('"isCompactSummary":true')) {
    const record = parse(line);
    if (record?.isCompactSummary === true && record.isSidechain !== true) {
      found.compact = { offset, end: offset + line.length + 1, at: stamp(record) };
    }
  } else if (line.includes('\\"status\\": \\"claimed\\"')) {
    const record = parse(line);
    const claim = record?.type === 'user' && record.isSidechain !== true ? readClaim(record) : null;
    if (claim) found.claims.push({ offset, at: stamp(record), ...claim });
  }
  return line.includes('"type":"assistant"') && line.includes('"usage":');
}

function note(found: Scan, line: Buffer, offset: number): void {
  const record = parse(line);
  const usage = record?.message?.usage;
  if (record?.type !== 'assistant' || record.isSidechain === true || !usage) return;
  const tokens = ['input_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens', 'output_tokens']
    .map((k) => (typeof usage[k] === 'number' ? usage[k] : 0))
    .reduce((a, b) => a + b, 0);
  found.last = { offset, at: stamp(record), tokens: tokens || null };
}

function parse(line: Buffer): any {
  try {
    return JSON.parse(line.toString('utf8'));
  } catch {
    return null;
  }
}

const stamp = (record: any): string | null => (typeof record?.timestamp === 'string' ? record.timestamp : null);

/** `next` printing a claimed card. Long output reaches the transcript as a preview, so this reads no JSON. */
const CLAIMED = /^(?:<persisted-output>[\s\S]{0,1000}?\n)?\{\s*"status":\s*"claimed",\s*"mode":\s*"(plan|implement)"/;
const CARD = /"task":\s*\{\s*"id":\s*"([\w-]+)",\s*"number":\s*(\d+),\s*"title":\s*("(?:[^"\\]|\\.)*")/;

function readClaim(record: any): Omit<Claim, 'offset' | 'at'> | null {
  const content = record.message?.content;
  if (!Array.isArray(content)) return null;
  for (const block of content) {
    if (block?.type !== 'tool_result') continue;
    const parts = Array.isArray(block.content) ? block.content : [{ text: block.content }];
    const text = parts.map((p: any) => (typeof p?.text === 'string' ? p.text : '')).join('');
    const mode = CLAIMED.exec(text)?.[1] as Mode | undefined;
    if (!mode) continue;
    const card = CARD.exec(text);
    return { mode, task: card?.[1] ?? null, number: card ? Number(card[2]) : null, title: card ? (JSON.parse(card[3]) as string) : null };
  }
  return null;
}

// ------------------------------------------------------------- which session

function real(file: string): string {
  try {
    return fs.realpathSync(file);
  } catch {
    return path.resolve(file);
  }
}

type Opened = { status: Exclude<MemoryStatus, 'ready'> } | { status: 'ready'; session: string; file: string; scan: Scan };

async function openSession(store: Store, folder: Folder, home: string): Promise<Opened> {
  if (!folder.ownSession) return { status: 'off' };
  if (!folder.sessionId) return { status: 'none' };
  const file = findTranscript(folder.sessionId, home);
  if (!file || !isTranscriptPath(file, home)) return { status: 'gone' };
  const found = await scan(file);
  // started, but nothing written yet that says where
  if (found.cwd === null) return { status: 'none' };
  if (real(found.cwd) !== real(store.root)) return { status: 'foreign' };
  return { status: 'ready', session: folder.sessionId, file, scan: found };
}

function folderOf(store: Store, id: string): Folder {
  const folder = store.folders().find((f) => f.id === id);
  if (!folder) throw Object.assign(new Error(`No folder with id "${id}"`), { status: 404 });
  return folder;
}

// ------------------------------------------------------------------ its runs

interface Run extends MemoryRun {
  from: number;
  to: number;
}

const cardOf = (task: Task) => ({ id: task.id, number: task.number, title: task.title, exists: !task.archived });

function runsOf(store: Store, session: string, found: Scan): Run[] {
  const tasks = new Map(store.list({ includeArchived: true }).map((t) => [t.id, t]));
  const starts: { from: number; at: string | null; mode: Mode | null; task: string | null; claim: Claim | null }[] = found.claims.map((c) => ({
    from: c.offset,
    at: c.at,
    mode: c.mode,
    task: c.task,
    claim: c,
  }));
  // what the cards know fills in a claim whose output was cut before the card's name, or was not recognised
  for (const task of tasks.values()) {
    const known = [
      ...task.sessionHistory.map((h) => ({ session: h.session, from: h.from, at: h.startedAt, mode: h.mode })),
      ...(task.session ? [{ session: task.session.id, from: task.session.from, at: task.session.startedAt, mode: task.mode }] : []),
    ];
    for (const run of known) {
      if (run.session !== session || run.from === null || run.from >= found.offset) continue;
      const from = run.from;
      const first = starts.filter((s) => s.claim && s.from >= from).sort((a, b) => a.from - b.from)[0];
      if (first && (first.task === task.id || (first.task === null && near(first.at, run.at)))) first.task = task.id;
      else starts.push({ from, at: run.at, mode: run.mode, task: task.id, claim: null });
    }
  }
  starts.sort((a, b) => a.from - b.from);
  return starts.map((s, i) => {
    const to = starts[i + 1]?.from ?? found.offset;
    const task = s.task ? tasks.get(s.task) : undefined;
    return {
      id: String(s.from),
      card: task ? cardOf(task) : { id: s.task, number: s.claim?.number ?? null, title: s.claim?.title ?? 'Unknown card', exists: false },
      mode: s.mode,
      at: s.at,
      inMemory: !found.compact || to > found.compact.end,
      from: s.from,
      to,
    };
  });
}

/** The card notes the time a moment before the claim is printed. */
function near(a: string | null, b: string | null): boolean {
  return Boolean(a && b) && Math.abs(Date.parse(a!) - Date.parse(b!)) < 30_000;
}

/** Runs of a session whose transcript is gone: what the cards kept of them. */
function savedRuns(store: Store, session: string): { run: MemoryRun; task: string; name: string }[] {
  const out: { run: MemoryRun; task: string; name: string }[] = [];
  for (const task of store.list({ includeArchived: true })) {
    const runs = [
      ...task.sessionHistory.filter((h) => h.session === session).map((h) => ({ name: h.run, at: h.startedAt, mode: h.mode })),
      ...(task.session?.id === session && task.session.saved ? [{ name: task.session.run, at: task.session.startedAt, mode: task.mode }] : []),
    ];
    for (const r of runs) {
      out.push({ task: task.id, name: r.name, run: { id: r.name, card: cardOf(task), mode: r.mode, at: r.at, inMemory: false } });
    }
  }
  return out.sort((a, b) => (a.run.at ?? '').localeCompare(b.run.at ?? ''));
}

// ------------------------------------------------------------------- reading

function compactText(file: string, found: Scan): string {
  if (!found.compact) return '';
  const record = readTranscript(file, found.compact.offset, found.compact.end, Infinity).records[0];
  const content = record?.message?.content;
  const text = typeof content === 'string' ? content : Array.isArray(content) ? content.map((b: any) => b?.text ?? '').join('\n') : '';
  return text
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
    .replace(/^This session is being continued from a previous conversation[^\n]*\n+/, '')
    .trim()
    .slice(0, MAX_COMPACT);
}

/** Claude Code's own memory files sit next to the transcripts and count for the whole project. */
function memoryFiles(transcript: string): MemoryFile[] {
  const dir = path.join(path.dirname(transcript), 'memory');
  try {
    if (!fs.lstatSync(dir).isDirectory()) return [];
    return fs
      .readdirSync(dir)
      .filter((n) => n.endsWith('.md') && fs.lstatSync(path.join(dir, n)).isFile())
      .sort((a, b) => Number(b === 'MEMORY.md') - Number(a === 'MEMORY.md') || a.localeCompare(b))
      .slice(0, MAX_FILES)
      .map((name) => {
        const text = readStart(path.join(dir, name), MAX_FILE_TEXT + 1);
        return { name, text: text.slice(0, MAX_FILE_TEXT), cut: text.length > MAX_FILE_TEXT };
      })
      .filter((f) => f.text.trim());
  } catch {
    return [];
  }
}

function readStart(file: string, bytes: number): string {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(bytes);
    return buf.subarray(0, fs.readSync(fd, buf, 0, bytes, 0)).toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

export async function readMemory(store: Store, folderId: string, home = claudeHome()): Promise<FolderMemory> {
  const folder = folderOf(store, folderId);
  const opened = await openSession(store, folder, home);
  const nothing: FolderMemory = { status: opened.status, lastActivity: null, tokens: null, compact: null, runs: [], files: [], summary: null };
  if (opened.status === 'gone') {
    return { ...nothing, runs: savedRuns(store, folder.sessionId!).map((s) => s.run).reverse(), summary: summaryOf(store, folder, null) };
  }
  if (opened.status !== 'ready') return nothing;
  const { scan: found, file, session } = opened;
  const text = compactText(file, found);
  return {
    status: 'ready',
    lastActivity: found.last?.at ?? null,
    tokens: found.last?.tokens ?? null,
    compact: text ? { at: found.compact!.at, text } : null,
    runs: runsOf(store, session, found)
      .map(({ from: _from, to: _to, ...run }) => run)
      .reverse(),
    files: memoryFiles(file),
    summary: summaryOf(store, folder, found),
  };
}

/** A stretch of one run, the end of it first. */
export async function readMemoryRun(store: Store, folderId: string, runId: string, before: number | null, home = claudeHome()): Promise<MemoryPage> {
  const folder = folderOf(store, folderId);
  const opened = await openSession(store, folder, home);
  const missing = () => Object.assign(new Error('That run is not in this folder\'s session'), { status: 404 });
  if (opened.status === 'gone') {
    const saved = savedRuns(store, folder.sessionId!).find((s) => s.name === runId);
    const copy = saved && store.savedSession(saved.task, saved.name);
    if (!copy) throw missing();
    return { entries: copy.entries, before: null };
  }
  if (opened.status !== 'ready') throw missing();
  const run = runsOf(store, opened.session, opened.scan).find((r) => r.id === runId);
  if (!run) throw missing();
  const to = before === null ? run.to : Math.min(before, run.to);
  let page: MemoryPage = { entries: [], before: null };
  for (const bytes of PAGE_BYTES) {
    const reader = new SessionReader(opened.file, run.from, store.root, bytes);
    const entries = reader.read(to);
    page = { entries, before: reader.clipped ? reader.first : null };
    if (entries.length || !reader.clipped) break;
  }
  return page;
}

// --------------------------------------------------------------- the summary

/** What a summary is written from, at most: about 15,000 tokens. */
export const EXCERPT_LIMIT = 60_000;
const EXCERPT_COMPACT = 20_000;
const EXCERPT_CARDS = 22_000;
/** How far back Claude's own words are looked for. */
const EXCERPT_BYTES = 32 * 1024 * 1024;

export interface Excerpt {
  session: string;
  /** How far into the transcript it looked. */
  upTo: number;
  text: string;
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** Claude Code's last summary, the cards since, and Claude's own words, newest kept first. */
export async function memoryExcerpt(store: Store, folderId: string, home = claudeHome()): Promise<Excerpt | null> {
  const opened = await openSession(store, folderOf(store, folderId), home);
  if (opened.status !== 'ready') return null;
  const { scan: found, file, session } = opened;
  const upTo = found.offset;
  const parts: string[] = [];
  const compact = compactText(file, found);
  if (compact) parts.push(`# Summary Claude Code made earlier\n\n${clip(compact, EXCERPT_COMPACT)}`);

  const ids = new Set(runsOf(store, session, found).flatMap((r) => (r.inMemory && r.card.id ? [r.card.id] : [])));
  let room = EXCERPT_CARDS;
  const cards: string[] = [];
  for (const id of [...ids].reverse()) {
    const task = store.get(id);
    if (!task) continue;
    const said = task.messages.filter((m) => m.role === 'user').map((m) => `- ${clip(m.text, 500)}`);
    const card = [
      `## Card #${task.number} ${task.title}`,
      clip(task.description, 1_000),
      ...(said.length ? [`The user wrote:\n${said.slice(-8).join('\n')}`] : []),
      ...(task.plan ? [`Plan:\n${clip(task.plan, 3_000)}`] : []),
      ...(task.result ? [`Result:\n${clip(task.result, 3_000)}`] : []),
    ].join('\n\n');
    if (card.length > room) break;
    room -= card.length;
    cards.unshift(card);
  }
  if (cards.length) parts.push(`# Cards worked since\n\n${cards.join('\n\n')}`);

  let left = EXCERPT_LIMIT - parts.join('\n\n').length - 200;
  const words: string[] = [];
  const from = found.compact?.end ?? 0;
  for (let to = upTo; to > from && left > 0 && upTo - to < EXCERPT_BYTES; ) {
    const reader = new SessionReader(file, from, store.root, CHUNK);
    const texts = reader.read(to).filter((e) => e.kind === 'text' && !e.subagent);
    for (const entry of texts.reverse()) {
      const text = clip(entry.text!, 4_000);
      if (text.length > left) {
        left = 0;
        break;
      }
      left -= text.length + 2;
      words.unshift(text);
    }
    if (!reader.clipped) break;
    to = reader.first;
  }
  if (words.length) parts.push(`# What Claude said, oldest first\n\n${words.join('\n\n')}`);
  const text = parts.join('\n\n');
  return text ? { session, upTo, text } : null;
}

interface SavedSummary {
  session: string;
  upTo: number;
  at: string;
  text: string;
}

const summaryFile = (store: Store, folderId: string) => path.join(store.paths.folderMemory, `${folderId}.json`);

function summaryOf(store: Store, folder: Folder, found: Scan | null): MemorySummary | null {
  try {
    const saved = JSON.parse(fs.readFileSync(summaryFile(store, folder.id), 'utf8')) as SavedSummary;
    if (saved.session !== folder.sessionId || typeof saved.text !== 'string') return null;
    return { text: saved.text, at: saved.at, stale: Boolean(found?.last && found.last.offset >= saved.upTo) };
  } catch {
    return null;
  }
}

/** Keep a summary, unless the folder's session was reset while it was written. */
export function saveSummary(store: Store, folderId: string, from: Pick<Excerpt, 'session' | 'upTo'>, text: string): boolean {
  if (store.folders().find((f) => f.id === folderId)?.sessionId !== from.session) return false;
  const file = summaryFile(store, folderId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const saved: SavedSummary = { session: from.session, upTo: from.upTo, at: new Date().toISOString(), text };
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(saved, null, 2));
  fs.renameSync(`${file}.tmp`, file);
  return true;
}
