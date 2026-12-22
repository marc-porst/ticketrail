import { useEffect, useRef } from 'react';
import { cx } from '../lib/ui.ts';
import type { ChatState } from '../lib/types.ts';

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

/** The box to write in. Enter sends, Shift+Enter starts a new line. */
export function ChatComposer({
  draft,
  onDraft,
  onSend,
  placeholder,
  focus = false,
}: {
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
  const send = () => {
    const text = draft.trim();
    if (!text) return;
    onDraft('');
    onSend(text);
  };
  return (
    <div className="flex items-end gap-2">
      <textarea
        ref={box}
        rows={2}
        value={draft}
        placeholder={placeholder}
        onChange={(e) => onDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            send();
          }
        }}
        className="flex-1 resize-none rounded-lg border border-zinc-700 bg-[var(--color-surface-2)] px-3 py-2 text-[13px] text-zinc-100 outline-none focus:border-sky-500 placeholder:text-zinc-600"
      />
      <button
        onClick={send}
        disabled={!draft.trim()}
        className="rounded-lg bg-sky-500 px-3 py-2 text-[12px] font-medium text-sky-950 transition hover:bg-sky-400 disabled:bg-zinc-800 disabled:text-zinc-600"
      >
        Send
      </button>
    </div>
  );
}
