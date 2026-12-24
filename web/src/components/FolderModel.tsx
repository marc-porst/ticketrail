import { useState } from 'react';
import { MODEL_ALIASES, modelLabel, type Folder, type Task } from '../lib/types.ts';
import type { FolderChanges } from './FoldersModal.tsx';

const OTHER = 'other…';
const isAlias = (model: string) => (MODEL_ALIASES as readonly string[]).includes(model);
const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

/** The model that worked the latest card of the folder's present session, as its transcript had it. */
function lastUsed(folder: Folder, tasks: readonly Task[]): string | null {
  const mine = tasks.filter((t) => t.model && t.startedAt && folder.sessionId && t.session?.id === folder.sessionId);
  return mine.sort((a, b) => b.startedAt!.localeCompare(a.startedAt!))[0]?.model ?? null;
}

/** Which model a folder's own session runs on. */
export function FolderModel({
  folder,
  tasks,
  running,
  onUpdate,
}: {
  folder: Folder;
  tasks: readonly Task[];
  running: boolean;
  onUpdate: (changes: FolderChanges) => Promise<unknown>;
}) {
  // an older server sends no model
  const model = folder.model ?? null;
  const [typing, setTyping] = useState(false);
  const [draft, setDraft] = useState('');
  const [refused, setRefused] = useState(false);
  const [changed, setChanged] = useState(false);
  const last = lastUsed(folder, tasks);

  const save = async (next: string | null) => {
    if (next === model) return setTyping(false);
    // null means the board refused it: keep what was typed, so it can be corrected
    const ok = (await onUpdate({ model: next })) !== null;
    setRefused(!ok);
    if (!ok) return;
    setTyping(false);
    setChanged(true);
  };

  return (
    <div className="flex w-full flex-col gap-1">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <label className="flex items-center gap-2">
          Model
          <select
            value={typing ? OTHER : (model ?? '')}
            onChange={(e) => {
              setRefused(false);
              if (e.target.value === OTHER) {
                setDraft(model && !isAlias(model) ? model : '');
                setTyping(true);
              } else void save(e.target.value || null);
            }}
            aria-label={`Model for ${folder.name}`}
            className="max-w-[240px] rounded-md border border-[var(--color-line)] bg-[var(--color-surface-0)] px-1.5 py-1 text-zinc-200 outline-none focus:border-sky-500"
          >
            <option value="">Default (as set in Claude Code)</option>
            {MODEL_ALIASES.map((alias) => (
              <option key={alias} value={alias}>
                {capital(alias)}
              </option>
            ))}
            {model && !isAlias(model) && <option value={model}>{model}</option>}
            <option value={OTHER}>Other model…</option>
          </select>
        </label>
        {last && (
          <span className="text-zinc-600" title={`${last} worked this folder's latest card`}>
            Last used: {modelLabel(last)}
          </span>
        )}
      </div>

      {typing && (
        <form
          className="flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (draft.trim()) void save(draft.trim());
          }}
        >
          <input
            autoFocus
            value={draft}
            onChange={(e) => (setDraft(e.target.value), setRefused(false))}
            onKeyDown={(e) => {
              if (e.key !== 'Escape') return;
              e.stopPropagation();
              e.nativeEvent.stopImmediatePropagation();
              setTyping(false);
            }}
            placeholder="claude-sonnet-5-6"
            aria-label={`Name of the model for ${folder.name}`}
            aria-invalid={refused}
            spellCheck={false}
            className="min-w-0 flex-1 rounded-md border border-[var(--color-line)] bg-transparent px-2 py-1 font-mono text-zinc-100 placeholder:text-zinc-600 focus:border-sky-500 focus:outline-none"
          />
          <button type="submit" disabled={!draft.trim()} className="rounded px-1.5 py-0.5 text-sky-300 hover:bg-white/5 disabled:opacity-40">
            Use
          </button>
          <button type="button" onClick={() => setTyping(false)} className="rounded px-1.5 py-0.5 hover:bg-white/5 hover:text-zinc-200">
            Cancel
          </button>
        </form>
      )}
      {refused && <p className="text-red-400/90">That is not a model name.</p>}
      {changed && !refused && (running || folder.sessionId) && (
        <p className="leading-relaxed text-zinc-500" role="status">
          {running ? 'The card in work is finished first; the change counts from the next one.' : 'Counts from the next card.'}
          {folder.sessionId && ' The new model then reads the whole conversation once, which costs extra tokens if it is long.'}
        </p>
      )}
    </div>
  );
}
