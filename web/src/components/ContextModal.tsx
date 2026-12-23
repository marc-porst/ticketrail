import { useCallback, useEffect, useRef, useState } from 'react';
import type { Api } from '../lib/api.ts';
import { FOLDER_TONE, cx } from '../lib/ui.ts';
import {
  CLAUDE_MD,
  CLAUDE_MD_LINES,
  CONTEXT_TEMPLATES,
  CONTEXT_TOKENS_WARN,
  contextNameFrom,
  estimateTokens,
  hasHints,
  isContextName,
  PROJECT_SCOPE,
  sameName,
  textForClaude,
  tokensPerCard,
  type ContextDoc,
  type ContextListing,
  type ContextMode,
  type ContextSummary,
  type Folder,
} from '../lib/types.ts';
import { FolderIcon } from './FolderGroup.tsx';
import { MarkdownEditor } from './MarkdownEditor.tsx';

const MODE_LABELS: Record<ContextMode, string> = { always: 'Always', 'on-demand': 'On demand', off: 'Off' };
const MODE_HINTS: Record<ContextMode, string> = {
  always: 'Claude gets the text with the card',
  'on-demand': 'Claude is told what the file is about and reads it when it helps',
  off: 'Claude is told nothing about it',
};

const count = (n: number) => n.toLocaleString('en-US');

/**
 * The Markdown files Claude gets with cards: the project's, and each folder's
 * for that folder's cards only. Create, write, rename, switch off, delete.
 */
