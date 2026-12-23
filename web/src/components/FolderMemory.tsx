import { useCallback, useEffect, useRef, useState } from 'react';
import type { Api } from '../lib/api.ts';
import { cx, FOLDER_TONE, relativeTime } from '../lib/ui.ts';
import {
  EXCERPT_TOKENS,
  sameName,
  type Folder,
  type FolderMemory as Memory,
  type FolderSessionState,
  type MemoryRun,
  type SessionEntry,
} from '../lib/types.ts';
import { DocMarkdown } from './DocMarkdown.tsx';
import { FolderIcon } from './FolderGroup.tsx';
import { SessionRows } from './SessionFeed.tsx';

type Tab = 'knows' | 'history' | 'files';

const POLL_MS = 2_000;
const count = (n: number) => n.toLocaleString('en-US');
const cardName = (run: MemoryRun) => `${run.card.number ? `#${run.card.number} ` : ''}${run.card.title}`;

/** Why there is nothing, or less than usual, to show. */
const NOTICE: Record<Exclude<Memory['status'], 'ready'>, string> = {
  off: 'This folder has no session of its own, so nothing is remembered for it. Turn on “Own session” under Folders to give it one.',
  none: 'Nothing remembered yet. The session begins with the first card in this folder.',
  gone: 'Claude Code has removed this session, as it does with old ones. The next card starts a new one that remembers nothing.',
  foreign: 'The session noted for this folder was started in another project, so it is not shown. Reset the session under Folders to start a new one.',
};

