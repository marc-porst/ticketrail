import type { Api } from './api.ts';
import { MAIN_SESSION, contextNameFrom, isContextName, sameName, type Folder, type FolderMemory, type MemoryRun, type SessionEntry } from './types.ts';

/** What the memory view shows, as Markdown for a context file. */

export const cardName = (run: MemoryRun) => `${run.card.number ? `#${run.card.number} ` : ''}${run.card.title}`;

/** When and how a run went, as far as that is known. */
const facts = (run: MemoryRun) => [run.mode && (run.mode === 'plan' ? 'Plan' : 'Implement'), run.at?.slice(0, 10)].filter(Boolean).join(', ');

/** Why there is nothing, or less than usual, to show. */
const MEMORY_NOTICE: Record<Exclude<FolderMemory['status'], 'ready'>, string> = {
  off: 'This folder has no session of its own, so nothing is remembered for it. Turn on “Own session” under Folders to give it one.',
  none: 'Nothing remembered yet. The session begins with the first card in this folder.',
  gone: 'Claude Code has removed this session, as it does with old ones. The next card starts a new one that remembers nothing.',
  foreign: 'The session noted for this folder was started in another project, so it is not shown. Reset the session under Folders to start a new one.',
};

/** The same for the main session. */
const MAIN_MEMORY_NOTICE: typeof MEMORY_NOTICE = {
  ...MEMORY_NOTICE,
  off: 'The main session is switched off. What it remembers is kept for when you switch it on again.',
  none: 'Nothing remembered yet. The session begins with the first card.',
  foreign: 'The session noted here was started in another project, so it is not shown. Reset the session to start a new one.',
};

/** What to say instead of a memory, for this folder or the main session. */
export function memoryNotice(folder: Pick<Folder, 'id' | 'freshSession'>, status: Exclude<FolderMemory['status'], 'ready'>): string {
  // between two cards there is no session, and that is as it should be
  if (folder.freshSession && (status === 'none' || status === 'gone')) {
    return 'This session is reset after each card, so nothing is remembered between cards. While Claude works a card, you see here what it knows.';
  }
  return (folder.id === MAIN_SESSION ? MAIN_MEMORY_NOTICE : MEMORY_NOTICE)[status];
}

function onceEach(runs: readonly MemoryRun[]): MemoryRun[] {
  const seen = new Set<string>();
  return runs.filter((r) => {
    const key = r.card.id ?? r.id;
    return !seen.has(key) && seen.add(key);
  });
}

/** The cards a session knows in full, and those it knows only through a summary; each card once, newest first. */
export function remembered(runs: readonly MemoryRun[]): { known: MemoryRun[]; older: MemoryRun[] } {
  const known = onceEach(runs.filter((r) => r.inMemory));
  const ids = new Set(known.map((r) => r.card.id ?? r.id));
  return { known, older: onceEach(runs.filter((r) => !r.inMemory)).filter((r) => !ids.has(r.card.id ?? r.id)) };
}

export function cardsMarkdown(runs: readonly MemoryRun[]): string {
  return runs.map((r) => `- ${cardName(r)}${facts(r) ? ` (${facts(r)})` : ''}`).join('\n');
}

/** A run from its start. `steps`: also what Claude did, one line per call, and what its agents wrote. */
export function runMarkdown(run: MemoryRun, entries: readonly SessionEntry[], steps: boolean): string {
  const parts = [`## ${cardName(run)}`, ...(facts(run) ? [facts(run)] : [])];
  let calls: string[] = [];
  const flush = () => {
    if (calls.length) parts.push(calls.join('\n'));
    calls = [];
  };
  for (const entry of entries) {
    if (entry.subagent && !steps) continue;
    if (entry.kind === 'text' && entry.text?.trim()) {
      flush();
      parts.push(entry.subagent ? `Agent: ${entry.text.trim()}` : entry.text.trim());
    } else if (entry.kind === 'tool' && steps) {
      calls.push(`- ${entry.tool ?? 'Tool'}${entry.summary ? `: ${entry.summary.replace(/\s+/g, ' ')}` : ''}`);
    }
  }
  flush();
  return parts.join('\n\n');
}

/** Every entry of a run, oldest first. Stops early once `wanted` says no. */
export async function allEntries(api: Pick<Api, 'folderMemoryRun'>, folderId: string, runId: string, wanted: () => boolean): Promise<SessionEntry[]> {
  const pages: SessionEntry[][] = [];
  const seen = new Set<string>();
  let before: number | null = null;
  do {
    const page: Awaited<ReturnType<Api['folderMemoryRun']>> = await api.folderMemoryRun(folderId, runId, before);
    pages.unshift(page.entries.filter((e) => !seen.has(e.id) && seen.add(e.id)));
    // each page must lead further back
    if (page.before !== null && before !== null && page.before >= before) break;
    before = page.before;
  } while (before !== null && wanted());
  return pages.flat();
}

/** `name`, or with the next free number, among the files that are there. */
export function freeName(name: string, taken: readonly { name: string }[]): string {
  const typed = contextNameFrom(name);
  const wanted = isContextName(typed) ? typed : 'memory.md';
  let free = wanted;
  for (let n = 2; taken.some((f) => sameName(f.name, free)); n++) free = wanted.replace(/\.md$/, `-${n}.md`);
  return isContextName(free) ? free : freeName('memory.md', taken);
}
