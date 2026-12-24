import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Api } from '../lib/api.ts';
import { edgesOf } from '../lib/graph.ts';
import { cardName, memoryNotice, remembered } from '../lib/memoryText.ts';
import { LARGE_SESSION, MEDIUM_SESSION, HOLD_REASON, folderRows, mainRow, onHold, otherSessions, runningCount, tokensShort, type FolderRow, type OtherSession } from '../lib/sessions.ts';
import { FOLDER_TONE, cx, relativeTime } from '../lib/ui.ts';
import { useFolderMemory } from '../lib/useFolderMemory.ts';
import { EXCERPT_TOKENS, MAIN_SESSION, modelLabel, needsUser, pendingQuestion, type Folder, type FolderMemory, type FolderSessionState, type Task } from '../lib/types.ts';
import { Elapsed, Rail, currentStep } from './Card.tsx';
import { FolderIcon } from './FolderGroup.tsx';
import type { FolderChanges } from './FoldersModal.tsx';
import { FolderModel } from './FolderModel.tsx';
import { FolderRights } from './FolderRights.tsx';
import { FreshSession } from './FreshSession.tsx';
import { LinksMap } from './LinksMap.tsx';
import { Markdown } from './Markdown.tsx';
import { SaveMemory, type Passage } from './SaveMemory.tsx';

type Tab = 'sessions' | 'links';

/** A chip row, the card numbers of an earlier session and the table itself show this much until asked for more. */
const CHIPS = 8;
const NUMBERS = 9;
const EARLIER = 12;

const BUTTON = 'pk-press rounded-md border border-white/[0.09] px-2.5 py-1 text-[11.5px] text-zinc-200 transition hover:bg-white/[0.06] disabled:opacity-40';
const LABEL = 'text-[11px] font-medium text-zinc-500';

/**
 * Every Claude session of the board and what it works on, and in a second tab
 * how the cards are linked. A clicked card opens in a panel on the right.
 * Looking costs no tokens: sizes and summaries are read from files.
 */
