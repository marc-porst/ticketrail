import { useEffect, useState } from 'react';
import { useDraggable, useDroppable } from '@dnd-kit/core';
import { clockTime, cx, duration, labelTone, mergeRefs, relativeTime } from '../lib/ui.ts';
import { MAIN_SESSION, folderWorkerName, pendingQuestion, TYPE_LABELS, type Folder, type Message, type Task } from '../lib/types.ts';
import { QuestionOptions } from './QuestionOptions.tsx';

const HELD_HINT = 'Claude does not start this card by itself. Open it, or see Sessions, to start it';

export function CardFace({
  task,
  dragging,
  referencedBy = 0,
  compact = false,
  attached = false,
  folder,
  held = false,
}: {
  task: Task;
  /** The folder the card is in, to say when that folder's own session works it. */
  folder?: Folder;
  /** Queued, but the main session waits for the user to start it. */
  held?: boolean;
  dragging?: boolean;
  /** Answer buttons follow right under the face, inside the same frame. */
  attached?: boolean;
  /** How many other cards link this one as related. */
  referencedBy?: number;
  /** One row per card: title, number and the cues that need you. */
  compact?: boolean;
}) {
  const question = pendingQuestion(task);
  const terminal = task.waiting;
  /** What the card is waiting on you for, as one line. */
  const ask = terminal ? `In the terminal: ${terminal.text}` : question?.text ?? null;
  const waiting = Boolean(question || terminal);
  /** Claude is on it. A card that needs you says that instead, even in this lane. */
  const running = task.column === 'in-progress' && !waiting;

  if (compact) {
    return (
      <div
        className={cx(
          'pk-card relative overflow-hidden rounded-lg border px-2.5 py-1.5 text-left',
          waiting ? 'border-amber-400/40' : running ? 'border-emerald-400/30' : 'border-white/[0.06]',
          dragging ? 'pk-card-dragging rotate-[1.5deg] scale-[1.02]' : 'hover:border-white/[0.12]',
        )}
        title={waiting ? `${task.title}\n\nWaiting on you: ${ask}` : task.title}
      >
        {(running || waiting) && <Rail waiting={waiting} />}
        <div className="flex items-center gap-2">
          {waiting && <span className="size-1.5 shrink-0 rounded-full bg-amber-400 pk-live" aria-label="Waiting on you" />}
          <p className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-zinc-100">{task.title}</p>
          {task.labels.slice(0, 3).map((label) => (
            <span key={label} className={cx('size-1.5 shrink-0 rounded-full bg-current', labelTone(label).split(' ')[1])} title={label} />
          ))}
          {held && <span className="shrink-0 text-[10.5px] text-amber-300" title={HELD_HINT}>on hold</span>}
          <span className="shrink-0 font-mono text-[10px] text-zinc-600">#{task.number}</span>
        </div>
        {waiting && <p className="mt-1 truncate text-[11px] text-amber-100/80">{ask}</p>}
        {running && (
          <div className="mt-1 flex items-center gap-1.5 text-[11px]" title={currentStep(task)}>
            <span className="pk-ping size-1.5 shrink-0 rounded-full bg-emerald-400" />
            <span className="min-w-0 flex-1 truncate text-emerald-100/75">{currentStep(task)}</span>
            <Elapsed since={task.startedAt} />
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      className={cx(
        'pk-card relative overflow-hidden border px-3 pt-2.5 pb-2 text-left',
        attached ? 'pk-card-attached rounded-t-[10px] border-b-0' : 'rounded-[10px]',
        waiting ? 'border-amber-400/40' : running ? 'border-emerald-400/30' : 'border-white/[0.06]',
        dragging ? 'pk-card-dragging rotate-[1.5deg] scale-[1.02]' : 'hover:border-white/[0.12]',
      )}
    >
      {/* a status rail on the leading edge: live work and open questions read at a glance */}
      {(running || waiting) && <Rail waiting={waiting} />}
      <div className="flex items-start gap-2">
        <p className="line-clamp-3 flex-1 text-[13.5px] leading-[1.4] font-medium tracking-[-0.005em] text-zinc-100" title={task.title}>
          {task.title}
        </p>
        {!running && task.worker && (
          <span className="mt-0.5 shrink-0 rounded-[4px] bg-sky-400/10 px-1.5 py-px font-mono text-[10px] text-sky-300/80" title={`Only worker ${task.worker} takes this card`}>
            → {task.worker}
          </span>
        )}
      </div>

      {held && (
        <p className="mt-2 text-[11.5px] leading-snug text-amber-300" title={HELD_HINT}>
          On hold. Open the card to start it.
        </p>
      )}

      {running && (
        <div className="mt-2 rounded-md bg-emerald-400/[0.07] px-2 py-1.5">
          <div className="flex items-center gap-2 text-[11px]">
            <span className="pk-ping size-1.5 shrink-0 rounded-full bg-emerald-400" />
            <span className="min-w-0 flex-1 truncate font-medium text-emerald-200">
              {task.mode === 'plan' ? 'Planning' : 'Working'}
              {task.agent && ` · ${task.agent}`}
            </span>
            <Elapsed since={task.startedAt} />
          </div>
          {/* always two lines tall, so the lane does not jump with every step */}
          <p className="mt-1 line-clamp-2 h-[34px] text-[12px] leading-[17px] break-words text-zinc-300" title={currentStep(task)}>
            {currentStep(task)}
          </p>
        </div>
      )}

      {terminal ? (
        <div className="mt-2 rounded-md bg-amber-400/[0.07] px-2 py-1.5 text-[11.5px] leading-snug text-amber-100/90">
          <p className="flex items-center gap-1.5 font-medium text-amber-200">
            <Glyph d="M2 3h12v10H2zM4.5 6.5L6.5 8l-2 1.5M8 10h3" />
            {terminal.kind === 'permission' ? 'Needs your permission in the terminal' : 'Waiting for you in the terminal'}
          </p>
          {terminal.text && <p className="mt-0.5 line-clamp-2 text-amber-100/75">{terminal.text}</p>}
        </div>
      ) : (
        question && (
          <p className="mt-2 line-clamp-2 rounded-md bg-amber-400/[0.07] px-2 py-1.5 text-[11.5px] leading-snug text-amber-100/90">
            {question.header && <span className="mr-1 font-medium text-amber-200">{question.header}:</span>}
            {question.text}
          </p>
        )
      )}

      {task.labels.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-1">
          {task.labels.slice(0, 3).map((label) => (
            <span key={label} className={cx('rounded-[4px] px-1.5 py-px text-[10.5px] font-medium', labelTone(label))}>
              {label}
            </span>
          ))}
          {task.labels.length > 3 && (
            <span className="text-[10px] text-zinc-600">+{task.labels.length - 3}</span>
          )}
        </div>
      )}

      <div className="mt-2.5 flex items-center gap-2.5 border-t border-white/[0.04] pt-2 text-[10.5px] text-zinc-500">
        <span className="font-mono text-zinc-600">#{task.number}</span>
        {task.type && (
          <span className="text-zinc-400" title={`Type: ${TYPE_LABELS[task.type]}`}>
            {TYPE_LABELS[task.type]}
          </span>
        )}
        {running ? (
          <WorkedBy task={task} folder={folder} />
        ) : (
          <>
            {task.agent && (
              <span className="inline-flex min-w-0 items-center gap-1 text-violet-300/80" title={`Agent: ${task.agent}`}>
                <Glyph d="M8 2a3 3 0 110 6 3 3 0 010-6zM3 14a5 5 0 0110 0" />
                <span className="max-w-[90px] truncate">{task.agent}</span>
              </span>
            )}
            {task.plan && (
              <span className="inline-flex items-center gap-1 text-indigo-300/70" title="Has a plan">
                <Glyph d="M4 3h8l2 2v8H4z" /> plan
              </span>
            )}
            <RelatedBadge links={(task.related ?? []).length} referencedBy={referencedBy} />
            {task.attachments.length > 0 && (
              <span className="inline-flex items-center gap-1" title="Attachments">
                <Glyph d="M10 5L5.5 9.5a2 2 0 002.8 2.8l4.2-4.2a3.5 3.5 0 00-5-5L3 7.6" /> {task.attachments.length}
              </span>
            )}
            {task.messages.length > 0 && (
              <span className="inline-flex items-center gap-1" title="Conversation">
                <Glyph d="M2 3h12v8H6l-4 3z" /> {task.messages.length}
              </span>
            )}
            {task.activity.length > 0 && (
              <span className="inline-flex items-center gap-1" title="Activity">
                <Glyph d="M2 8h3l2-4 2 8 2-4h3" /> {task.activity.length}
              </span>
            )}
            <span className="pk-num ml-auto shrink-0 text-zinc-600">{relativeTime(task.updatedAt)}</span>
          </>
        )}
      </div>
    </div>
  );
}

/** The status line on the leading edge: green with a passing light while Claude works, amber when it needs you. */
export function Rail({ waiting }: { waiting: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cx('absolute inset-y-1.5 left-0 w-[2px] overflow-hidden rounded-r-full', waiting ? 'bg-amber-400' : 'pk-rail-live bg-emerald-400/60')}
    />
  );
}

/** The latest thing Claude logged in this run. What the board or the user noted on the card is not a step. */
export function currentStep(task: Task): string {
  const step = task.activity.findLast((a) => a.step && (!task.startedAt || a.at >= task.startedAt));
  return step?.text ?? 'Just started. The first step shows up here.';
}

/** How long the run has been going, on its own clock: no event arrives while time passes. */
export function Elapsed({ since }: { since: string | null }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 20_000);
    return () => clearInterval(timer);
  }, []);
  if (!since) return null;
  return (
    <span className="pk-num shrink-0 text-emerald-300/70" title={`Started at ${clockTime(since)}`}>
      {duration(Date.now() - new Date(since).getTime())}
    </span>
  );
}