/** What a folder's own session remembers. Looking costs nothing and changes nothing. */
export function FolderMemory({
  api,
  folder,
  session,
  onClose,
  onOpenCard,
  onOpenContext,
}: {
  api: Api;
  folder: Folder;
  session?: FolderSessionState;
  onClose: () => void;
  onOpenCard: (id: string) => void;
  /** Open the context view on a file just made from the summary. */
  onOpenContext: (name: string) => void;
}) {
  const [memory, setMemory] = useState<Memory | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('knows');
  const [loading, setLoading] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const found = await api.folderMemory(folder.id);
      if (!alive.current) return;
      setMemory(found);
      setError(null);
    } catch (err) {
      if (alive.current) setError((err as Error).message);
    } finally {
      if (alive.current) setLoading(false);
    }
  }, [api, folder.id]);

  // a reset gives the folder another session, or none
  useEffect(() => void load(), [load, folder.sessionId, folder.ownSession]);

  const writing = memory?.job.running ?? false;
  useEffect(() => {
    if (!writing) return;
    const timer = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(timer);
  }, [writing, load]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const attempt = async (work: () => Promise<unknown>) => {
    try {
      setError(null);
      await work();
    } catch (err) {
      if (alive.current) setError((err as Error).message);
    }
  };

  const saveAsContext = (text: string) =>
    attempt(async () => {
      const taken = (await api.context()).folders[folder.id] ?? [];
      let name = 'memory.md';
      for (let n = 2; taken.some((f) => sameName(f.name, name)); n++) name = `memory-${n}.md`;
      const made = await api.createContext(folder.id, name, `${text.trim()}\n`);
      onOpenContext(made.name);
    });

  const working = session?.status === 'running';
  const tabs: { id: Tab; label: string }[] = [
    { id: 'knows', label: 'What Claude knows' },
    { id: 'history', label: `History${memory?.runs.length ? ` · ${memory.runs.length}` : ''}` },
    ...(memory?.files.length ? [{ id: 'files' as const, label: `Project memory · ${memory.files.length}` }] : []),
  ];

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center p-4 sm:p-6" role="dialog" aria-modal="true" aria-label={`Memory of ${folder.name}`}>
      <div className="pk-scrim absolute inset-0" onClick={onClose} />
      <div className="relative flex h-[85vh] w-full max-w-[860px] flex-col overflow-hidden rounded-2xl border border-white/[0.07] bg-[var(--color-surface-1)] pk-panel">
        <header className="border-b border-[var(--color-line)] px-5 pt-4">
          <div className="flex items-center gap-2.5">
            <FolderIcon className={FOLDER_TONE[folder.color].text} />
            <h2 className="min-w-0 truncate text-[15px] font-semibold tracking-tight text-zinc-100">Memory of {folder.name}</h2>
            <button
              onClick={() => void load()}
              disabled={loading}
              title="Shows the session as it was when opened"
              className="ml-auto rounded-md px-2 py-1 text-[11.5px] text-zinc-500 hover:bg-white/5 hover:text-zinc-200 disabled:opacity-40"
            >
              Refresh
            </button>
            <button onClick={onClose} className="rounded-md p-1 text-zinc-500 hover:bg-white/5 hover:text-zinc-200" aria-label="Close">
              <svg viewBox="0 0 16 16" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.5">
                <path d="M4 4l8 8M12 4l-8 8" strokeLinecap="round" />
              </svg>
            </button>
          </div>
          <p className="mt-1 flex flex-wrap gap-x-3 text-[11.5px] text-zinc-500">
            {working && <span className="text-emerald-400">Working now</span>}
            {memory?.lastActivity && <span title={memory.lastActivity}>Last active {relativeTime(memory.lastActivity)}</span>}
            {memory?.tokens != null && (
              <span title="What Claude reads again with every step. If it is large and little of it matters, a reset under Folders saves tokens.">
                Holds about {count(memory.tokens)} tokens
              </span>
            )}
            <span>Only on this computer. Looking costs no tokens.</span>
          </p>
          <div className="mt-3 flex gap-1" role="tablist">
            {tabs.map((t) => (
              <button
                key={t.id}
                role="tab"
                aria-selected={tab === t.id}
                onClick={() => setTab(t.id)}
                className={cx(
                  '-mb-px border-b-2 px-2.5 py-1.5 text-[12px]',
                  tab === t.id ? 'border-sky-500 text-zinc-100' : 'border-transparent text-zinc-500 hover:text-zinc-200',
                )}
              >
                {t.label}
              </button>
            ))}
          </div>
        </header>

        {error && (
          <p className="border-b border-red-900/50 bg-red-950/40 px-5 py-2.5 text-[12px] text-red-200" role="alert">
            {error}
          </p>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {!memory ? (
            !error && <p className="text-[12px] text-zinc-600">Loading…</p>
          ) : (
            <>
              {memory.status !== 'ready' && (
                <p className="mb-4 rounded-lg border border-[var(--color-line)] px-4 py-3 text-[12.5px] leading-relaxed text-zinc-400">{NOTICE[memory.status]}</p>
              )}
              {tab === 'knows' && (
                <Knows
                  memory={memory}
                  onOpenCard={onOpenCard}
                  onSummarize={() => attempt(() => api.summarizeMemory(folder.id).then(load))}
                  onStop={() => attempt(() => api.stopMemorySummary(folder.id).then(load))}
                  onSave={saveAsContext}
                />
              )}
              {tab === 'history' && <History key={folder.sessionId} api={api} folderId={folder.id} memory={memory} onOpenCard={onOpenCard} />}
              {tab === 'files' && <Files memory={memory} />}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

const HEADING = 'mb-2 text-[10.5px] font-semibold tracking-wide text-zinc-500 uppercase';
const QUIET = 'rounded-md px-2 py-1 text-[11.5px] text-zinc-400 hover:bg-white/5 hover:text-zinc-100 disabled:opacity-40';

function Knows({
  memory,
  onOpenCard,
  onSummarize,
  onStop,
  onSave,
}: {
  memory: Memory;
  onOpenCard: (id: string) => void;
  onSummarize: () => Promise<void>;
  onStop: () => Promise<void>;
  onSave: (text: string) => Promise<void>;
}) {
  const known = onceEach(memory.runs.filter((r) => r.inMemory));
  const ids = new Set(known.map((r) => r.card.id ?? r.id));
  const older = onceEach(memory.runs.filter((r) => !r.inMemory)).filter((r) => !ids.has(r.card.id ?? r.id));
  const ready = memory.status === 'ready';
  return (
    <div className="flex flex-col gap-6">
      {(ready || memory.summary) && <Summary memory={memory} onSummarize={onSummarize} onStop={onStop} onSave={onSave} />}

      {ready && known.length > 0 && (
        <section aria-label="Cards in memory">
          <h3 className={HEADING}>{memory.compact ? 'Cards since Claude Code last summarized' : 'Cards it remembers in full'}</h3>
          <CardList runs={known} onOpenCard={onOpenCard} />
        </section>
      )}

      {memory.compact && (
        <section aria-label="Claude Code's own summary">
          <h3 className={HEADING}>Everything before that</h3>
          <p className="mb-2 text-[12px] leading-relaxed text-zinc-500">
            The conversation grew too long, so Claude Code replaced its older part with this summary
            {memory.compact.at && <> {relativeTime(memory.compact.at)}</>}. Of what came before, Claude knows only what it says here.
          </p>
          <details className="rounded-lg border border-[var(--color-line)]">
            <summary className="cursor-pointer px-3 py-2 text-[12px] text-zinc-400 select-none hover:text-zinc-200">Show Claude Code's summary</summary>
            <div className="border-t border-[var(--color-line)] px-4 py-3">
              <DocMarkdown>{memory.compact.text}</DocMarkdown>
            </div>
          </details>
          {older.length > 0 && (
            <div className="mt-3">
              <p className="mb-1.5 text-[11.5px] text-zinc-500">Cards known only through that summary:</p>
              <CardList runs={older} onOpenCard={onOpenCard} faint />
            </div>
          )}
        </section>
      )}
    </div>
  );
}

function onceEach(runs: MemoryRun[]): MemoryRun[] {
  const seen = new Set<string>();
  return runs.filter((r) => {
    const key = r.card.id ?? r.id;
    return !seen.has(key) && seen.add(key);
  });
}

function CardList({ runs, onOpenCard, faint = false }: { runs: MemoryRun[]; onOpenCard: (id: string) => void; faint?: boolean }) {
  return (
    <ul className={cx('flex flex-col gap-0.5', faint && 'opacity-60')}>
      {runs.map((r) => (
        <li key={r.id} className="flex items-baseline gap-2 text-[12.5px]">
          {r.card.exists ? (
            <button onClick={() => onOpenCard(r.card.id!)} className="min-w-0 truncate text-left text-zinc-300 hover:text-sky-300">
              {cardName(r)}
            </button>
          ) : (
            <span className="min-w-0 truncate text-zinc-500">{cardName(r)} (no longer on the board)</span>
          )}
          {r.at && <span className="ml-auto shrink-0 text-[11px] text-zinc-600">{relativeTime(r.at)}</span>}
        </li>
      ))}
    </ul>
  );
}

function Summary({
  memory,
  onSummarize,
  onStop,
  onSave,
}: {
  memory: Memory;
  onSummarize: () => Promise<void>;
  onStop: () => Promise<void>;
  onSave: (text: string) => Promise<void>;
}) {
  const { summary, job } = memory;
  const box = useRef<HTMLDivElement>(null);
  const [marked, setMarked] = useState('');
  const [busy, setBusy] = useState(false);
  const ready = memory.status === 'ready';

  useEffect(() => {
    const onSelect = () => {
      const selection = document.getSelection();
      const inside = selection && box.current && selection.anchorNode && selection.focusNode && box.current.contains(selection.anchorNode) && box.current.contains(selection.focusNode);
      setMarked(inside ? selection.toString().trim() : '');
    };
    document.addEventListener('selectionchange', onSelect);
    return () => document.removeEventListener('selectionchange', onSelect);
  }, []);

  const during = (work: () => Promise<void>) => {
    setBusy(true);
    void work().finally(() => setBusy(false));
  };
  const cost = `Reads up to about ${count(EXCERPT_TOKENS)} tokens of the session, plus what Claude Code itself needs. The folder's session is not touched.`;

  return (
    <section aria-label="Summary">
      <h3 className={HEADING}>Summary</h3>
      {summary && (
        <>
          <div ref={box} className="rounded-lg border border-[var(--color-line)] px-4 py-3">
            <DocMarkdown>{summary.text}</DocMarkdown>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-zinc-500">
            <span title={summary.at}>Written {relativeTime(summary.at)}</span>
            {summary.stale && <span className="text-amber-300">Out of date: Claude has worked on since</span>}
            <button
              // keep the selection it is about
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => during(() => onSave(marked || summary.text))}
              disabled={busy}
              title="Makes a new context file of this folder, which stays when the session is reset"
              className={cx(QUIET, 'ml-auto')}
            >
              {marked ? 'Save selection as context file' : 'Save as context file'}
            </button>
          </div>
        </>
      )}
      {ready &&
        (job.running ? (
          <p className="mt-2 flex items-center gap-2 text-[12px] text-zinc-400" role="status">
            <span className="pk-live size-1.5 rounded-full bg-emerald-400" /> Claude is writing a summary…
            <button onClick={() => during(onStop)} className={QUIET}>
              Cancel
            </button>
          </p>
        ) : (
          <div className="mt-2">
            {!summary && (
              <p className="mb-2 text-[12.5px] leading-relaxed text-zinc-400">
                Have Claude write down what this session knows: decisions, important files, open points and what you prefer.
              </p>
            )}
            <div className="flex flex-wrap items-center gap-3">
              <button
                onClick={() => during(onSummarize)}
                disabled={busy}
                className="rounded-md bg-sky-500 px-3 py-1.5 text-[12px] font-medium text-sky-950 transition hover:bg-sky-400 disabled:opacity-40"
              >
                {summary ? 'Write it again' : 'Write a summary'}
              </button>
              <span className="min-w-0 flex-1 text-[11px] leading-relaxed text-zinc-500">{cost}</span>
            </div>
            {job.error && <p className="mt-2 text-[12px] text-red-400">{job.error}</p>}
          </div>
        ))}
    </section>
  );
}

function History({ api, folderId, memory, onOpenCard }: { api: Api; folderId: string; memory: Memory; onOpenCard: (id: string) => void }) {
  if (!memory.runs.length) return <p className="text-[12.5px] text-zinc-600 italic">No cards have been worked in this session.</p>;
  return (
    <ol className="flex flex-col gap-2">
      {memory.runs.map((run) => (
        <li key={run.id}>
          <RunDetails api={api} folderId={folderId} run={run} faint={memory.status === 'ready' && !run.inMemory} onOpenCard={onOpenCard} />
        </li>
      ))}
    </ol>
  );
}

/** One run, read when it is opened, its end first. */
function RunDetails({ api, folderId, run, faint, onOpenCard }: { api: Api; folderId: string; run: MemoryRun; faint: boolean; onOpenCard: (id: string) => void }) {
  const [entries, setEntries] = useState<SessionEntry[] | null>(null);
  const [before, setBefore] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = async (from: number | null) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const page = await api.folderMemoryRun(folderId, run.id, from);
      setEntries((current) => {
        const seen = new Set((current ?? []).map((e) => e.id));
        return [...page.entries.filter((e) => !seen.has(e.id)), ...(current ?? [])];
      });
      setBefore(page.before);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <details
      className="rounded-md border border-[var(--color-line)]"
      onToggle={(e) => (e.currentTarget as HTMLDetailsElement).open && entries === null && void load(null)}
    >
      <summary className="cursor-pointer px-3 py-2 text-[12.5px] text-zinc-300 select-none hover:text-zinc-100">
        {cardName(run)}
        {!run.card.exists && <span className="text-zinc-600"> (no longer on the board)</span>}
        <span className="text-[11px] text-zinc-500">
          {run.mode && <> · {run.mode === 'plan' ? 'Plan' : 'Implement'}</>}
          {run.at && <span title={run.at}> · {relativeTime(run.at)}</span>}
          {faint && <> · known only through Claude Code's summary</>}
        </span>
      </summary>
      <div className="border-t border-[var(--color-line)] px-3 py-3">
        {run.card.exists && (
          <button onClick={() => onOpenCard(run.card.id!)} className="mb-3 text-[11.5px] text-sky-300 hover:text-sky-200">
            Open card
          </button>
        )}
        {before !== null && (
          <button onClick={() => void load(before)} disabled={busy} className={cx(QUIET, 'mb-3 block')}>
            {busy ? 'Loading…' : 'Load earlier'}
          </button>
        )}
        {entries === null && !error ? (
          <p className="text-[12px] text-zinc-600">Loading…</p>
        ) : (
          <SessionRows entries={entries ?? []} clipped={false} error={error} empty="Nothing to show for this run." />
        )}
      </div>
    </details>
  );
}

function Files({ memory }: { memory: Memory }) {
  return (
    <>
      <p className="mb-3 text-[12px] leading-relaxed text-zinc-500">
        Claude Code wrote these notes itself. They count for the whole project, not just this folder, and can only be read here.
      </p>
      <ul className="flex flex-col gap-2">
        {memory.files.map((f) => (
          <li key={f.name}>
            <details className="rounded-md border border-[var(--color-line)]">
              <summary className="cursor-pointer px-3 py-2 font-mono text-[12px] text-zinc-300 select-none hover:text-zinc-100">{f.name}</summary>
              <div className="border-t border-[var(--color-line)] px-4 py-3">
                <DocMarkdown>{f.text}</DocMarkdown>
                {f.cut && <p className="mt-2 text-[11px] text-zinc-600">The rest of this file is not shown.</p>}
              </div>
            </details>
          </li>
        ))}
      </ul>
    </>
  );
}
