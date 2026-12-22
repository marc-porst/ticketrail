import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { chatAutoSend, languageName, saveChatAutoSend, watchSpeech } from '../lib/speech.ts';
import { cx } from '../lib/ui.ts';
import { useHoldToTalk, useSpeech, type Speech } from '../lib/useSpeech.ts';
import type { ActionClick } from '../lib/api.ts';
import { canUndo, undoProblem, type ChatAction, type ChatState, type Folder, type Task } from '../lib/types.ts';

/** What a card's chat and the board's chat share. */

export function SpeechBubble({ busy }: { busy?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" className={cx('size-3.5', busy && 'pk-live')} fill="currentColor" aria-hidden="true">
      <path d="M12 3.5c-5 0-9 3.3-9 7.5 0 2.4 1.3 4.5 3.4 5.9-.1 1.2-.6 2.4-1.5 3.4 1.9-.2 3.6-.9 5-2 .7.1 1.4.2 2.1.2 5 0 9-3.3 9-7.5s-4-7.5-9-7.5z" />
    </svg>
  );
}

/** The colours of a button that opens a chat: blue, or yellow when Claude has something for you. */
export const chatButtonTone = (needsYou: boolean) =>
  needsYou
    ? 'border-amber-400/50 bg-amber-400/15 text-amber-200 hover:border-amber-300/80 hover:bg-amber-400/25'
    : 'border-sky-400/35 bg-sky-500/[0.12] text-sky-200 hover:border-sky-400/70 hover:bg-sky-500/20';

/** Claude's answer in the making, or why there is none. */
export function ChatStatus({ state, onStop, onRetry }: { state: ChatState | null; onStop: () => void; onRetry: () => void }) {
  if (!state) return null;
  const failed = state.status === 'error';
  return (
    <div className="flex justify-start" role="status">
      <div
        className={cx(
          'flex max-w-[85%] flex-wrap items-center gap-x-3 gap-y-1 rounded-2xl px-3.5 py-2.5 text-[12.5px]',
          failed ? 'border border-red-500/30 bg-red-500/10 text-red-200' : 'bg-[var(--color-surface-3)] text-zinc-400',
        )}
      >
        {failed ? (
          <span className="min-w-0 break-words">Claude could not answer. {state.error}</span>
        ) : (
          <span className="flex min-w-0 items-center gap-2 break-all">
            <span className="size-1.5 shrink-0 rounded-full bg-sky-400 pk-live" />
            {state.status === 'queued' ? 'Waiting for another answer to finish' : `${state.detail ?? 'Thinking'}…`}
          </span>
        )}
        <button
          type="button"
          onClick={failed ? onRetry : onStop}
          className="rounded px-1.5 py-0.5 text-[11.5px] text-zinc-400 transition hover:bg-white/5 hover:text-zinc-100"
        >
          {failed ? 'Try again' : 'Stop'}
        </button>
      </div>
    </div>
  );
}

const ACTION_BUTTON = 'rounded-md border px-2 py-1 text-[11.5px] font-medium transition disabled:opacity-50';

/** What an answer did to the board, or wants confirmed, each with its button. */
export function ChatActions({
  actions,
  tasks,
  folders,
  here,
  onAct,
  onOpenCard,
}: {
  actions: ChatAction[];
  tasks: Task[];
  folders: Folder[];
  /** The card this chat is on: it needs no link to itself. */
  here?: string;
  onAct: (action: string, what: ActionClick) => Promise<unknown>;
  onOpenCard: (id: string) => void;
}) {
  return (
    <ul className="mt-2.5 space-y-1.5" aria-label="What happened on the board">
      {actions.map((action) => (
        <ActionRow
          key={action.id}
          action={action}
          problem={canUndo(action) ? undoProblem(action, tasks, folders) : null}
          losing={action.state === 'confirm' && action.folder ? folderNote(action.folder, tasks, folders) : ''}
          linked={action.card !== here && tasks.some((t) => t.id === action.card) ? action.card : undefined}
          onAct={(what) => onAct(action.id, what)}
          onOpenCard={onOpenCard}
        />
      ))}
    </ul>
  );
}

