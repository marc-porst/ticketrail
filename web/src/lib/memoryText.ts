import type { Api } from './api.ts';
import { contextNameFrom, isContextName, sameName, type MemoryRun, type SessionEntry } from './types.ts';

/** What the memory view shows, as Markdown for a context file. */

export const cardName = (run: MemoryRun) => `${run.card.number ? `#${run.card.number} ` : ''}${run.card.title}`;

/** When and how a run went, as far as that is known. */
const facts = (run: MemoryRun) => [run.mode && (run.mode === 'plan' ? 'Plan' : 'Implement'), run.at?.slice(0, 10)].filter(Boolean).join(', ');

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
