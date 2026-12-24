import { useEffect, useRef, useState } from 'react';
import type { Api } from '../lib/api.ts';
import { freeName } from '../lib/memoryText.ts';
import { cx } from '../lib/ui.ts';
import {
  CONTEXT_TOKENS_WARN,
  MAIN_SESSION,
  MAX_CONTEXT_BYTES,
  PROJECT_SCOPE,
  contextNameFrom,
  estimateTokens,
  isContextName,
  sameName,
  type ContextListing,
  type Folder,
} from '../lib/types.ts';

/** A piece of the memory on its way into a file. */
export interface Passage {
  title: string;
  /** The file name to suggest. */
  name: string;
  /** The same thing in more or less detail; the first is what is offered. */
  versions: { label: string; text: string }[];
  note?: string;
}

const count = (n: number) => n.toLocaleString('en-US');
const FIELD = 'w-full rounded-md border border-[var(--color-line)] bg-[var(--color-surface-0)] px-2.5 py-1.5 text-[12.5px] text-zinc-200 outline-none focus:border-sky-500/60';
const LABEL = 'mb-1.5 text-[11px] font-medium text-zinc-500';

/** Copies a passage into a new context file, or to the end of one. Nothing here overwrites anything. */
export function SaveMemory({
  api,
  folder,
  passage,
  working,
  resetAfter = false,
  onClose,
  onSaved,
}: {
  api: Api;
  folder: Folder;
  passage: Passage;
  /** The folder's session is on a card right now. */
  working: boolean;
  /** Offer the reset as already chosen: saving is the step before it. */
  resetAfter?: boolean;
  onClose: () => void;
  onSaved: (name: string, scope: string) => void;
}) {
  const [listing, setListing] = useState<ContextListing | null>(null);
  const [drafts, setDrafts] = useState(() => passage.versions.map((v) => v.text.trim()));
  const [version, setVersion] = useState(0);
  const [scope, setScope] = useState(folder.id === MAIN_SESSION ? PROJECT_SCOPE : folder.id);
  /** What the user typed; until then a free name is suggested. */
  const [typed, setTyped] = useState<string | null>(null);
  /** The file to append to, or null for a new one. */
  const [target, setTarget] = useState<string | null>(null);
  const [reset, setReset] = useState(resetAfter);
  /** Written, but the reset after it failed. It must not be written a second time. */
  const [saved, setSaved] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const editor = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    editor.current?.focus({ preventScroll: true });
    editor.current?.setSelectionRange(0, 0);
  }, []);

  useEffect(() => {
    let live = true;
    api.context().then(
      (found) => live && setListing(found),
      (err: Error) => live && setError(err.message),
    );
    return () => void (live = false);
  }, [api]);

  const files = (scope === PROJECT_SCOPE ? listing?.project : listing?.folders[scope]) ?? [];
  const open = files.filter((f) => !f.readonly);
  const file = open.find((f) => f.name === target) ?? null;
  const name = typed ?? freeName(passage.name, files);
  const newName = contextNameFrom(name);
  const taken = !file && files.some((f) => sameName(f.name, newName));

  const text = drafts[version];
  const tokens = estimateTokens(text.trim());
  const withFile = tokens + (file?.tokens ?? 0);
  const tooLarge = new TextEncoder().encode(text).length >= MAX_CONTEXT_BYTES;
  const always = !file || file.mode === 'always';
  const ready = listing !== null && text.trim() !== '' && !tooLarge && (file !== null || (isContextName(newName) && !taken));
  const edited = drafts.some((d, i) => d !== passage.versions[i].text.trim());

  const leave = () => {
    if (saving) return;
    if (saved) onSaved(saved, scope);
    else if (edited && !leaving) setLeaving(true);
    else onClose();
  };
  const leaveNow = useRef(leave);
  leaveNow.current = leave;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && leaveNow.current();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const save = async () => {
    if (saving || !(ready || saved)) return;
    setSaving(true);
    setError(null);
    let done = saved;
    try {
      if (!done) {
        const raw = `${text.trim()}\n`;
        done = (file ? await api.appendContext(scope, file.name, raw) : await api.createContext(scope, newName, raw)).name;
      }
      // only once the text is safe
      if (reset) await api.updateFolder(folder.id, { resetSession: true });
      onSaved(done, scope);
    } catch (err) {
      if (done) {
        setSaved(done);
        setError(`Saved in ${done}, but the session was not reset: ${(err as Error).message}`);
        setSaving(false);
        return;
      }
      setError((err as Error).message);
      setSaving(false);
      // the files may have changed since the dialog opened
      api.context().then(setListing, () => {});
    }
  };

  const everyCard = scope === PROJECT_SCOPE ? 'every card of the project' : `every card in ${folder.name}`;
  const effect = !file
    ? `A new file is set to Always: its text goes with ${everyCard}. You can change that under Context.`
    : file.mode === 'always'
      ? `${file.name} goes with ${everyCard}: about ${count(withFile)} tokens with this text.`
      : file.mode === 'on-demand'
        ? `${file.name} is set to On demand: Claude reads it when it helps.`
        : `${file.name} is switched off: Claude does not get it until you turn it on under Context.`;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6" role="dialog" aria-modal="true" aria-label="Save as context file">
      <div className="pk-scrim absolute inset-0" onClick={leave} />
      <div className="relative flex max-h-[85vh] w-full max-w-[720px] flex-col overflow-hidden rounded-2xl border border-white/[0.07] bg-[var(--color-surface-1)] pk-panel">
        <header className="border-b border-[var(--color-line)] px-5 py-3.5">
          <h2 className="truncate text-[14px] font-semibold tracking-tight text-zinc-100">Save as context file: {passage.title}</h2>
          <p className="mt-0.5 text-[11.5px] text-zinc-500">A plain copy: no Claude run, no tokens.{!reset && " The session's memory stays as it is."}</p>
        </header>

        {error && (
          <p className="border-b border-red-900/50 bg-red-950/40 px-5 py-2.5 text-[12px] text-red-200" role="alert">
            {error}
          </p>
        )}

        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div role="radiogroup" aria-label="Applies to">
              <p className={LABEL}>Applies to</p>
              <div className="flex gap-1.5">
                {[
                  // the main session works cards of many folders: what it knows can only go to all
                  ...(folder.id === MAIN_SESSION ? [] : [{ id: folder.id, label: 'This folder' }]),
                  { id: PROJECT_SCOPE, label: 'Whole project' },
                ].map((s) => (
                  <button
                    key={s.id}
                    role="radio"
                    aria-checked={scope === s.id}
                    onClick={() => (setScope(s.id), setTarget(null))}
                    className={cx(
                      'flex-1 rounded-md border px-2.5 py-1.5 text-[12.5px]',
                      scope === s.id ? 'border-sky-500/60 bg-sky-500/10 text-zinc-100' : 'border-[var(--color-line)] text-zinc-400 hover:text-zinc-200',
                    )}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            </div>
            <label className="block">
              <span className={cx(LABEL, 'block')}>Save to</span>
              <select value={file?.name ?? ''} onChange={(e) => setTarget(e.target.value || null)} className={FIELD}>
                <option value="">A new file</option>
                {open.map((f) => (
                  <option key={f.name} value={f.name}>
                    Append to {f.name}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {file ? (
            <p className="text-[11.5px] text-zinc-500">The text is added at the end of {file.name}. What is in it stays.</p>
          ) : (
            <label className="block">
              <span className={cx(LABEL, 'block')}>File name</span>
              <input value={name} onChange={(e) => setTyped(e.target.value)} spellCheck={false} className={cx(FIELD, 'font-mono')} />
              {taken ? (
                <span className="mt-1 block text-[11.5px] text-amber-300">This file is already there. Choose another name, or append to it.</span>
              ) : (
                !isContextName(newName) && (
                  <span className="mt-1 block text-[11.5px] text-amber-300">Use letters, digits, spaces, “.”, “_” and “-”, beginning with a letter or digit.</span>
                )
              )}
            </label>
          )}

          <div className="flex flex-col">
            <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-medium text-zinc-500">Text</span>
              {passage.versions.length > 1 && (
                <span role="radiogroup" aria-label="What to include" className="ml-auto flex flex-wrap gap-1">
                  {passage.versions.map((v, i) => (
                    <button
                      key={v.label}
                      role="radio"
                      aria-checked={i === version}
                      onClick={() => setVersion(i)}
                      className={cx('rounded-md px-2 py-0.5 text-[11.5px]', i === version ? 'bg-white/10 text-zinc-100' : 'text-zinc-500 hover:text-zinc-200')}
                    >
                      {v.label}
                    </button>
                  ))}
                </span>
              )}
            </div>
            <textarea
              ref={editor}
              aria-label="Text to save"
              value={text}
              onChange={(e) => {
                const value = e.target.value;
                setLeaving(false);
                setDrafts((all) => all.map((d, i) => (i === version ? value : d)));
              }}
              className={cx(FIELD, 'h-[34vh] resize-y font-mono leading-relaxed')}
            />
            {passage.note && <p className="mt-1.5 text-[11.5px] text-zinc-500">{passage.note}</p>}
          </div>

          {folder.sessionId && (
            <div>
              <label className="flex w-fit items-center gap-2 text-[12.5px] text-zinc-300">
                <input type="checkbox" checked={reset} disabled={saving || saved !== null} onChange={(e) => setReset(e.target.checked)} className="accent-sky-500" />
                Reset {folder.id === MAIN_SESSION ? 'the main' : "this folder's"} session after saving
              </label>
              {reset && (
                <p className="mt-1.5 pl-5 text-[11.5px] leading-relaxed text-amber-200/90">
                  The session forgets everything, not only this text. The written summary and what you allowed “for this session” go too. The file
                  stays{always ? ', and a new session gets it with its first card.' : ', but it is not set to Always, so a new session does not get its text by itself.'}
                  {working && ' Claude is working right now: that run goes on, and the next one starts fresh.'}
                </p>
              )}
            </div>
          )}
        </div>

        <footer className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-[var(--color-line)] px-5 py-3">
          {saved ? (
            <>
              <span className="min-w-0 flex-1 text-[12px] text-zinc-400">The text is saved. Only the reset is left.</span>
              <button onClick={leave} disabled={saving} className="rounded-md px-2.5 py-1.5 text-[12px] text-zinc-400 hover:text-zinc-100 disabled:opacity-40">
                Open the file without a reset
              </button>
              <button
                onClick={() => void save()}
                disabled={saving}
                className="rounded-md bg-sky-500 px-3 py-1.5 text-[12px] font-medium text-sky-950 transition hover:bg-sky-400 disabled:opacity-40"
              >
                Try the reset again
              </button>
            </>
          ) : leaving ? (
            <>
              <span className="min-w-0 flex-1 text-[12px] text-amber-200">Discard what you changed in the text?</span>
              <button onClick={() => setLeaving(false)} className="rounded-md px-2.5 py-1.5 text-[12px] text-zinc-400 hover:text-zinc-100">
                Keep editing
              </button>
              <button onClick={onClose} className="rounded-md bg-amber-400/15 px-2.5 py-1.5 text-[12px] font-medium text-amber-200 hover:bg-amber-400/25">
                Discard
              </button>
            </>
          ) : (
            <>
              <div className="min-w-0 flex-1 basis-64 text-[11.5px] leading-relaxed text-zinc-500">
                <p className={cx(tooLarge ? 'text-red-300' : always && withFile > CONTEXT_TOKENS_WARN && 'text-amber-300')}>
                  About {count(tokens)} tokens
                  {tooLarge
                    ? `. Too long: a context file holds at most ${MAX_CONTEXT_BYTES / 1024} KB. Shorten the text.`
                    : always && withFile > CONTEXT_TOKENS_WARN && '. That is a lot to send along; shorten it, or set the file to On demand.'}
                </p>
                <p>{effect}</p>
              </div>
              <button onClick={leave} disabled={saving} className="rounded-md px-2.5 py-1.5 text-[12px] text-zinc-400 hover:text-zinc-100 disabled:opacity-40">
                Cancel
              </button>
              <button
                onClick={() => void save()}
                disabled={!ready || saving}
                className="rounded-md bg-sky-500 px-3 py-1.5 text-[12px] font-medium text-sky-950 transition hover:bg-sky-400 disabled:opacity-40"
              >
                {saving ? 'Saving…' : `${file ? 'Append' : 'Create file'}${reset ? ' and reset' : ''}`}
              </button>
            </>
          )}
        </footer>
      </div>
    </div>
  );
}