export function ContextModal({
  api,
  folders,
  initialScope = PROJECT_SCOPE,
  initialName,
  onClose,
  onChanged,
}: {
  api: Api;
  folders: Folder[];
  /** The folder it was opened from, or the project. */
  initialScope?: string;
  /** The file to open there; the first one otherwise. */
  initialName?: string;
  onClose: () => void;
  onChanged?: (listing: ContextListing) => void;
}) {
  const [listing, setListing] = useState<ContextListing | null>(null);
  const [scope, setScope] = useState(initialScope);
  const [doc, setDoc] = useState<ContextDoc | null>(null);
  const [draft, setDraft] = useState('');
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Something that would throw away unsaved text, held until the user says so. */
  const [pendingLeave, setPendingLeave] = useState<(() => void) | null>(null);
  /** The last file asked for: a slower answer for an earlier one is dropped. */
  const wanted = useRef(0);

  const dirty = doc !== null && draft !== doc.raw;
  const dirtyNow = useRef(dirty);
  dirtyNow.current = dirty;

  const reload = useCallback(async () => {
    try {
      const found = await api.context();
      // an older server answers this route with something else
      if (!Array.isArray(found?.project)) return null;
      setListing(found);
      onChanged?.(found);
      return found;
    } catch (err) {
      setError((err as Error).message);
      return null;
    }
  }, [api, onChanged]);

  const show = useCallback((next: ContextDoc | null) => {
    setDoc(next);
    setDraft(next?.raw ?? '');
    setAdding(false);
    setRenaming(false);
    setConfirmDelete(false);
    setConflict(false);
  }, []);

  const open = useCallback(
    async (file: Pick<ContextSummary, 'scope' | 'name'>, onlyIfClean = false) => {
      const ticket = ++wanted.current;
      try {
        const loaded = await api.contextFile(file.scope, file.name);
        if (ticket !== wanted.current || (onlyIfClean && dirtyNow.current)) return;
        setScope(file.scope);
        show(loaded);
      } catch (err) {
        if (ticket === wanted.current) setError((err as Error).message);
      }
    },
    [api, show],
  );

  useEffect(() => {
    void reload().then((found) => {
      const files = initialScope === PROJECT_SCOPE ? found?.project : found?.folders[initialScope];
      if (files?.length) void open(files.find((f) => f.name === initialName) ?? files[0]);
    });
  }, [reload, open, initialScope, initialName]);

  // an editor (or Claude) may have touched the files while we were away
  useEffect(() => {
    const onFocus = () => {
      void reload();
      if (doc && !dirty && !renaming && !confirmDelete) void open(doc, true);
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [reload, open, doc, dirty, renaming, confirmDelete]);

  // closing or reloading the page would lose the text too
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const leave = useCallback(
    (action: () => void) => {
      if (dirty) setPendingLeave(() => action);
      else action();
    },
    [dirty],
  );

  const attempt = async (work: () => Promise<void>) => {
    try {
      setError(null);
      await work();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const save = useCallback(
    async (force = false) => {
      if (!doc || saving || doc.readonly) return;
      setSaving(true);
      try {
        // what is typed while it saves stays in the editor, unsaved
        setDoc(await api.saveContext(doc.scope, doc.name, draft, doc.version, force));
        setConflict(false);
        setError(null);
        void reload();
      } catch (err) {
        if ((err as { status?: number }).status === 409) setConflict(true);
        else setError((err as Error).message);
      } finally {
        setSaving(false);
      }
    },
    [api, doc, draft, saving, reload],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (dirty) void save();
        return;
      }
      if (e.key !== 'Escape') return;
      if (pendingLeave) return setPendingLeave(null);
      if (confirmDelete) return setConfirmDelete(false);
      if (renaming) return setRenaming(false);
      if (adding) return setAdding(false);
      leave(onClose);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [save, leave, onClose, dirty, pendingLeave, confirmDelete, renaming, adding]);

  const create = (typed: string, raw: string) =>
    attempt(async () => {
      const made = await api.createContext(scope, typed, raw);
      wanted.current++;
      show(made);
      await reload();
    });

  const change = (changes: { name?: string; mode?: ContextMode }) =>
    attempt(async () => {
      if (!doc) return;
      const changed = await api.changeContext(doc.scope, doc.name, changes);
      // the text and version stay what the editor loaded, so a change on disk still shows as a conflict
      setDoc({ ...changed, raw: doc.raw, version: doc.version });
      setRenaming(false);
      await reload();
    });

  const remove = () =>
    attempt(async () => {
      if (!doc) return;
      await api.deleteContext(doc.scope, doc.name);
      show(null);
      const found = await reload();
      const rest = doc.scope === PROJECT_SCOPE ? found?.project : found?.folders[doc.scope];
      if (rest?.length) void open(rest[0]);
    });

  const scopes = [
    { id: PROJECT_SCOPE, name: 'Project', files: listing?.project ?? [], folder: null as Folder | null },
    ...folders.map((folder) => ({ id: folder.id, name: folder.name, files: listing?.folders[folder.id] ?? [], folder: folder as Folder | null })),
  ];
  const here = scopes.find((s) => s.id === scope) ?? scopes[0];
  const projectTokens = tokensPerCard(listing?.project ?? []);
  const cardTokens = projectTokens + (here.folder ? tokensPerCard(here.files) : 0);
  const taken = (name: string) => here.files.some((f) => sameName(f.name, name));

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center p-4 sm:p-6" role="dialog" aria-modal="true" aria-label="Context">
      <div className="pk-scrim absolute inset-0" onClick={() => leave(onClose)} />

      <div className="relative flex h-[85vh] w-full max-w-[1200px] flex-col overflow-hidden rounded-2xl border border-white/[0.07] bg-[var(--color-surface-1)] pk-panel">
        <header className="flex items-baseline gap-3 border-b border-[var(--color-line)] px-5 py-4">
          <h2 className="text-[15px] font-semibold tracking-tight text-zinc-100">Context</h2>
          <p className="hidden text-[11px] text-zinc-600 sm:block">
            What Claude should always know: for every card, or only for the cards of one folder. Changes count from the next card.
          </p>
          <button
            onClick={() => leave(onClose)}
            className="ml-auto rounded-md p-1 text-zinc-500 hover:bg-white/5 hover:text-zinc-200"
            aria-label="Close"
          >
            <svg viewBox="0 0 16 16" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.5">
              <path d="M4 4l8 8M12 4l-8 8" strokeLinecap="round" />
            </svg>
          </button>
        </header>

        {error && (
          <div className="flex items-start gap-3 border-b border-red-900/50 bg-red-950/40 px-5 py-2.5 text-[12px] leading-relaxed text-red-200" role="alert">
            <span className="min-w-0 flex-1">{error}</span>
            <button onClick={() => setError(null)} className="shrink-0 text-red-300 hover:text-red-100">
              Dismiss
            </button>
          </div>
        )}

        {pendingLeave && (
          <div className="flex items-center gap-3 border-b border-amber-900/50 bg-amber-950/30 px-5 py-2.5 text-[12px] text-amber-100">
            <span className="min-w-0 flex-1">You have unsaved changes to {doc?.name}.</span>
            <button
              onClick={() => {
                setPendingLeave(null);
                setDraft(doc?.raw ?? '');
                pendingLeave();
              }}
              className="rounded-md bg-amber-400/15 px-2 py-1 text-[11px] font-medium text-amber-200 hover:bg-amber-400/25"
            >
              Discard changes
            </button>
            <button onClick={() => setPendingLeave(null)} className="text-[11px] text-amber-300/80 hover:text-amber-100">
              Keep editing
            </button>
          </div>
        )}

        <div className="flex min-h-0 flex-1">
          <aside className="flex w-[260px] shrink-0 flex-col border-r border-[var(--color-line)] bg-[var(--color-surface-0)]/40">
            <div className="min-h-0 flex-1 overflow-y-auto p-2">
              {scopes.map((s) => (
                <section key={s.id} aria-label={s.folder ? `Folder ${s.name}` : 'Project'} className="mb-3">
                  <div className={cx('flex items-center gap-1.5 rounded-lg px-2 py-1', s.id === scope && 'bg-white/[0.03]')}>
                    {s.folder && <FolderIcon className={FOLDER_TONE[s.folder.color].text} />}
                    <span className="min-w-0 flex-1 truncate text-[11.5px] font-medium text-zinc-400">{s.name}</span>
                    <button
                      onClick={() =>
                        leave(() => {
                          wanted.current++;
                          setScope(s.id);
                          show(null);
                          setAdding(true);
                        })
                      }
                      disabled={!listing}
                      aria-label={`New file for ${s.folder ? s.name : 'the project'}`}
                      title="New file"
                      className="rounded px-1.5 text-[14px] leading-none text-zinc-500 hover:bg-white/10 hover:text-zinc-100 disabled:opacity-40"
                    >
                      +
                    </button>
                  </div>
                  <ul>
                    {s.files.map((f) => {
                      const current = doc?.scope === f.scope && doc.name === f.name;
                      return (
                        <li key={f.name}>
                          <button
                            onClick={() => leave(() => void open(f))}
                            aria-current={current ? 'true' : undefined}
                            className={cx(
                              'flex w-full items-baseline gap-2 rounded-lg px-2.5 py-1.5 text-left transition',
                              current ? 'bg-white/[0.07]' : 'hover:bg-white/[0.04]',
                              f.mode === 'off' && 'opacity-50',
                            )}
                          >
                            <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-zinc-200">{f.name}</span>
                            <span className="shrink-0 text-[10px] text-zinc-600">
                              {f.mode === 'always' ? `≈${count(f.tokens)}` : MODE_LABELS[f.mode].toLowerCase()}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                    {listing && s.files.length === 0 && <li className="px-2.5 py-1 text-[11px] text-zinc-600">No files yet</li>}
                  </ul>
                </section>
              ))}
            </div>
            <div className="border-t border-[var(--color-line)] px-3.5 py-2.5 text-[11px] leading-relaxed text-zinc-500">
              {here.folder ? `Each card in ${here.name}` : 'Each card'} starts with about{' '}
              <span className={cardTokens > CONTEXT_TOKENS_WARN ? 'text-amber-300' : 'text-zinc-300'}>{count(cardTokens)} tokens</span> of
              context.
              {cardTokens > CONTEXT_TOKENS_WARN && (
                <span className="text-amber-300/90"> That is a lot. Set what is rarely needed to On demand.</span>
              )}
            </div>
          </aside>

          <section className="flex min-w-0 flex-1 flex-col">
            {adding ? (
              <NewFile
                key={scope}
                where={here.folder ? `the folder ${here.name}` : 'the project'}
                project={!here.folder}
                taken={taken}
                onCreate={create}
              />
            ) : doc ? (
              <>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-[var(--color-line)] px-5 py-2.5">
                  {renaming ? (
                    <Rename name={doc.name} taken={(n) => !sameName(n, doc.name) && taken(n)} onRename={(name) => change({ name })} onCancel={() => setRenaming(false)} />
                  ) : (
                    <span className="min-w-0 truncate font-mono text-[11px] text-zinc-500" title={doc.path}>
                      {doc.path}
                    </span>
                  )}
                  <div className="ml-auto flex shrink-0 items-center gap-1.5">
                    {!doc.builtIn && (
                      <select
                        value={doc.mode}
                        onChange={(e) => void change({ mode: e.target.value as ContextMode })}
                        aria-label="When Claude gets this file"
                        title={MODE_HINTS[doc.mode]}
                        className="rounded-md border border-[var(--color-line)] bg-[var(--color-surface-2)] px-1.5 py-1 text-[11.5px] text-zinc-300 outline-none focus:border-sky-600"
                      >
                        {(Object.keys(MODE_LABELS) as ContextMode[]).map((m) => (
                          <option key={m} value={m} title={MODE_HINTS[m]}>
                            {MODE_LABELS[m]}
                          </option>
                        ))}
                      </select>
                    )}
                    {!doc.readonly && (
                      <>
                        {!doc.builtIn && !renaming && (
                          <button onClick={() => setRenaming(true)} className="rounded-md px-2 py-1 text-[11.5px] text-zinc-500 hover:bg-white/5 hover:text-zinc-100">
                            Rename
                          </button>
                        )}
                        <button
                          onClick={() => setConfirmDelete(true)}
                          className="rounded-md px-2 py-1 text-[11.5px] text-zinc-500 hover:bg-red-500/10 hover:text-red-300"
                        >
                          Delete
                        </button>
                        <button
                          onClick={() => void save()}
                          disabled={saving || !dirty}
                          title="⌘S"
                          className="rounded-md bg-sky-500 px-3 py-1 text-[11.5px] font-medium text-sky-950 transition hover:bg-sky-400 disabled:opacity-40"
                        >
                          {saving ? 'Saving…' : 'Save'}
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {confirmDelete && (
                  <div className="flex items-center gap-3 border-b border-red-900/50 bg-red-950/30 px-5 py-2.5 text-[12px] text-red-100">
                    <span className="min-w-0 flex-1">
                      Delete <strong className="font-mono">{doc.path}</strong>? The file is removed from disk.
                    </span>
                    <button
                      onClick={() => void remove()}
                      className="rounded-md bg-red-500/20 px-2 py-1 text-[11px] font-medium text-red-200 hover:bg-red-500/30"
                    >
                      Delete file
                    </button>
                    <button onClick={() => setConfirmDelete(false)} className="text-[11px] text-red-300/80 hover:text-red-100">
                      Cancel
                    </button>
                  </div>
                )}

                {conflict && (
                  <div className="flex items-center gap-3 border-b border-amber-900/50 bg-amber-950/30 px-5 py-2.5 text-[12px] text-amber-100">
                    <span className="min-w-0 flex-1">This file changed on disk since you opened it.</span>
                    <button
                      onClick={() => void open(doc)}
                      className="rounded-md bg-amber-400/15 px-2 py-1 text-[11px] font-medium text-amber-200 hover:bg-amber-400/25"
                    >
                      Reload (discard mine)
                    </button>
                    <button onClick={() => void save(true)} className="text-[11px] text-amber-300/80 hover:text-amber-100">
                      Overwrite
                    </button>
                  </div>
                )}

                <MarkdownEditor
                  key={`${doc.scope}/${doc.path}`}
                  value={draft}
                  onChange={setDraft}
                  label={`Contents of ${doc.name}`}
                  readOnly={doc.readonly}
                />

                <Footer doc={doc} draft={draft} dirty={dirty} folder={here.folder} />
              </>
            ) : (
              <div className="flex flex-1 items-center justify-center px-8 text-center text-[12px] leading-relaxed text-zinc-600">
                {listing
                  ? `Nothing here yet. Use + on the left to write a file for ${here.folder ? `the folder ${here.name}` : 'the project'}.`
                  : 'Loading…'}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

/** What this file costs, and who gets it. */
function Footer({ doc, draft, dirty, folder }: { doc: ContextDoc; draft: string; dirty: boolean; folder: Folder | null }) {
  const lines = draft ? draft.replace(/\n$/, '').split('\n').length : 0;
  const who = doc.builtIn
    ? 'Claude Code loads this file by itself, in every session of the project.'
    : folder
      ? folder.ownSession
        ? `Only for cards in ${folder.name}.`
        : `Only for cards in ${folder.name}. A worker that takes cards of several folders still remembers earlier ones; give the folder its own session to keep them strictly apart.`
      : 'For every card on the board.';
  const handed = textForClaude(draft, doc.builtIn);
  const hints = !hasHints(draft)
    ? ''
    : doc.builtIn
      ? ' Hints are left out; delete headings you do not need.'
      : handed.trim()
        ? ' Hints and headings left empty are not passed on.'
        : ' Nothing is filled in yet, so Claude gets nothing from it.';
  return (
    <footer className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-t border-[var(--color-line)] px-5 py-2 text-[11px] text-zinc-500">
      <span className="min-w-0 flex-1">
        {doc.readonly ? 'This file is a symlink; edit it where it lives. ' : ''}
        {who}
        {hints}
        {sameName(doc.name, CLAUDE_MD) && lines > CLAUDE_MD_LINES && (
          <span className="text-amber-300/90"> Anthropic advises to keep a CLAUDE.md under {CLAUDE_MD_LINES} lines.</span>
        )}
      </span>
      <span className="shrink-0">
        {lines} {lines === 1 ? 'line' : 'lines'} · ≈{count(estimateTokens(handed))} tokens
        {dirty && <span className="text-amber-300"> · Unsaved changes</span>}
      </span>
    </footer>
  );
}

const NAME_RULE = 'Letters, digits, spaces, ".", "_" and "-"; start with a letter or digit.';

function nameProblem(typed: string, taken: (name: string) => boolean): string | null {
  if (!typed.trim()) return null;
  const name = contextNameFrom(typed);
  return !isContextName(name) ? NAME_RULE : taken(name) ? 'There is already a file with this name.' : null;
}

function NewFile({
  where,
  project,
  taken,
  onCreate,
}: {
  where: string;
  project: boolean;
  taken: (name: string) => boolean;
  onCreate: (name: string, raw: string) => Promise<void>;
}) {
  const [template, setTemplate] = useState('');
  /** Null until the user types: then the name follows the template. */
  const [typed, setTyped] = useState<string | null>(null);
  const templates = CONTEXT_TEMPLATES.filter((t) => t.for === 'both' || (t.for === 'project') === project);
  const chosen = templates.find((t) => t.id === template);
  const name = typed ?? (chosen?.names ?? [CLAUDE_MD]).find((n) => !taken(n)) ?? '';
  const [busy, setBusy] = useState(false);
  const problem = nameProblem(name, taken);

  return (
    <form
      className="mx-auto flex min-h-0 w-full max-w-[520px] flex-1 flex-col gap-3 overflow-y-auto px-8 py-8"
      onSubmit={(e) => {
        e.preventDefault();
        if (!name.trim() || problem || busy) return;
        setBusy(true);
        void onCreate(name, chosen?.raw ?? '').finally(() => setBusy(false));
      }}
    >
      <h3 className="text-[15px] font-semibold tracking-tight text-zinc-100">New file for {where}</h3>
      <fieldset className="flex flex-col gap-1">
        <legend className="mb-1.5 text-[11.5px] font-medium text-zinc-400">Start with</legend>
        {[{ id: '', label: 'Empty file', hint: 'Write it all yourself' }, ...templates].map((t) => (
          <label
            key={t.id}
            className={cx(
              'flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2 transition',
              t.id === template ? 'border-sky-600 bg-sky-500/10' : 'border-[var(--color-line)] hover:bg-white/[0.04]',
            )}
          >
            <input type="radio" name="template" checked={t.id === template} onChange={() => setTemplate(t.id)} aria-label={t.label} className="mt-0.5 accent-sky-500" />
            <span className="min-w-0">
              <span className="block text-[12.5px] text-zinc-200">{t.label}</span>
              <span className="block text-[11px] leading-relaxed text-zinc-500">{t.hint}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {chosen && (
        <p className="text-[11.5px] leading-relaxed text-zinc-500">
          Comes with headings and a hint under each on what belongs there. The hints are for you, Claude does not get them.
        </p>
      )}
      <label className="flex flex-col gap-1.5">
        <span className="text-[11.5px] font-medium text-zinc-400">File name</span>
        <input
          value={name}
          onChange={(e) => setTyped(e.target.value)}
          placeholder="style-guide.md"
          autoFocus
          aria-label="File name"
          aria-invalid={!!problem}
          className={cx(
            'rounded-md border bg-black/30 px-2.5 py-1.5 font-mono text-[13px] text-zinc-100 outline-none placeholder:text-zinc-700',
            problem ? 'border-red-700 focus:border-red-500' : 'border-[var(--color-line)] focus:border-sky-600',
          )}
        />
        {problem && <span className="text-[11px] text-red-300">{problem}</span>}
      </label>
      {project && (
        <p className="text-[11.5px] leading-relaxed text-zinc-500">
          <code className="font-mono text-zinc-400">{CLAUDE_MD}</code> lands in the project folder itself, where Claude Code reads it even
          without the board. Any other file comes with the board's cards.
        </p>
      )}
      <button
        type="submit"
        disabled={!name.trim() || !!problem || busy}
        className="shrink-0 self-start rounded-md bg-sky-500 px-3.5 py-1.5 text-[12px] font-medium text-sky-950 transition hover:bg-sky-400 disabled:opacity-40"
      >
        Create file
      </button>
    </form>
  );
}

function Rename({
  name,
  taken,
  onRename,
  onCancel,
}: {
  name: string;
  taken: (name: string) => boolean;
  onRename: (name: string) => Promise<void>;
  onCancel: () => void;
}) {
  const [typed, setTyped] = useState(name);
  const problem = nameProblem(typed, taken);
  return (
    <form
      className="flex min-w-0 items-center gap-1.5"
      onSubmit={(e) => {
        e.preventDefault();
        if (problem || !typed.trim()) return;
        if (contextNameFrom(typed) === name) return onCancel();
        void onRename(typed);
      }}
    >
      <input
        value={typed}
        onChange={(e) => setTyped(e.target.value)}
        autoFocus
        aria-label="New file name"
        aria-invalid={!!problem}
        title={problem ?? undefined}
        className={cx(
          'min-w-0 rounded-md border bg-black/30 px-2 py-0.5 font-mono text-[12px] text-zinc-100 outline-none',
          problem ? 'border-red-700' : 'border-sky-600',
        )}
      />
      <button type="submit" disabled={!!problem || !typed.trim()} className="rounded-md bg-white/10 px-2 py-0.5 text-[11.5px] text-zinc-200 hover:bg-white/15 disabled:opacity-40">
        Rename file
      </button>
      <button type="button" onClick={onCancel} className="text-[11.5px] text-zinc-500 hover:text-zinc-200">
        Cancel
      </button>
    </form>
  );
}
