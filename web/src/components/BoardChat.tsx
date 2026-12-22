import { useState } from 'react';
import { ChatActions, ChatComposer, ChatStatus, chatButtonTone, SpeechBubble } from './ChatParts.tsx';
import { FloatingWindow } from './FloatingWindow.tsx';
import { Markdown } from './Markdown.tsx';
import { useChatScroll } from '../lib/useChatScroll.ts';
import { clockTime, cx } from '../lib/ui.ts';
import type { ActionClick } from '../lib/api.ts';
import { TYPE_LABELS, type BoardMessage, type CardIdea, type ChatState, type Folder, type Task } from '../lib/types.ts';

/** Opens the chat about the whole board, from its bottom right corner. */
export function BoardChatButton({ unread, busy, onClick }: { unread: boolean; busy: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={unread ? 'Board chat: Claude has answered' : busy ? 'Board chat: Claude is answering' : 'Board chat'}
      title="Ask Claude about the whole board"
      // the tone is see-through; the surface under it keeps cards from shining through
      className="pk-press absolute right-5 bottom-6 z-20 rounded-xl bg-[var(--color-surface-1)] shadow-[0_8px_24px_rgb(0_0_0/0.5)]"
    >
      <span
        className={cx(
          'inline-flex items-center gap-2 rounded-xl border px-3.5 py-2 text-[13px] font-medium transition',
          chatButtonTone(unread),
        )}
      >
        <SpeechBubble busy={busy} />
        Chat
      </span>
    </button>
  );
}

/** The conversation about the whole board, in a window over the lanes. */
export function BoardChat({
  space,
  messages,
  state,
  tasks,
  folders,
  draft,
  onDraft,
  onSend,
  onStop,
  onRetry,
  onCreate,
  onAct,
  onOpenCard,
  onClear,
  onClose,
  focus = false,
}: {
  /** The id of the project this board belongs to. */
  space: string;
  messages: BoardMessage[];
  state: ChatState | null;
  tasks: Task[];
  folders: Folder[];
  draft: string;
  onDraft: (text: string) => void;
  onSend: (text: string) => void;
  onStop: () => void;
  onRetry: () => void;
  onCreate: (messageId: string, index: number) => Promise<unknown>;
  /** A button under something an answer did. */
  onAct: (messageId: string, action: string, what: ActionClick) => Promise<unknown>;
  onOpenCard: (id: string) => void;
  onClear: () => void;
  onClose: () => void;
  /** The user just opened it: put the cursor in the box. */
  focus?: boolean;
}) {
  const bottom = useChatScroll(`${messages.at(-1)?.id} ${state?.status}`);
  const [confirming, setConfirming] = useState(false);

  return (
    <FloatingWindow
      label="Board chat"
      storageKey="pk:board-chat-window"
      onKeyDown={(e) => e.key === 'Escape' && onClose()}
      title={
        <>
        <span className="mr-auto">Board chat</span>
        {messages.length > 0 && !confirming && (
          <button
            type="button"
            onClick={() => setConfirming(true)}
            className="rounded-md px-2 py-1 text-[11.5px] text-zinc-500 transition hover:bg-white/5 hover:text-zinc-200"
          >
            Start over
          </button>
        )}
        <button
          type="button"
          onClick={onClose}
          aria-label="Close board chat"
          title="Close"
          className="rounded-md p-1.5 text-zinc-500 transition hover:bg-white/5 hover:text-zinc-200"
        >
          <svg viewBox="0 0 16 16" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
            <path d="M4 4l8 8M12 4l-8 8" strokeLinecap="round" />
          </svg>
        </button>
        </>
      }
    >

      {confirming && (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--color-line)] bg-white/[0.02] px-4 py-2 text-[12px] text-zinc-300">
          <span className="mr-auto">Delete this conversation?</span>
          <button
            type="button"
            onClick={() => {
              setConfirming(false);
              onClear();
            }}
            className="rounded-md border border-red-500/40 px-2 py-1 text-[11.5px] font-medium text-red-300 transition hover:bg-red-500/10"
          >
            Delete it
          </button>
          <button
            type="button"
            onClick={() => setConfirming(false)}
            className="rounded-md px-2 py-1 text-[11.5px] text-zinc-400 transition hover:bg-white/5 hover:text-zinc-100"
          >
            Keep it
          </button>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="space-y-3 p-4">
          {!messages.length && (
            <p className="text-[13px] leading-relaxed text-zinc-500">
              Ask anything about this board or the project, like “What is still open?” or “Which cards touch the login?”. Claude
              knows every card and can read the code. Or tell it what to do: “Create a card for dark mode, put it into the folder
              Design and start it.”
            </p>
          )}
          {messages.map((message) => (
            <div key={message.id} className={cx('flex', message.role === 'user' ? 'justify-end' : 'justify-start')}>
              <div
                className={cx(
                  'max-w-[90%] min-w-0 rounded-2xl px-3.5 py-2.5 text-[13px] leading-relaxed break-words',
                  message.role === 'user' ? 'bg-sky-500/15 text-sky-50' : 'bg-[var(--color-surface-3)] text-zinc-200',
                )}
              >
                <p className="mb-1 text-[10.5px] font-medium tracking-wide text-zinc-500 uppercase">
                  {message.role === 'user' ? 'You' : 'Claude'} · {clockTime(message.at)}
                </p>
                {message.role === 'user' ? <div className="whitespace-pre-wrap">{message.text}</div> : <Markdown>{message.text}</Markdown>}
                {message.actions && (
                  <ChatActions
                    actions={message.actions}
                    tasks={tasks}
                    folders={folders}
                    onAct={(action, what) => onAct(message.id, action, what)}
                    onOpenCard={onOpenCard}
                  />
                )}
                {message.cards?.map((idea, index) => (
                  <Idea
                    key={index}
                    idea={idea}
                    card={idea.created ? tasks.find((t) => t.id === idea.created) : undefined}
                    onCreate={() => onCreate(message.id, index)}
                    onOpen={onOpenCard}
                  />
                ))}
              </div>
            </div>
          ))}
          <ChatStatus state={state} onStop={onStop} onRetry={onRetry} />
          <div ref={bottom} />
        </div>
      </div>

      <div className="shrink-0 border-t border-[var(--color-line)] p-3">
        <ChatComposer
          chat={`board:${space}`}
          draft={draft}
          onDraft={onDraft}
          onSend={onSend}
          placeholder="Ask about the board…"
          focus={focus}
        />
      </div>
    </FloatingWindow>
  );
}