/** What deleting this folder means for its cards and its session. */
function folderNote(id: string, tasks: Task[], folders: Folder[]): string {
  const cards = tasks.filter((t) => t.folder === id);
  const kept = cards.length === 0 ? 'It holds no cards.' : `Its ${cards.length === 1 ? 'card stays' : `${cards.length} cards stay`} on the board, in no folder.`;
  if (!folders.some((f) => f.id === id && f.ownSession)) return `${kept} `;
  const running = cards.find((t) => t.column === 'in-progress');
  return `${kept} ${running ? `Claude still finishes #${running.number}, then the folder's own session ends.` : 'Its own session goes with it.'} `;
}

function ActionRow({
  action,
  problem,
  losing,
  linked,
  onAct,
  onOpenCard,
}: {
  action: ChatAction;
  /** Why it cannot be undone any more. */
  problem: string | null;
  /** What a delete takes along, and what not. */
  losing: string;
  linked?: string;
  onAct: (what: ActionClick) => Promise<unknown>;
  onOpenCard: (id: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const { state, text } = action;
  const act = (what: ActionClick) => {
    setBusy(true);
    void onAct(what).finally(() => setBusy(false));
  };
  const failed = state === 'failed' || state === 'running';
  return (
    <li
      className={cx(
        'rounded-lg border px-2.5 py-2 text-[12px]',
        failed ? 'border-red-500/30 bg-red-500/10 text-red-200' : state === 'confirm' ? 'border-amber-500/40 bg-amber-500/10 text-amber-100' : 'border-white/10 bg-black/20 text-zinc-300',
      )}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
        <span className={cx('min-w-0 flex-1 break-words', state === 'confirm' ? 'basis-full' : 'basis-40', (state === 'undone' || state === 'kept') && 'text-zinc-500')}>
          {state === 'done' && <span aria-hidden="true" className="text-emerald-300">✓ </span>}
          {state === 'failed' && 'Not done: '}
          <span className={cx(state === 'undone' && 'line-through')}>{text}</span>
          {state === 'confirm' && '?'}
          {state === 'undone' && ' · Undone'}
          {state === 'kept' && ' · Kept'}
        </span>
        {linked && state !== 'undone' && (
          <button type="button" onClick={() => onOpenCard(linked)} className={cx(ACTION_BUTTON, 'border-sky-400/35 text-sky-200 hover:border-sky-400/70 hover:bg-sky-500/20')}>
            Open
          </button>
        )}
        {state === 'confirm' && (
          <>
            <button type="button" disabled={busy} onClick={() => act('confirm')} className={cx(ACTION_BUTTON, 'border-red-500/40 text-red-300 hover:bg-red-500/10')}>
              Delete it
            </button>
            <button type="button" disabled={busy} onClick={() => act('keep')} className={cx(ACTION_BUTTON, 'border-zinc-700 text-zinc-300 hover:bg-white/5')}>
              Keep it
            </button>
          </>
        )}
        {canUndo(action) && !problem && (
          <button type="button" disabled={busy} onClick={() => act('undo')} className={cx(ACTION_BUTTON, 'border-zinc-700 text-zinc-300 hover:bg-white/5')}>
            Undo
          </button>
        )}
      </div>
      {state === 'failed' && action.reason && <p className="mt-1 text-red-200/80">{action.reason}</p>}
      {state === 'running' && <p className="mt-1 text-red-200/80">Not finished. If this stays, look at the board before you ask again.</p>}
      {state === 'confirm' && <p className="mt-1 text-amber-100/70">{losing}This can't be undone.</p>}
      {problem && <p className="mt-1 text-[11.5px] text-zinc-500">Can't be undone: {problem}.</p>}
    </li>
  );
}

/** The box to write or speak in. Enter sends, Shift+Enter starts a new line, holding the space bar listens. */
export function ChatComposer({
  chat,
  draft,
  onDraft,
  onSend,
  placeholder,
  focus = false,
}: {
  /** Tells this chat from the others: each remembers whether speaking sends by itself. */
  chat: string;
  draft: string;
  onDraft: (text: string) => void;
  /** Gets the trimmed text; the box is empty by then. */
  onSend: (text: string) => void;
  placeholder: string;
  /** Put the cursor here when it appears. */
  focus?: boolean;
}) {
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (focus) box.current?.focus();
  }, [focus]);
  const submit = (written: string) => {
    const text = written.trim();
    if (!text) return;
    onDraft('');
    onSend(text);
  };
  const autoSend = useSyncExternalStore(watchSpeech, () => chatAutoSend(chat));
  const speech = useSpeech(draft, onDraft, submit, autoSend);
  const onSpace = useHoldToTalk(chat, box, speech, draft, onDraft);
  // a phone has no space bar to hold
  const canHold = speech.supported && window.matchMedia?.('(pointer: coarse)').matches !== true;
  const send = () => {
    // or the last words would land in the emptied box
    speech.cancel();
    submit(draft);
  };
  const on = speech.status !== 'off';
  const hint = speech.holding
    ? `Let go to ${autoSend ? 'send' : 'finish'}, Esc stops.`
    : autoSend
      ? 'Sends when you stop speaking, Esc stops.'
      : 'Esc stops.';
  useEffect(() => {
    if (on && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [on, draft]);
  return (
    <>
      <div className="flex items-end gap-2">
        <textarea
          ref={box}
          rows={2}
          value={draft}
          placeholder={canHold ? `${placeholder} Hold space to speak` : placeholder}
          onChange={(e) => {
            // typing takes over: spoken words must not overwrite it
            speech.cancel();
            onDraft(e.target.value);
          }}
          onKeyDown={(e) => {
            onSpace(e);
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
          className={cx(
            'min-w-0 flex-1 resize-none rounded-lg border bg-[var(--color-surface-2)] px-3 py-2 text-[13px] text-zinc-100 outline-none placeholder:text-zinc-600',
            on ? 'border-red-400/60' : 'border-zinc-700 focus:border-sky-500',
          )}
        />
        {speech.supported && (
          <MicButton
            speech={speech}
            onStop={() => {
              speech.finish();
              // the next key is most likely Enter, to send it
              box.current?.focus();
            }}
          />
        )}
        <button
          onClick={send}
          disabled={!draft.trim()}
          className="rounded-lg bg-sky-500 px-3 py-2 text-[12px] font-medium text-sky-950 transition hover:bg-sky-400 disabled:bg-zinc-800 disabled:text-zinc-600"
        >
          Send
        </button>
      </div>
      <p role="status" className={cx('text-[11.5px]', (on || speech.problem) && 'mt-1.5', speech.problem ? 'text-amber-300' : 'text-zinc-400')}>
        {speech.problem ??
          (speech.status === 'starting'
            ? 'Starting the microphone. Allow it if your browser asks.'
            : speech.status === 'sending'
              ? autoSend
                ? 'Sending…'
                : 'Taking in the last words…'
              : on && `Listening for ${languageName(speech.language)}. ${hint}`)}
      </p>
      {speech.supported && (
        <label className="mt-1.5 flex w-fit cursor-pointer items-center gap-1.5 text-[11.5px] text-zinc-500 hover:text-zinc-300">
          <input
            type="checkbox"
            checked={autoSend}
            onChange={(e) => saveChatAutoSend(chat, e.target.checked)}
            className="size-3.5 accent-sky-500"
          />
          Send when I stop speaking
        </label>
      )}
    </>
  );
}

function MicButton({ speech, onStop }: { speech: Speech; onStop: () => void }) {
  const on = speech.status !== 'off';
  const label = on ? 'Stop listening' : 'Speak your message';
  return (
    <button
      type="button"
      onClick={on ? onStop : speech.start}
      aria-label={label}
      title={label}
      className={cx(
        'rounded-lg border p-2 transition',
        on
          ? 'border-red-400/60 bg-red-500/20 text-red-200 hover:bg-red-500/30'
          : 'border-zinc-700 text-zinc-400 hover:border-zinc-500 hover:text-zinc-100',
      )}
    >
      <svg viewBox="0 0 16 16" className={cx('size-4', on && 'pk-live')} fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true">
        <rect x="5.75" y="1.5" width="4.5" height="8" rx="2.25" fill={on ? 'currentColor' : 'none'} />
        <path d="M3.25 7.5a4.75 4.75 0 0 0 9.5 0M8 12.25v2.25" />
      </svg>
    </button>
  );
}