export function SessionsModal({
  projectId,
  tasks: board,
  folders,
  main,
  sessions,
  api,
  initialTab = 'sessions',
  covered = false,
  onClose,
  renderCard,
  onUpdateFolder,
  onStopSession,
  onStartHeld,
  onOpenMemory,
  onOpenFolders,
  onCreate,
  onLink,
  onUnlink,
}: {
  projectId: string;
  tasks: Task[];
  folders: Folder[];
  /** The board's main session; left out by an older server. */
  main?: Folder;
  /** What the server reports about the sessions it runs. */
  sessions: FolderSessionState[];
  /** Null where the memory cannot be read: on another computer. */
  api: Api | null;
  initialTab?: Tab;
  /** Another window lies on top and owns Esc. */
  covered?: boolean;
  onClose: () => void;
  /** The card's detail for the side panel; `close` empties the panel, `open` switches it to another card. */
  renderCard: (id: string, close: () => void, open: (id: string) => void) => ReactNode;
  /** Resolves to null when the board refused it. */
  onUpdateFolder: (id: string, changes: FolderChanges) => Promise<unknown>;
  onStopSession?: (id: string) => Promise<unknown>;
  /** Start the cards the main session waits with. */
  onStartHeld?: () => Promise<unknown>;
  onOpenMemory?: (folder: string) => void;
  onOpenFolders: () => void;
  onCreate?: (title: string) => Promise<Task | null>;
  onLink: (from: string, to: string) => string | null;
  onUnlink: (from: string, to: string) => void;
}) {
  const [tab, setTab] = useState<Tab>(initialTab);
  const [openCard, setOpenCard] = useState<string | null>(null);
  /** The folder whose reset waits for a yes. */
  const [resetting, setResetting] = useState<string | null>(null);
  const [saving, setSaving] = useState<{ folder: Folder; passage: Passage } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [tools, setTools] = useState<HTMLElement | null>(null);
  const leaveMap = useRef<(() => boolean) | null>(null);

  const tasks = useMemo(() => board.filter((t) => !t.archived), [board]);
  const rows = useMemo(() => folderRows(tasks, folders, sessions), [tasks, folders, sessions]);
  const mainOne = useMemo(() => main && mainRow(tasks, folders, sessions, main), [tasks, folders, sessions, main]);
  const held = useMemo(() => tasks.filter((t) => onHold(t, folders, main)), [tasks, folders, main]);
  const others = useMemo(() => otherSessions(tasks, folders, main), [tasks, folders, main]);
  const links = useMemo(() => edgesOf(tasks).length, [tasks]);

  useEffect(() => {
    if (covered || saving) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // innermost first
      if (leaveMap.current?.()) return;
      if (resetting) setResetting(null);
      else if (openCard) setOpenCard(null);
      else onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [covered, saving, resetting, openCard, onClose]);

  // a card deleted while it is open in the panel
  useEffect(() => {
    if (openCard && !tasks.some((t) => t.id === openCard)) setOpenCard(null);
  }, [tasks, openCard]);

  const closeCard = useCallback(() => setOpenCard(null), []);

  const reset = async (folder: Folder) => {
    setResetting(null);
    setNotice(null);
    if ((await onUpdateFolder(folder.id, { resetSession: true })) === null) setNotice(`${folder.id === MAIN_SESSION ? 'The main session' : `The session of ${folder.name}`} could not be reset.`);
  };

  const started = rows.filter((r) => r.state !== 'new');
  const fresh = rows.filter((r) => r.state === 'new');
  const running = others.filter((s) => s.now);
  const earlier = others.filter((s) => !s.now);
  const own = mainOne ? [mainOne, ...rows] : rows;
  const counts = [
    { n: runningCount(own, others), text: 'running', live: true },
    { n: own.filter((r) => r.state === 'error').length, text: 'stopped with an error' },
    { n: own.filter((r) => r.state === 'idle').length, text: 'idle' },
    { n: own.filter((r) => r.state === 'new').length, text: 'not started' },
  ].filter((c) => c.n || c.live);

  const isLive = (row: FolderRow) => row.state === 'running' || row.state === 'waiting';
  const panel = (row: FolderRow) => (
    <FolderPanel
      key={row.folder.id}
      row={row}
      api={api}
      covered={covered}
      resetting={resetting === row.folder.id}
      onAskReset={(on) => setResetting(on ? row.folder.id : null)}
      onReset={() => void reset(row.folder)}
      onSaveFirst={(passage) => setSaving({ folder: row.folder, passage })}
      onOpenMemory={onOpenMemory && (() => onOpenMemory(row.folder.id))}
      onOpenCard={setOpenCard}
      settings={
        row.folder.id !== MAIN_SESSION ? (
          <div className="border-t border-white/[0.06] pt-3 text-[11.5px] text-zinc-500">
            <FreshSession folder={row.folder} running={isLive(row)} onUpdate={(changes) => onUpdateFolder(row.folder.id, changes)} />
          </div>
        ) : (
          <MainSettings
            row={row}
            tasks={tasks}
            // like its memory: only the computer that runs the board may change it
            here={api !== null}
            held={held}
            onUpdate={(changes) => onUpdateFolder(MAIN_SESSION, changes)}
            onStop={onStopSession && (() => void onStopSession(MAIN_SESSION))}
            onStartHeld={onStartHeld && (() => void onStartHeld())}
            onOpenCard={setOpenCard}
          />
        )
      }
    />
  );

  return (
    <div className="fixed inset-0 z-40 p-2 sm:p-3" role="dialog" aria-modal="true" aria-label="Sessions">
      <div className="pk-scrim absolute inset-0" onClick={onClose} />

      <div className="pk-panel relative flex h-full w-full flex-col overflow-hidden rounded-2xl border border-white/[0.07] bg-[var(--color-surface-0)]">
        <header className="relative flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-[var(--color-line)] py-3 pr-14 pl-5">
          <h2 className="text-[15px] font-semibold tracking-tight text-zinc-100">Sessions</h2>
          <div role="tablist" aria-label="View" className="flex rounded-lg bg-white/[0.04] p-0.5 text-[12px] font-medium">
            {(
              [
                ['sessions', 'Sessions', 0],
                ['links', 'Links', links],
              ] as const
            ).map(([id, label, n]) => (
              <button
                key={id}
                role="tab"
                aria-selected={tab === id}
                onClick={() => setTab(id)}
                className={cx('rounded-md px-3 py-1 transition', tab === id ? 'bg-[var(--color-surface-3)] text-zinc-100' : 'text-zinc-500 hover:text-zinc-200')}
              >
                {label}
                {n > 0 && <span className="pk-num ml-1.5 font-mono text-[10px] text-zinc-400">{n}</span>}
              </button>
            ))}
          </div>
          {tab === 'sessions' ? (
            <>
              <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-zinc-500">
                {counts.map((c) => (
                  <span key={c.text} className="flex items-center gap-1.5">
                    {c.live && <span className={cx('size-1.5 rounded-full', c.n ? 'pk-ping bg-emerald-400' : 'bg-zinc-600')} />}
                    <span>
                      <span className="pk-num font-semibold text-zinc-200">{c.n}</span> {c.text}
                    </span>
                  </span>
                ))}
              </p>
              <span className="ml-auto hidden text-[11.5px] text-zinc-600 lg:block">Looking costs no tokens</span>
            </>
          ) : (
            <div ref={setTools} className="flex min-w-0 flex-1 flex-wrap items-center gap-3" />
          )}
          <button
            onClick={onClose}
            className="absolute top-3.5 right-4 rounded-md p-1 text-zinc-500 hover:bg-white/5 hover:text-zinc-200"
            aria-label="Close"
          >
            <svg viewBox="0 0 16 16" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.5">
              <path d="M4 4l8 8M12 4l-8 8" strokeLinecap="round" />
            </svg>
          </button>
        </header>

        {notice && (
          <div role="status" className="flex items-start gap-3 border-b border-amber-900/40 bg-amber-950/30 px-5 py-2 text-[12px] text-amber-200">
            <span className="min-w-0 flex-1">{notice}</span>
            <button onClick={() => setNotice(null)} className="shrink-0 text-amber-300 hover:text-amber-100">
              Dismiss
            </button>
          </div>
        )}

        <div className="flex min-h-0 flex-1">
          {tab === 'links' ? (
            <LinksMap
              projectId={projectId}
              tasks={tasks}
              folders={folders}
              tools={tools}
              escape={leaveMap}
              openCard={openCard}
              onOpenCard={setOpenCard}
              onCreate={onCreate}
              onLink={onLink}
              onUnlink={onUnlink}
            />
          ) : (
            // laid out by the room it has, not the window: an open card takes half of it
            <div className="@container min-w-0 flex-1 overflow-y-auto">
              <div className="flex flex-col gap-3.5 p-4 @3xl:p-5">
                {mainOne && panel(mainOne)}
                {!rows.length && (
                  <p className="rounded-xl border border-dashed border-[var(--color-line)] px-4 py-3 text-[12.5px] text-zinc-500">
                    {mainOne
                      ? "No folder has its own session. With one, a folder's cards run in a Claude session of their own, with a separate memory."
                      : "No folder has its own session. With one, Claude works the folder's cards by itself and remembers the earlier ones."}{' '}
                    <button onClick={onOpenFolders} className="text-sky-300 hover:text-sky-200">
                      Open Folders
                    </button>
                  </p>
                )}
                {started.filter(isLive).map(panel)}
                {running.map((s) => (
                  <WorkerPanel key={s.key} session={s} onOpenCard={setOpenCard} />
                ))}
                {started.filter((r) => !isLive(r)).map(panel)}
                {fresh.length > 0 && (
                  <ul className="grid gap-3 @3xl:grid-cols-2" aria-label="Not started">
                    {fresh.map(({ folder, next }) => (
                      <li key={folder.id} className="flex flex-wrap items-center gap-x-2.5 gap-y-1 rounded-xl border border-dashed border-[var(--color-line)] px-4 py-3 text-[12.5px]">
                        <FolderIcon className={FOLDER_TONE[folder.color].text} />
                        <span className="font-medium text-zinc-200">{folder.name}</span>
                        <span className="text-zinc-500">
                          Own session is on, it starts with the first card{next.length > 0 && ` · ${next.length} waiting`}
                        </span>
                        <div className="w-full text-[11.5px]">
                          <FreshSession folder={folder} running={false} onUpdate={(changes) => onUpdateFolder(folder.id, changes)} />
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
                {earlier.length > 0 && <Earlier sessions={earlier} onOpenCard={setOpenCard} />}
              </div>
            </div>
          )}

          {openCard && (
            <div className="pk-drawer w-[min(560px,48%)] shrink-0 border-l border-white/[0.07] max-md:absolute max-md:inset-0 max-md:z-30 max-md:w-full">
              {renderCard(openCard, closeCard, setOpenCard)}
            </div>
          )}
        </div>
      </div>

      {saving && api && (
        <SaveMemory
          api={api}
          folder={saving.folder}
          passage={saving.passage}
          working={own.some((r) => r.folder.id === saving.folder.id && r.state === 'running')}
          resetAfter
          onClose={() => setSaving(null)}
          onSaved={(name) => {
            setSaving(null);
            setResetting(null);
            setNotice(`Saved in ${name}. You find it under Context.`);
          }}
        />
      )}
    </div>
  );
}

/** The main session or a folder's own: how large it is, what it is on, what it knows and which cards it remembers. */
function FolderPanel({
  row,
  api,
  covered,
  resetting,
  onAskReset,
  onReset,
  onSaveFirst,
  onOpenMemory,
  onOpenCard,
  settings,
}: {
  row: FolderRow;
  api: Api | null;
  covered: boolean;
  resetting: boolean;
  onAskReset: (on: boolean) => void;
  onReset: () => void;
  onSaveFirst: (passage: Passage) => void;
  onOpenMemory?: () => void;
  onOpenCard: (id: string) => void;
  /** Below everything else, across the panel. */
  settings?: ReactNode;
}) {
  const { folder, state, now } = row;
  const main = folder.id === MAIN_SESSION;
  const label = main ? 'Main session' : `Session of ${folder.name}`;
  // the size changes with every card: read it again when one starts or ends, and after the memory window was open
  const { memory, error, load, attempt } = useFolderMemory(api, folder, `${now?.id}/${now?.startedAt}/${state}/${covered}`);
  const summary = memory?.summary ?? null;
  const ready = memory?.status === 'ready';
  const { known, older } = useMemo(() => remembered(memory?.runs ?? []), [memory]);
  const tokens = ready ? memory.tokens : null;
  const summarize = () => void attempt(() => api!.summarizeMemory(folder.id).then(load));

  const chip = (r: (typeof known)[number]): Chip => ({ id: r.card.exists ? r.card.id : null, number: r.card.number, title: r.card.title, name: cardName(r) });
  const full: Chip[] = ready ? known.map(chip).reverse() : row.cards.map(taskChip);
  const inFull = now ? [...full.filter((c) => c.id !== now.id), { ...taskChip(now), now: state === 'waiting' ? 'waiting' as const : 'running' as const }] : full;
  const bySummary = older.filter((r) => r.card.id !== now?.id).map(chip).reverse();
  const strip = (
    <div className="flex flex-wrap gap-x-3 gap-y-3">
      <Strip label="Only as a summary" chips={bySummary} faint onOpenCard={onOpenCard} />
      <Strip label={ready ? 'Remembers in full' : 'Cards in this session'} chips={inFull} onOpenCard={onOpenCard} />
    </div>
  );
  const idleSince = memory?.lastActivity ?? row.lastAt;

  return (
    <Panel tone={main ? 'text-sky-300' : FOLDER_TONE[folder.color].text} label={label}>
      <div className="min-w-0 @2xl:row-span-3 @5xl:row-span-2">
        <h3 className="flex items-center gap-2 text-[15px] font-semibold tracking-tight text-zinc-50">
          {!main && <FolderIcon className={cx('size-4', FOLDER_TONE[folder.color].text)} />}
          <span className="min-w-0 truncate">{main ? label : folder.name}</span>
        </h3>
        {main && <p className="mt-0.5 text-[12px] leading-snug text-zinc-500">Takes every card that is not in a folder with its own session.</p>}
        <p className="mt-1 mb-3 text-[12px] text-zinc-500">
          {row.model}
          {row.isDefault && row.model && ' (default)'}
          {!row.model && 'Model set in Claude Code'}
        </p>
        {folder.freshSession && <p className="-mt-2 mb-3 text-[12px] text-zinc-400">Starts fresh for each card</p>}
        <Pill state={state}>{state === 'idle' && idleSince ? `idle · ${relativeTime(idleSince)}` : undefined}</Pill>

        {tokens != null && <Meter tokens={tokens} />}

        {resetting ? (
          <div role="alertdialog" aria-label={main ? 'Reset the main session?' : `Reset the session of ${folder.name}?`} className="mt-3.5 rounded-lg bg-amber-400/[0.08] px-3 py-2.5 text-[12px] leading-relaxed text-amber-200">
            <p className="font-medium">Forget everything this session remembers?</p>
            <p className="mt-0.5 text-amber-200/75">
              The next card starts fresh.
              {summary ? ' The summary goes too, unless you save it as a context file first.' : ready && ' You can have a summary written first and save it.'}
              {state === 'running' && ' Claude is working right now: that run goes on.'}
            </p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {summary ? (
                <button
                  autoFocus
                  onClick={() => onSaveFirst({ title: 'Summary', name: 'memory.md', versions: [{ label: 'Summary', text: summary.text }], note: summary.stale ? 'Claude has worked on since this summary was written.' : undefined })}
                  className={BUTTON}
                >
                  Save summary first…
                </button>
              ) : (
                ready && (
                  <button
                    autoFocus
                    onClick={() => (onAskReset(false), summarize())}
                    disabled={memory.job.running}
                    className={BUTTON}
                  >
                    Write a summary first
                  </button>
                )
              )}
              <button onClick={onReset} className="pk-press rounded-md bg-amber-500/80 px-2.5 py-1 text-[11.5px] font-medium text-amber-950 hover:bg-amber-400">
                Reset
              </button>
              <button onClick={() => onAskReset(false)} className="rounded-md px-2 py-1 text-[11.5px] text-zinc-400 hover:text-zinc-100">
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="mt-3.5 flex flex-wrap gap-1.5">
              {onOpenMemory && folder.sessionId && (
                <button onClick={onOpenMemory} className={BUTTON}>
                  Open memory
                </button>
              )}
              {folder.sessionId && (
                <button onClick={() => onAskReset(true)} className={BUTTON}>
                  Reset session
                </button>
              )}
            </div>
            {tokens != null && tokens >= LARGE_SESSION && !folder.freshSession && (
              <p className="mt-3.5 rounded-lg bg-amber-400/[0.08] px-3 py-2 text-[12px] leading-[1.45] text-amber-200">
                <span className="font-semibold">Reset could pay off.</span> This session is large
                {bySummary.length
                  ? `, and it only remembers ${bySummary.length} earlier ${bySummary.length === 1 ? 'card' : 'cards'} as a summary anyway.`
                  : '. If the next cards need little of what it knows, a fresh one uses far fewer tokens.'}
              </p>
            )}
          </>
        )}
      </div>

      <div className="flex min-w-0 flex-col gap-2.5">
        <p className={LABEL}>Now</p>
        {now ? (
          <NowCard task={now} onOpenCard={onOpenCard} />
        ) : state === 'running' ? (
          <p className="text-[12.5px] text-zinc-400">Starting, or between two cards.</p>
        ) : state === 'error' ? (
          <p className="rounded-lg bg-red-500/[0.08] px-3 py-2 text-[12.5px] leading-relaxed break-words text-red-300">{row.error ?? 'The session stopped with an error.'}</p>
        ) : (
          <p className="text-[12.5px] text-zinc-500">
            {state === 'off'
              ? 'Switched off. Its cards wait for /ticketrail-work in a terminal.'
              : row.waitsFor === 'terminal'
                ? 'A worker in a terminal is there and takes the next cards. This session takes over when it stops.'
                : row.waitsFor === 'slot'
                  ? 'Cards are waiting, but as many sessions run as may run at once. It starts when one of them ends.'
                  : row.next.length > 0
                    ? 'Starting with the next card in a moment.'
                    : folder.freshSession
                      ? 'Nothing to do. The next card starts by itself, in a new session.'
                      : main
                      ? 'Nothing to do. It starts by itself when a card is in Plan or Implement.'
                      : 'Nothing to do. The next card in this folder continues this session.'}
          </p>
        )}
        {(now || row.next.length > 0) && <Next tasks={row.next} onOpenCard={onOpenCard} />}
        {!now && <div className="mt-1.5">{strip}</div>}
      </div>

      <div className="min-w-0 @2xl:col-start-2 @5xl:col-start-3 @5xl:row-start-1">
        <Knows folder={folder} memory={memory} error={error} here={api !== null} onSummarize={summarize} onStop={() => void attempt(() => api!.stopMemorySummary(folder.id).then(load))} onOpenMemory={onOpenMemory} />
      </div>

      {now && <div className="min-w-0 @2xl:col-start-2 @5xl:col-span-2">{strip}</div>}
      {settings && <div className="col-span-full min-w-0">{settings}</div>}
    </Panel>
  );
}

/** What can be set for the main session. For a folder's own session the same is under Folders. */
function MainSettings({
  row,
  tasks,
  here,
  held,
  onUpdate,
  onStop,
  onStartHeld,
  onOpenCard,
}: {
  row: FolderRow;
  tasks: Task[];
  here: boolean;
  held: Task[];
  onUpdate: (changes: FolderChanges) => Promise<unknown>;
  onStop?: () => void;
  onStartHeld?: () => void;
  onOpenCard: (id: string) => void;
}) {
  const { folder, state, now } = row;
  const running = state === 'running' || state === 'waiting';
  const reasons = [...new Set(held.map((t) => HOLD_REASON[t.hold!]))];
  return (
    <div className="flex flex-col gap-3 border-t border-white/[0.06] pt-3 text-[11.5px] text-zinc-500">
      {held.length > 0 && (
        <div role="status" className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg bg-amber-400/[0.08] px-3 py-2.5 text-[12px] leading-relaxed text-amber-200">
          <div className="min-w-0 flex-1 basis-72">
            <p>
              <span className="font-semibold">
                {held.length} {held.length === 1 ? 'card is' : 'cards are'} on hold.
              </span>{' '}
              {held.length === 1 ? reasons[0] : 'They do not start by themselves. Open one to see why, and to start only that one.'}
            </p>
            <div className="mt-1.5 flex text-zinc-300">
              <Chips chips={held.map(taskChip)} limit={4} onOpenCard={onOpenCard} />
            </div>
          </div>
          {here && onStartHeld ? (
            <button onClick={onStartHeld} className="pk-press rounded-md bg-amber-500/80 px-2.5 py-1 text-[11.5px] font-medium text-amber-950 hover:bg-amber-400">
              {held.length === 1 ? 'Start it' : `Start all ${held.length}`}
            </button>
          ) : (
            <span>Start them on the computer that runs the board.</span>
          )}
        </div>
      )}
      {here ? (
        <>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <label className="flex items-center gap-2 text-zinc-300" title="Off: cards outside folders with their own session wait for /ticketrail-work in a terminal">
              <input type="checkbox" checked={folder.ownSession} onChange={(e) => void onUpdate({ ownSession: e.target.checked })} className="accent-sky-500" />
              Start cards by itself
            </label>
            {running && onStop && (
              <button
                onClick={onStop}
                title={now ? `Ends the work on #${now.number}. The card goes back to its lane and waits there until you start it` : 'Ends this run'}
                className="rounded px-1.5 py-0.5 hover:bg-white/5 hover:text-zinc-200"
              >
                Stop
              </button>
            )}
            {!folder.ownSession && now && <span>Claude finishes #{now.number} first.</span>}
          </div>
          <FreshSession folder={folder} running={running} onUpdate={onUpdate} />
          <FolderModel folder={folder} tasks={tasks} running={running} onUpdate={onUpdate} />
          <FolderRights folder={folder} running={running} onUpdate={onUpdate} />
        </>
      ) : (
        <p>Settings of this session can only be changed on the computer that runs the board.</p>
      )}
    </div>
  );
}

/** Someone at work outside the folders' own sessions: a Claude started in a terminal. */
function WorkerPanel({ session, onOpenCard }: { session: OtherSession; onOpenCard: (id: string) => void }) {
  return (
    <Panel tone="text-zinc-400" label={title(session)}>
      <div className="min-w-0">
        <h3 className="truncate text-[15px] font-semibold tracking-tight text-zinc-50">{title(session)}</h3>
        <p className="mt-1 mb-3 text-[12px] text-zinc-500">
          {[session.id && <span key="id" className="font-mono">{session.id.slice(0, 6)}</span>, session.model && modelLabel(session.model)].filter(Boolean).map((part, i) => (
            <span key={i}>
              {i > 0 && ' · '}
              {part}
            </span>
          ))}
        </p>
        <Pill state={session.waiting ? 'waiting' : 'running'} />
      </div>
      <div className="flex min-w-0 flex-col gap-2.5 @5xl:col-span-2">
        <p className="flex flex-wrap gap-x-3">
          <span className={LABEL}>Now</span>
          <FolderDots folders={session.folders} />
        </p>
        <NowCard task={session.now!} onOpenCard={onOpenCard} />
        <div className="flex">
          <Strip label="Cards in this session" chips={session.cards.map((t) => ({ ...taskChip(t), now: t.id !== session.now!.id ? undefined : session.waiting ? 'waiting' as const : 'running' as const }))} onOpenCard={onOpenCard} />
        </div>
      </div>
    </Panel>
  );
}

function Panel({ tone, label, children }: { tone: string; label: string; children: ReactNode }) {
  return (
    <section aria-label={label} className={cx('pk-session rounded-[14px] px-4 py-4 @3xl:px-[18px]', tone)}>
      <div className="grid gap-x-6 gap-y-4 text-zinc-300 @2xl:grid-cols-[230px_minmax(0,1fr)] @5xl:grid-cols-[250px_minmax(0,1fr)_minmax(0,400px)]">{children}</div>
    </section>
  );
}

const PILL = {
  running: { box: 'bg-emerald-400/[0.12] text-emerald-200', dot: 'pk-ping bg-emerald-400', text: 'running' },
  waiting: { box: 'bg-amber-400/[0.12] text-amber-200', dot: 'pk-live bg-amber-400', text: 'waiting on you' },
  error: { box: 'bg-red-500/[0.12] text-red-300', dot: 'bg-red-400', text: 'error' },
  idle: { box: 'bg-white/[0.05] text-zinc-400', dot: 'bg-zinc-600', text: 'idle' },
  new: { box: 'bg-white/[0.05] text-zinc-400', dot: 'bg-zinc-600', text: 'not started' },
  off: { box: 'bg-white/[0.05] text-zinc-400', dot: 'bg-zinc-600', text: 'switched off' },
} as const;

function Pill({ state, children }: { state: keyof typeof PILL; children?: ReactNode }) {
  const look = PILL[state];
  return (
    <span className={cx('inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11.5px] font-medium', look.box)}>
      <span className={cx('size-1.5 rounded-full', look.dot)} />
      {children ?? look.text}
    </span>
  );
}

function Meter({ tokens }: { tokens: number }) {
  return (
    <div className="mt-3.5" title={`${tokens.toLocaleString('en-US')} tokens. Claude reads them again with every step.`}>
      <p className="flex flex-wrap items-baseline gap-x-2 text-[11.5px] text-zinc-500">
        <span className="pk-num text-[21px] leading-none font-semibold tracking-tight text-zinc-50">{tokensShort(tokens)}</span>
        tokens, read again with every step
      </p>
      <div className="mt-2 h-[5px] overflow-hidden rounded-full bg-[var(--color-surface-3)]" aria-hidden="true">
        <div
          className={cx('h-full rounded-full', tokens >= LARGE_SESSION ? 'bg-amber-400' : tokens >= MEDIUM_SESSION ? 'bg-zinc-300' : 'bg-emerald-400')}
          style={{ width: `${Math.min(100, Math.max(2, tokens / (LARGE_SESSION / 50)))}%` }}
        />
      </div>
    </div>
  );
}

function NowCard({ task, onOpenCard }: { task: Task; onOpenCard: (id: string) => void }) {
  const waiting = needsUser(task);
  const ask = task.waiting ? `In the terminal: ${task.waiting.text}` : pendingQuestion(task)?.text;
  return (
    <button
      onClick={() => onOpenCard(task.id)}
      aria-label={`Open #${task.number} ${task.title}`}
      className={cx(
        'relative block w-full overflow-hidden rounded-[10px] border bg-[var(--color-surface-2)] px-3.5 py-2.5 text-left transition',
        waiting ? 'border-amber-400/40 hover:border-amber-400/60' : 'border-emerald-400/30 hover:border-emerald-400/50',
      )}
    >
      <Rail waiting={waiting} />
      <span className="flex items-start gap-3">
        <span className="line-clamp-2 min-w-0 flex-1 text-[13.5px] font-medium text-zinc-100">{task.title}</span>
        <span className="mt-0.5 shrink-0 font-mono text-[10.5px] text-zinc-600">#{task.number}</span>
      </span>
      <span className={cx('mt-2 block rounded-md px-2.5 py-1.5', waiting ? 'bg-amber-400/[0.07]' : 'bg-emerald-400/[0.07]')}>
        <span className="flex items-center gap-2 text-[11.5px]">
          <span className={cx('size-1.5 shrink-0 rounded-full', waiting ? 'pk-live bg-amber-400' : 'pk-ping bg-emerald-400')} />
          <span className={cx('min-w-0 flex-1 truncate font-medium', waiting ? 'text-amber-200' : 'text-emerald-200')}>
            {waiting ? 'Waiting on you' : task.mode === 'plan' ? 'Planning' : 'Working'}
            {!waiting && task.agent && ` · ${task.agent}`}
          </span>
          {!waiting && <Elapsed since={task.startedAt} />}
        </span>
        <span className={cx('mt-0.5 line-clamp-2 text-[12px] leading-[17px] break-words', waiting ? 'text-amber-100/80' : 'text-zinc-300')}>{waiting ? ask : currentStep(task)}</span>
      </span>
    </button>
  );
}

function Next({ tasks, onOpenCard }: { tasks: Task[]; onOpenCard: (id: string) => void }) {
  if (!tasks.length) {
    return (
      <p className="text-[11.5px] text-zinc-500">
        Next <span className="ml-1.5 text-zinc-600">nothing waiting</span>
      </p>
    );
  }
  return (
    <div className="flex items-start gap-2.5">
      <span className="pt-1.5 text-[11.5px] text-zinc-500">Next</span>
      <Chips chips={tasks.map(taskChip)} limit={3} onOpenCard={onOpenCard} />
    </div>
  );
}

interface Chip {
  /** null when the card is no longer on the board. */
  id: string | null;
  number: number | null;
  title: string;
  name: string;
  /** The card being worked, or waiting for the user's answer. */
  now?: 'running' | 'waiting';
}

const taskChip = (t: Task): Chip => ({ id: t.id, number: t.number, title: t.title, name: `#${t.number} ${t.title}` });

function Strip({ label, chips, faint = false, onOpenCard }: { label: string; chips: Chip[]; faint?: boolean; onOpenCard: (id: string) => void }) {
  if (!chips.length) return null;
  return (
    // as wide as it has cards, so the row reads like the session's memory
    <div className="min-w-0 basis-52" style={{ flexGrow: Math.min(chips.length, CHIPS) * (faint ? 0.62 : 1) }} role="group" aria-label={label}>
      <p className="mb-1.5 text-[10.5px] text-zinc-500">{label}</p>
      <Chips chips={chips} limit={CHIPS} fromEnd faint={faint} onOpenCard={onOpenCard} />
    </div>
  );
}

/** `fromEnd`: the last ones matter most, so the first are left out when there are too many. */
function Chips({ chips, limit, fromEnd = false, faint = false, onOpenCard }: { chips: Chip[]; limit: number; fromEnd?: boolean; faint?: boolean; onOpenCard: (id: string) => void }) {
  const [all, setAll] = useState(false);
  const hidden = all ? 0 : Math.max(0, chips.length - limit);
  const shown = !hidden ? chips : fromEnd ? chips.slice(-limit) : chips.slice(0, limit);
  const more = hidden > 0 && (
    <button onClick={() => setAll(true)} className="rounded-md px-2 py-1 text-[11.5px] whitespace-nowrap text-zinc-500 hover:bg-white/5 hover:text-zinc-200">
      {hidden} {fromEnd ? 'earlier' : 'more'}
    </button>
  );
  return (
    <div className="flex min-w-0 flex-1 flex-wrap gap-1.5">
      {fromEnd && more}
      {shown.map((c, i) => (
        <button
          key={c.id ?? `gone-${i}`}
          onClick={() => c.id && onOpenCard(c.id)}
          disabled={!c.id}
          aria-label={c.name}
          title={c.id ? c.name : `${c.name} (no longer on the board)`}
          className={cx(
            'flex min-w-0 flex-1 basis-36 items-center gap-1.5 rounded-md px-2 py-1 text-left text-[11.5px] transition',
            c.now === 'waiting'
              ? 'bg-amber-400/[0.1] text-amber-100 ring-1 ring-amber-400/35 ring-inset'
              : c.now
              ? 'bg-emerald-400/[0.12] text-emerald-100 ring-1 ring-emerald-400/35 ring-inset'
              : faint
                ? 'border border-dashed border-zinc-700 text-zinc-500 enabled:hover:text-zinc-300'
                : 'bg-[var(--color-surface-3)] text-zinc-200 enabled:hover:bg-white/[0.1]',
          )}
        >
          {c.number !== null && <span className="shrink-0 font-mono text-[10.5px] text-zinc-500">#{c.number}</span>}
          <span className="min-w-0 truncate">{c.title}</span>
        </button>
      ))}
      {!fromEnd && more}
    </div>
  );
}

/** The saved summary. Only its buttons start Claude. */
function Knows({
  folder,
  memory,
  error,
  here,
  onSummarize,
  onStop,
  onOpenMemory,
}: {
  folder: Folder;
  memory: FolderMemory | null;
  error: string | null;
  here: boolean;
  onSummarize: () => void;
  onStop: () => void;
  onOpenMemory?: () => void;
}) {
  const summary = memory?.summary ?? null;
  const ready = memory?.status === 'ready';
  const cost = `Runs Claude once on an excerpt: up to about ${EXCERPT_TOKENS.toLocaleString('en-US')} tokens, plus what Claude Code itself needs. The session itself is not touched.`;
  const problem = memory?.job.error ?? error;
  const box = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setLong(el.scrollHeight > el.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [summary?.text]);

  return (
    <div role="group" aria-label={folder.id === MAIN_SESSION ? 'What the main session knows' : `What the session of ${folder.name} knows`}>
      <div className="mb-2 flex min-h-[18px] items-center gap-2.5">
        <p className={cx(LABEL, 'shrink-0')}>What it knows</p>
        {summary && (
          <span className={cx('text-[11px]', summary.stale ? 'text-amber-300' : 'text-zinc-600')} title={summary.stale ? 'Claude has worked on in this session since' : undefined}>
            {summary.stale && 'out of date · '}
            {relativeTime(summary.at)}
          </span>
        )}
        {summary?.stale && ready && !memory.job.running && (
          <button onClick={onSummarize} title={cost} className={cx(BUTTON, '-my-1 ml-auto py-0.5')}>
            Update
          </button>
        )}
      </div>
      {summary && (
        <div ref={box} className="pk-session-notes" data-long={long || undefined}>
          <Markdown>{summary.text}</Markdown>
        </div>
      )}
      {summary && long && onOpenMemory && (
        <button onClick={onOpenMemory} className="mt-1 text-[11.5px] text-sky-300 hover:text-sky-200">
          Read all
        </button>
      )}
      {memory?.job.running ? (
        <p role="status" className="mt-2 flex items-center gap-2 text-[12px] text-zinc-400">
          <span className="pk-live size-1.5 rounded-full bg-emerald-400" /> Claude is writing a summary…
          <button onClick={onStop} className="rounded-md px-2 py-0.5 text-[11.5px] hover:bg-white/5 hover:text-zinc-100">
            Cancel
          </button>
        </p>
      ) : (
        !summary && (
          <p className="rounded-[10px] border border-dashed border-[var(--color-line)] px-3.5 py-3 text-[12.5px] leading-relaxed text-zinc-500">
            {!here ? (
              'Size and summary are only shown on the computer that runs the board.'
            ) : ready ? (
              <>
                No summary yet.{' '}
                <button onClick={onSummarize} title={cost} className="text-sky-300 hover:text-sky-200">
                  Write one
                </button>
              </>
            ) : memory ? (
              memoryNotice(folder, memory.status as Exclude<FolderMemory['status'], 'ready'>)
            ) : problem ? (
              'The memory could not be read.'
            ) : (
              'Loading…'
            )}
          </p>
        )
      )}
      {problem && (
        <p role="alert" className="mt-2 text-[12px] break-words text-red-400">
          {problem}
        </p>
      )}
    </div>
  );
}

function title(s: OtherSession): string {
  if (s.kind === 'main') return 'Main session, earlier';
  if (s.kind === 'reset') return 'Reset folder session';
  if (s.kind === 'off') return 'Folder session, switched off';
  if (s.kind === 'unknown') return 'Earlier worker';
  return s.worker ? `Terminal worker ${s.worker}` : 'Terminal worker';
}

function FolderDots({ folders }: { folders: (Folder | null)[] }) {
  return (
    <span className="flex min-w-0 flex-wrap gap-x-3.5 gap-y-1 text-[12px] text-zinc-300">
      {folders.map((f) => (
        <span key={f?.id ?? 'none'} className="flex min-w-0 items-center gap-1.5">
          <span className={cx('size-1.5 shrink-0 rounded-full', f ? FOLDER_TONE[f.color].dot : 'bg-zinc-600')} />
          <span className="truncate">{f?.name ?? 'No folder'}</span>
        </span>
      ))}
    </span>
  );
}

const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

function Earlier({ sessions, onOpenCard }: { sessions: OtherSession[]; onOpenCard: (id: string) => void }) {
  const [all, setAll] = useState(false);
  const shown = all ? sessions : sessions.slice(0, EARLIER);
  return (
    <section aria-label="Earlier sessions" className="mt-1.5">
      <h3 className="mb-1.5 text-[13px] font-semibold text-zinc-100">Earlier sessions</h3>
      <ul>
        {shown.map((s) => (
          <li
            key={s.key}
            className="flex flex-wrap items-baseline gap-x-4 gap-y-1 border-t border-[var(--color-line-soft)] py-2 text-[12.5px] text-zinc-300 @5xl:grid @5xl:grid-cols-[64px_190px_minmax(0,1fr)_minmax(0,1.3fr)_90px_64px]"
          >
            <span className="font-mono text-[11.5px] text-zinc-500" title={s.id ?? undefined}>
              {s.id?.slice(0, 6)}
            </span>
            <span className="truncate" title={title(s)}>{title(s)}</span>
            <FolderDots folders={s.folders} />
            <CardNumbers cards={s.cards} onOpenCard={onOpenCard} />
            <span className="text-zinc-500">{s.model && modelLabel(s.model)}</span>
            <time dateTime={s.lastAt} title={s.lastAt} className="text-zinc-500 @5xl:text-right">
              {day(s.lastAt)}
            </time>
          </li>
        ))}
      </ul>
      {shown.length < sessions.length && (
        <button onClick={() => setAll(true)} className="mt-1 rounded-md px-2 py-1 text-[11.5px] text-zinc-400 hover:bg-white/5 hover:text-zinc-100">
          Show all {sessions.length}
        </button>
      )}
    </section>
  );
}

function CardNumbers({ cards, onOpenCard }: { cards: Task[]; onOpenCard: (id: string) => void }) {
  const [all, setAll] = useState(false);
  const shown = all ? cards : cards.slice(0, NUMBERS);
  return (
    <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
      <span className="mr-1 text-zinc-400">
        {cards.length} {cards.length === 1 ? 'card' : 'cards'}
      </span>
      {shown.map((t) => (
        <button key={t.id} onClick={() => onOpenCard(t.id)} title={t.title} aria-label={`#${t.number} ${t.title}`} className="font-mono text-[11px] text-zinc-500 hover:text-sky-300">
          #{t.number}
        </button>
      ))}
      {shown.length < cards.length && (
        <button onClick={() => setAll(true)} className="text-[11px] text-zinc-500 hover:text-zinc-200">
          {cards.length - shown.length} more
        </button>
      )}
    </span>
  );
}