/** A card Claude suggests: created on a click, then a link to it. */
function Idea({
  idea,
  card,
  onCreate,
  onOpen,
}: {
  idea: CardIdea;
  card: Task | undefined;
  onCreate: () => Promise<unknown>;
  onOpen: (id: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="mt-2.5 rounded-lg border border-white/10 bg-black/20 p-2.5">
      <p className="text-[12.5px] font-medium text-zinc-100">
        {idea.title}
        {idea.type && <span className="ml-1.5 text-[11px] font-normal text-zinc-500">{TYPE_LABELS[idea.type]}</span>}
      </p>
      {idea.description && (
        <details className="mt-1 text-[12px] text-zinc-400">
          <summary className="cursor-pointer text-[11.5px] text-zinc-500 hover:text-zinc-300">Description</summary>
          <div className="mt-1">
            <Markdown>{idea.description}</Markdown>
          </div>
        </details>
      )}
      {card ? (
        <button
          type="button"
          onClick={() => onOpen(card.id)}
          className="mt-2 rounded-md border border-sky-400/60 bg-sky-500/20 px-2.5 py-1.5 text-[12px] font-medium text-sky-100 transition hover:bg-sky-500/30"
        >
          <span aria-hidden="true">✓ </span>Open #{card.number}
        </button>
      ) : (
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void onCreate().finally(() => setBusy(false));
          }}
          className="mt-2 rounded-md border border-sky-400/35 bg-sky-500/[0.08] px-2.5 py-1.5 text-[12px] font-medium text-sky-200 transition hover:border-sky-400/70 hover:bg-sky-500/20 disabled:opacity-50"
        >
          {idea.created ? 'Create it again' : 'Create a card'}
        </button>
      )}
    </div>
  );
}