/** Which session is on the card: the folder's own, or a named worker. */
function WorkedBy({ task, folder }: { task: Task; folder?: Folder }) {
  if (!task.claimedBy) return null;
  const main = task.claimedBy === MAIN_SESSION;
  const own = folder?.ownSession && folder.id === task.folder && folderWorkerName(folder) === task.claimedBy;
  return (
    <span
      className="ml-auto inline-flex min-w-0 items-center gap-1"
      title={main ? 'Worked by the main session' : own ? `Worked by the own session of folder ${folder.name}` : `Worked by ${task.claimedBy}`}
    >
      <Glyph d="M2 3h12v10H2zM4.5 6.5L6.5 8l-2 1.5M8 10h3" />
      <span className="truncate">{main ? 'Main session' : own ? folder.name : task.claimedBy}</span>
    </span>
  );
}

/** Links out ("2") and links in ("←1"), so both ends of a relation show it. */
function RelatedBadge({ links, referencedBy }: { links: number; referencedBy: number }) {
  if (!links && !referencedBy) return null;
  const title = [
    links ? `Links ${links} related card${links > 1 ? 's' : ''}` : '',
    referencedBy ? `Related to by ${referencedBy} card${referencedBy > 1 ? 's' : ''}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <span className="inline-flex items-center gap-1 text-sky-300/70" title={title} aria-label={title}>
      <Glyph d="M7 9a3 3 0 004.2.3l2-2a3 3 0 00-4.2-4.2l-.8.8M9 7a3 3 0 00-4.2-.3l-2 2a3 3 0 004.2 4.2l.8-.8" />
      {links > 0 && <span>{links}</span>}
      {referencedBy > 0 && <span>←{referencedBy}</span>}
    </span>
  );
}

function Glyph({ d }: { d: string }) {
  return (
    <svg viewBox="0 0 16 16" className="size-3 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.3">
      <path d={d} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function Card({
  task,
  onOpen,
  onAnswer,
  insertBefore,
  linkTarget = false,
  referencedBy,
  compact = false,
  folder,
  held,
}: {
  task: Task;
  folder?: Folder;
  /** Queued, but the main session waits for the user to start it. */
  held?: boolean;
  onOpen: (task: Task) => void;
  /** Answer the question the card waits on with one of its options, without opening the card. */
  onAnswer?: (task: Task, question: Message, label: string) => void;
  insertBefore: boolean;
  /** A dragged card is over this card's link zone. */
  linkTarget?: boolean;
  referencedBy?: number;
  compact?: boolean;
}) {
  const draggable = useDraggable({ id: `card:${task.id}`, data: { taskId: task.id } });
  const droppable = useDroppable({ id: `card:${task.id}`, data: { taskId: task.id } });
  // one click answers a single-choice question; a multiple-choice one is answered in the card
  const question = pendingQuestion(task);
  const quick =
    onAnswer && !compact && !task.waiting && question?.options?.length && !question.multiSelect ? question : null;

  return (
    <div ref={droppable.setNodeRef} className="pk-rise relative">
      {insertBefore && <div className="absolute -top-1 right-0 left-0 h-0.5 rounded-full bg-sky-400" />}
      {linkTarget && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-end justify-center rounded-[10px] bg-sky-500/10 pb-1 outline-2 outline-sky-400 outline-dashed">
          <span className="rounded-full bg-sky-500/90 px-2 py-0.5 text-[10.5px] font-semibold text-white shadow">
            Link as related
          </span>
        </div>
      )}
      {/* the answer buttons sit inside the card's frame; they cannot live in the drag button itself */}
      <div className={cx('rounded-[10px]', draggable.isDragging && 'opacity-30')}>
        <button
          ref={mergeRefs(draggable.setNodeRef)}
          {...draggable.listeners}
          {...draggable.attributes}
          onClick={() => onOpen(task)}
          className="block w-full cursor-grab touch-none rounded-[10px] active:cursor-grabbing"
        >
          <CardFace task={task} referencedBy={referencedBy} compact={compact} attached={Boolean(quick)} folder={folder} held={held} />
        </button>
        {quick && (
          <div className="-mt-px rounded-b-[10px] border border-t-0 border-amber-400/40 bg-[var(--color-surface-2)] px-3 pt-0.5 pb-2">
            <QuestionOptions question={quick} compact onAnswer={(_text, [label]) => onAnswer!(task, quick, label)} />
          </div>
        )}
      </div>
    </div>
  );
}
