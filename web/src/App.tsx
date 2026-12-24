import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  pointerWithin,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragMoveEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import { ColumnView } from './components/ColumnView.tsx';
import { CardFace } from './components/Card.tsx';
import { CardDetail } from './components/CardDetail.tsx';
import { BoardChat, BoardChatButton } from './components/BoardChat.tsx';
import { apiFor } from './lib/api.ts';
import { useBoard } from './lib/useBoard.ts';
import { useBoardChat } from './lib/useBoardChat.ts';
import { useHoldAnywhere } from './lib/useSpeech.ts';
import { nobodyToWork } from './lib/workers.ts';
import { useProjects, useSelectedProject } from './lib/useProjects.ts';
import { ProjectPicker } from './components/ProjectPicker.tsx';
import { Settings } from './components/Settings.tsx';
import { lazyView } from './lib/lazyView.tsx';
import { WorkerIndicator } from './components/WorkerIndicator.tsx';
import { LinkConfirm } from './components/LinkConfirm.tsx';
import { setConfirmLink, shouldConfirmLink } from './lib/confirmLink.ts';
import { setConfirmDelete, shouldConfirmDelete } from './lib/confirmDelete.ts';
import { DeleteConfirm } from './components/DeleteConfirm.tsx';
import { SpacesModal } from './components/SpacesModal.tsx';
import { FoldersModal } from './components/FoldersModal.tsx';
import { useCollapsed } from './lib/useCollapsed.ts';
import { DONE_VISIBLE, useDensity } from './lib/useDensity.ts';
import { CHANGE_TEXT, type ChangeKind } from './lib/changes.ts';
import { playCue, primeAudio } from './lib/sound.ts';
import { showNotification } from './lib/notify.ts';
import {
  byColumn as groupByColumn,
  dropZone,
  linkOnDrop,
  resolveDrop,
  resolveFolderDrop,
  type DropZone,
} from './lib/drop.ts';
import { FolderDragFace } from './components/FolderGroup.tsx';
import { cx, labelTone } from './lib/ui.ts';
import { matchesSearch, searchTerms } from './lib/search.ts';
import { HOLD_REASON, folderRows, mainRow, onHold, otherSessions, runningCount } from './lib/sessions.ts';
import { MAIN_SESSION, MAX_RELATED, needsUser, type Column, type AgentSummary, type ContextListing, type NotificationSettings, type SkillSummary, type Task } from './lib/types.ts';

// The skills view brings a syntax highlighter; load it only when it is opened.
const SkillsModal = lazyView(() => import('./components/SkillsModal.tsx').then((m) => m.SkillsModal));
const AgentsModal = lazyView(() => import('./components/AgentsModal.tsx').then((m) => m.AgentsModal));
const FolderMemory = lazyView(() => import('./components/FolderMemory.tsx').then((m) => m.FolderMemory));
const ContextModal = lazyView(() => import('./components/ContextModal.tsx').then((m) => m.ContextModal));
const SessionsModal = lazyView(() => import('./components/SessionsModal.tsx').then((m) => m.SessionsModal));

export default function App() {
  const { projects, defaultId, refresh } = useProjects();
  const { selected, select } = useSelectedProject(projects, defaultId);

  // Board-wide, so everyone opening this board gets the same alerts.
  const [settings, setSettings] = useState<NotificationSettings>({ sound: true, desktop: true, onStart: false });
  const [keepSessions, setKeepSessions] = useState(true);
  const [chatReplies, setChatReplies] = useState(true);
  const announce = useCallback(
    (kind: ChangeKind, task: Task) => {
      if (kind === 'started' && !settings.onStart) return;

      if (settings.sound) playCue(kind);
      if (settings.desktop) {
        const text = CHANGE_TEXT[kind];
        showNotification({
          title: text.title,
          body: text.body(task.title),
          tag: task.id,
          onClick: () => setOpenId(task.id),
        });
      }
    },
    [settings],
  );

  const { snapshot, connection, error, dismissError, pause, optimistic, run } = useBoard(selected, announce);
  const api = useMemo(() => (selected ? apiFor(selected) : null), [selected]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  /** A folder header being dragged to sort folders, and where it would land. */
  const [activeFolder, setActiveFolder] = useState<string | null>(null);
  const [overFolder, setOverFolder] = useState<{ column: string; above: string | null } | null>(null);
  const [spacesOpen, setSpacesOpen] = useState(false);
  const [foldersOpen, setFoldersOpen] = useState(false);
  const [skillsOpen, setSkillsOpen] = useState(false);
  const [skillCount, setSkillCount] = useState<number | null>(null);
  const onSkillsChanged = useCallback((list: SkillSummary[]) => setSkillCount(list.length), []);

  const [agentsOpen, setAgentsOpen] = useState(false);
  const [sessionsOpen, setSessionsOpen] = useState(false);
  /** The open space's agents: the header count and the card's agent picker. */
  const [agents, setAgents] = useState<AgentSummary[]>([]);

  /** The scope the context view is open on ("project" or a folder), or null while it is closed. */
  const [contextScope, setContextScope] = useState<string | null>(null);
  const [contextName, setContextName] = useState<string | undefined>(undefined);
  /** The folder whose memory is open. */
  const [memoryOf, setMemoryOf] = useState<string | null>(null);
  const [context, setContext] = useState<ContextListing | null>(null);
  const folderKey = (snapshot?.folders ?? []).map((f) => f.id).join();

  // the counts in the header and under Folders; a deleted folder takes its files along
  useEffect(() => {
    setContext(null);
    if (!api) return;
    let live = true;
    const load = () =>
      api.context().then(
        (found) => live && Array.isArray(found?.project) && setContext(found),
        () => {
          /* an older server has no context route: no counts, nothing else changes */
        },
      );
    void load();
    window.addEventListener('focus', load);
    return () => {
      live = false;
      window.removeEventListener('focus', load);
    };
  }, [api, folderKey]);
  const contextFiles = useMemo(
    () => Object.fromEntries(Object.entries(context?.folders ?? {}).map(([id, files]) => [id, files.length])),
    [context],
  );
  const contextCount = (context?.project.length ?? 0) + Object.values(contextFiles).reduce((a, b) => a + b, 0);

  // reload on focus too: an agent file may have been added in the editor
  useEffect(() => {
    setAgents([]);
    if (!api) return;
    let live = true;
    const load = () =>
      api.agents().then(
        (list) => live && Array.isArray(list) && setAgents(list),
        () => {
          /* an older server has no agents route: no picker, nothing else changes */
        },
      );
    void load();
    window.addEventListener('focus', load);
    return () => {
      live = false;
      window.removeEventListener('focus', load);
    };
  }, [api]);

  // the header shows how many skills the open space has
  useEffect(() => {
    setSkillCount(null);
    if (!api) return;
    let live = true;
    api.skills().then(
      (list) => live && Array.isArray(list) && setSkillCount(list.length),
      () => {
        /* an older server has no skills route: the button still opens and explains */
      },
    );
    return () => {
      live = false;
    };
  }, [api]);
  const collapsed = useCollapsed(selected);
  const [density, setDensity] = useDensity();
  const compact = density === 'compact';
  const [overCardId, setOverCardId] = useState<string | null>(null);
  const [overZone, setOverZone] = useState<DropZone>('before');
  const [labelFilter, setLabelFilter] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const searchBox = useRef<HTMLInputElement>(null);
  const terms = useMemo(() => searchTerms(query), [query]);

  // a search belongs to the board it was typed on
  useEffect(() => setQuery(''), [selected]);

  // "/" jumps to the search from anywhere that is not already a text field
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target;
      if (target instanceof Element && target.closest('input, textarea, select, [contenteditable="true"]')) return;
      e.preventDefault();
      searchBox.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));

  /** Every label in use on this board, for the filter row and the card editor. */
  const allLabels = useMemo(() => {
    const seen = new Map<string, string>();
    for (const task of snapshot?.tasks ?? []) {
      for (const label of task.labels) if (!seen.has(label.toLowerCase())) seen.set(label.toLowerCase(), label);
    }
    return [...seen.values()].sort((a, b) => a.localeCompare(b));
  }, [snapshot?.tasks]);

  // A label that disappears from the board (last card archived) must not leave
  // the board filtered to nothing with no chip left to click.
  useEffect(() => {
    if (labelFilter && !allLabels.some((l) => l.toLowerCase() === labelFilter.toLowerCase())) setLabelFilter(null);
  }, [allLabels, labelFilter]);

  const visible = useMemo(
    () =>
      (snapshot?.tasks ?? []).filter(
        (t) =>
          (!labelFilter || t.labels.some((l) => l.toLowerCase() === labelFilter.toLowerCase())) &&
          matchesSearch(t, terms),
      ),
    [snapshot?.tasks, labelFilter, terms],
  );

  const folders = useMemo(() => snapshot?.folders ?? [], [snapshot?.folders]);
  const main = snapshot?.main;
  const memoryFolder = memoryOf ? [...(main ? [main] : []), ...folders].find((f) => f.id === memoryOf) : undefined;
  /** Cards the main session waits with until they are started by hand. */
  const held = useMemo(() => new Set((snapshot?.tasks ?? []).filter((t) => onHold(t, folders, main)).map((t) => t.id)), [snapshot?.tasks, folders, main]);
  // the server only answers a browser on its own machine
  const openMemory = snapshot?.chatLocal === true ? setMemoryOf : undefined;
  const byColumn = useMemo(() => groupByColumn(visible, folders), [visible, folders]);

  // Links are stored on the card that needs the context; count the other end here.
  const backlinks = useMemo(() => {
    const counts = new Map<string, number>();
    for (const task of snapshot?.tasks ?? []) {
      for (const id of task.related ?? []) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return counts;
  }, [snapshot?.tasks]);

  const open = snapshot?.tasks.find((t) => t.id === openId) ?? null;
  /** Claude sessions at work on this board, for the Sessions button. */
  const sessionsRunning = useMemo(() => {
    const tasks = snapshot?.tasks ?? [];
    const sessions = snapshot?.workers?.folderSessions ?? [];
    const own = [...(main ? [mainRow(tasks, folders, sessions, main)] : []), ...folderRows(tasks, folders, sessions)];
    return runningCount(own, otherSessions(tasks, folders, main));
  }, [snapshot?.tasks, folders, main, snapshot?.workers?.folderSessions]);
  const active = snapshot?.tasks.find((t) => t.id === activeId) ?? null;
  const blocked = (snapshot?.tasks ?? []).filter((t) => needsUser(t)).length;
  useEffect(() => {
    if (snapshot?.settings) setSettings(snapshot.settings);
  }, [snapshot?.settings]);
  useEffect(() => {
    if (typeof snapshot?.keepSessions === 'boolean') setKeepSessions(snapshot.keepSessions);
  }, [snapshot?.keepSessions]);
  useEffect(() => {
    if (typeof snapshot?.chatReplies === 'boolean') setChatReplies(snapshot.chatReplies);
  }, [snapshot?.chatReplies]);

  const boardChat = useBoardChat(selected, snapshot?.boardChat ?? []);
  const boardChatState = snapshot?.chat?.find((c) => c.task === 'board') ?? null;
  // only where Claude would answer: it runs on the machine serving the board, and can be turned off
  const boardChatHere = chatReplies && snapshot?.chatLocal === true && Array.isArray(snapshot.boardChat);
  // an open card has its own chat for this
  useHoldAnywhere(boardChatHere && !open ? `board:${selected}` : null, () => boardChat.open || boardChat.setOpen(true));

  // A browser will not play a sound before the page has been interacted with.
  useEffect(() => {
    const wake = () => primeAudio();
    window.addEventListener('pointerdown', wake, { once: true });
    window.addEventListener('keydown', wake, { once: true });
    return () => {
      window.removeEventListener('pointerdown', wake);
      window.removeEventListener('keydown', wake);
    };
  }, []);

  const current = projects.find((p) => p.id === selected) ?? null;
  // the registry knows the name before the board snapshot arrives
  const projectName = current?.name ?? snapshot?.project?.name ?? snapshot?.title ?? null;

  // Two boards open in two tabs are otherwise impossible to tell apart.
  useEffect(() => {
    if (projectName) document.title = `${projectName} · Ticketrail`;
  }, [projectName]);

  // The alert worth having most is about the project you are not looking at.
  const blockedElsewhere = useRef<Record<string, number>>({});
  useEffect(() => {
    for (const project of projects) {
      const previous = blockedElsewhere.current[project.id];
      blockedElsewhere.current[project.id] = project.summary.blocked;
      if (previous === undefined || project.id === selected) continue;
      if (project.summary.blocked > previous) {
        if (settings.sound) playCue('needs-you');
        if (settings.desktop) {
          showNotification({
            title: `${project.name} needs your answer`,
            body: `${project.summary.blocked} card${project.summary.blocked > 1 ? 's' : ''} waiting`,
            tag: `project-${project.id}`,
            onClick: () => select(project.id),
          });
        }
      }
    }
  }, [projects, selected, settings, select]);

  const onDragStart = (event: DragStartEvent) => {
    pause(true);
    const id = String(event.active.id);
    if (id.startsWith('folderdrag:')) setActiveFolder(id.split(':')[2]);
    else setActiveId(id.replace('card:', ''));
  };

  /**
   * Which folder a dragged folder would land above, in the lane under the
   * pointer: a header or a filed card means that folder, an unfiled card means
   * the top, the lane body means the bottom.
   */
  const folderTarget = (event: DragMoveEvent | DragEndEvent): { column: string; above: string | null } | null => {
    const over = event.over ? String(event.over.id) : '';
    if (over.startsWith('folder:')) {
      const [, column, id] = over.split(':');
      return { column, above: id };
    }
    if (over.startsWith('col:')) return { column: over.slice(4), above: null };
    if (over.startsWith('card:')) {
      const card = snapshot?.tasks.find((t) => t.id === over.slice(5));
      if (!card) return null;
      const filed = folders.some((f) => f.id === card.folder) ? card.folder : null;
      return { column: card.column, above: filed ?? folders.find((f) => f.id !== activeFolder)?.id ?? null };
    }
    return null;
  };

  /** Which card the pointer is over, and whether it is in that card's reorder or link zone. */
  const pointerOver = (event: DragMoveEvent | DragEndEvent): { cardId: string | null; zone: DropZone } => {
    const over = event.over ? String(event.over.id) : '';
    if (!event.over || !over.startsWith('card:')) return { cardId: null, zone: 'before' };
    const start = event.activatorEvent as PointerEvent;
    const y = (start?.clientY ?? 0) + event.delta.y;
    return { cardId: over.slice(5), zone: dropZone(y, event.over.rect) };
  };

  // onDragMove rather than onDragOver: the zone changes while the pointer stays on one card
  const onDragMove = (event: DragMoveEvent) => {
    if (activeFolder) return setOverFolder(folderTarget(event));
    const { cardId, zone } = pointerOver(event);
    setOverCardId(cardId);
    setOverZone(zone);
  };

  /** A drop that would link two cards, held until the user confirms it. */
  const [pendingLink, setPendingLink] = useState<{ dragged: Task; target: Task } | null>(null);
  const [confirmLinks, setConfirmLinks] = useState(() => shouldConfirmLink());
  /** A delete waiting for the user to confirm it, and how to close the card's view once it is gone. */
  const [pendingDelete, setPendingDelete] = useState<{ task: Task; close: () => void } | null>(null);
  const [confirmDeletes, setConfirmDeletes] = useState(() => shouldConfirmDelete());
  const deleteCard = (task: Task, close: () => void) => {
    close();
    void run(() => api!.deleteCard(task.id).then((r) => (refresh(), r)));
  };
  const link = (targetId: string, related: string[]) =>
    void run(() => api!.patch(targetId, { related }).then((t) => (refresh(), t)));

  /** A card's detail: the drawer over the board, or a panel inside the Sessions view. */
  const cardDetail = (
    task: Task,
    { onClose, onOpenCard, embedded = false }: { onClose: () => void; onOpenCard: (id: string) => void; embedded?: boolean },
  ) => (
    <CardDetail
      key={task.id}
      task={task}
      projectId={selected!}
      embedded={embedded}
      hold={
        held.has(task.id)
          ? { reason: HOLD_REASON[task.hold!], onStart: snapshot?.chatLocal ? () => void run(() => api!.startHeld([task.id]).then((r) => (refresh(), r))) : undefined }
          : null
      }
      onClose={onClose}
      onPatch={(changes) => void run(() => api!.patch(task.id, changes).then((t) => (refresh(), t)))}
      onReply={(text, answer) => void run(() => api!.reply(task.id, text, answer).then((t) => (refresh(), t)))}
      chat={{
        // an older server sends no chatLocal: messages are notes there
        direct: chatReplies && snapshot?.chatLocal === true,
        state: snapshot?.chat?.find((c) => c.task === task.id) ?? null,
        unattended: nobodyToWork(task, folders, snapshot?.workers, snapshot?.tasks ?? []),
        onStart: (mode) => void run(() => api!.startFromChat(task.id, mode).then((t) => (refresh(), t))),
        onAct: (message, action, what) => run(() => api!.settleChatAction(task.id, message, action, what).then((r) => (refresh(), r))),
        onStop: () => void run(() => api!.stopChat(task.id)),
        onRetry: () => void run(() => api!.retryChat(task.id)),
      }}
      onUpload={async (files) => {
        for (const file of files) await run(() => api!.upload(task.id, file));
      }}
      onRemoveAttachment={(fileId) => void run(() => api!.removeAttachment(task.id, fileId))}
      onDerive={() => void run(() => api!.derive(task.id).then((t) => (refresh(), t)))}
      labelSuggestions={allLabels}
      allTasks={snapshot?.tasks ?? []}
      onOpenCard={onOpenCard}
      folders={folders}
      onCreateFolder={(name, options) => run(() => api!.createFolder(name, options))}
      onUpdateFolder={(id, changes) => void run(() => api!.updateFolder(id, changes))}
      agents={agents}
      workers={snapshot?.workers?.workers ?? []}
      onManageAgents={() => {
        onClose();
        setSessionsOpen(false);
        setAgentsOpen(true);
      }}
      onDelete={() => (shouldConfirmDelete() ? setPendingDelete({ task, close: onClose }) : deleteCard(task, onClose))}
    />
  );

  const onDragEnd = (event: DragEndEvent) => {
    if (activeFolder) {
      const target = folderTarget(event);
      const moved = target ? resolveFolderDrop(folders, activeFolder, target.above) : null;
      setActiveFolder(null);
      setOverFolder(null);
      pause(false);
      if (moved) void run(() => api!.updateFolder(activeFolder, moved));
      return;
    }

    const taskId = String(event.active.id).replace('card:', '');
    setActiveId(null);
    setOverCardId(null);

    // Dropped low on another card: the dragged card becomes that card's related
    // context, and neither card moves.
    const { cardId, zone } = pointerOver(event);
    const target = cardId ? snapshot?.tasks.find((t) => t.id === cardId) : undefined;
    if (target && zone === 'link' && target.id !== taskId) {
      const related = linkOnDrop(target, taskId);
      const dragged = snapshot?.tasks.find((t) => t.id === taskId);
      pause(false);
      if (!related || !dragged) return;
      if (shouldConfirmLink()) return setPendingLink({ dragged, target });
      return link(target.id, related);
    }

    const task = snapshot?.tasks.find((t) => t.id === taskId);
    const drop = event.over && task ? resolveDrop(snapshot!.tasks, taskId, String(event.over.id), folders) : null;
    if (!drop || !task) return pause(false);

    // Applying the move locally first is also what keeps your own drags silent:
    // the echo that comes back over SSE carries no change to announce.
    optimistic({ ...task, column: drop.column, folder: drop.folder });
    void run(() => api!.patch(taskId, drop)).finally(() => pause(false));
  };

  if (!snapshot) {
    const reachable = connection === 'connecting';
    return (
      <div className="flex h-full flex-col">
        <header className="pk-header flex items-center gap-3 px-5 py-3">
          <img src="/favicon.svg" alt="" className="size-7" />
          <span className="text-[14px] font-semibold tracking-[-0.01em] text-zinc-300">Ticketrail</span>
          <span className="ml-3 text-[12px] text-zinc-500" role="status">
            {reachable ? 'Connecting to the board…' : 'The board server is not reachable.'}
          </span>
        </header>
        <div className="flex min-h-0 flex-1 gap-3 overflow-hidden px-5 py-4" aria-hidden="true">
          {[5, 3, 2, 4, 1].map((cards, lane) => (
            <div key={lane} className={cx('pk-lane flex min-w-[208px] max-w-[380px] flex-1 basis-0 flex-col gap-2 rounded-2xl p-3.5', !reachable && 'opacity-40')}>
              <div className="pk-skeleton mb-3 h-3.5 w-24 rounded" />
              {Array.from({ length: cards }, (_, i) => (
                <div key={i} className={cx('h-[72px] rounded-[10px]', reachable && 'pk-skeleton')} style={{ opacity: 1 - i * 0.16 }} />
              ))}
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <header className="pk-header relative z-30 flex items-center gap-3 px-5 py-2.5">
        <div className="flex items-center gap-2.5 pr-1">
          <img src="/favicon.svg" alt="Ticketrail" className="size-7" />
          <span className="hidden h-5 w-px bg-white/10 md:block" aria-hidden="true" />
        </div>

        <ProjectPicker
          projects={projects}
          current={current}
          onSelect={select}
          onConfigure={() => setSpacesOpen(true)}
        />

        {blocked > 0 && (
          <span className="inline-flex items-center gap-1.5 rounded-md border border-amber-400/25 bg-amber-400/10 px-2 py-0.5 text-[11px] font-medium text-amber-200">
            <span className="size-1.5 rounded-full bg-amber-400 pk-live" aria-hidden="true" />
            {blocked} waiting on you
          </span>
        )}

        <div className="relative ml-auto w-full max-w-[280px] min-w-[140px]">
          <svg
            viewBox="0 0 16 16"
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-zinc-500"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
          >
            <circle cx="7" cy="7" r="4.5" />
            <path d="M10.5 10.5L14 14" strokeLinecap="round" />
          </svg>
          <input
            ref={searchBox}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setQuery('');
                e.currentTarget.blur();
              }
            }}
            placeholder="Search cards"
            aria-label="Search cards by title and description"
            title="Search titles and descriptions — press / to jump here"
            className={cx(
              'w-full rounded-lg border bg-white/[0.035] py-1.5 pr-16 pl-8 text-[12.5px] text-zinc-100 outline-none transition placeholder:text-zinc-500 hover:bg-white/[0.05] focus:bg-white/[0.06] [&::-webkit-search-cancel-button]:hidden',
              terms.length ? 'border-sky-400/50' : 'border-white/[0.07] focus:border-sky-400/60',
            )}
          />
          {terms.length > 0 ? (
            <span className="absolute top-1/2 right-1.5 flex -translate-y-1/2 items-center gap-1">
              <span className="text-[10.5px] text-zinc-500" aria-live="polite">
                {visible.length} {visible.length === 1 ? 'card' : 'cards'}
              </span>
              <button
                onClick={() => {
                  setQuery('');
                  searchBox.current?.focus();
                }}
                className="rounded p-0.5 text-zinc-500 hover:bg-white/10 hover:text-zinc-200"
                aria-label="Clear search"
              >
                <svg viewBox="0 0 16 16" className="size-3" fill="none" stroke="currentColor" strokeWidth="1.8">
                  <path d="M4 4l8 8M12 4l-8 8" strokeLinecap="round" />
                </svg>
              </button>
            </span>
          ) : (
            <kbd className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 rounded-[4px] border border-white/10 bg-white/[0.04] px-1.5 font-mono text-[10px] text-zinc-500">
              /
            </kbd>
          )}
        </div>

        <nav className="flex items-center gap-1 text-[12px] text-zinc-400" aria-label="Board tools">
          <button
            onClick={() => setContextScope('project')}
            aria-label={contextCount ? `Context · ${contextCount}` : 'Context'}
            className="pk-press inline-flex items-center rounded-lg px-2.5 py-1.5 font-medium hover:bg-white/[0.06] hover:text-zinc-100"
            title="CLAUDE.md and other Markdown files Claude gets with the cards of this project or of one folder"
          >
            Context
            {contextCount ? <span className="pk-num ml-1.5 rounded bg-white/[0.06] px-1 font-mono text-[10px] text-zinc-400">{contextCount}</span> : null}
          </button>
          <button
            onClick={() => setSkillsOpen(true)}
            aria-label={skillCount ? `Skills · ${skillCount}` : 'Skills'}
            className="pk-press inline-flex items-center rounded-lg px-2.5 py-1.5 font-medium hover:bg-white/[0.06] hover:text-zinc-100"
            title="This project's Claude skills (.claude/skills)"
          >
            Skills
            {skillCount ? <span className="pk-num ml-1.5 rounded bg-white/[0.06] px-1 font-mono text-[10px] text-zinc-400">{skillCount}</span> : null}
          </button>
          <button
            onClick={() => setAgentsOpen(true)}
            aria-label={agents.length ? `Agents · ${agents.length}` : 'Agents'}
            className="pk-press inline-flex items-center rounded-lg px-2.5 py-1.5 font-medium hover:bg-white/[0.06] hover:text-zinc-100"
            title="This project's Claude agents (.claude/agents); assign one to a card"
          >
            Agents
            {agents.length ? <span className="pk-num ml-1.5 rounded bg-white/[0.06] px-1 font-mono text-[10px] text-zinc-400">{agents.length}</span> : null}
          </button>
          <button
            onClick={() => setSessionsOpen(true)}
            aria-label={sessionsRunning ? `Sessions · ${sessionsRunning} running` : 'Sessions'}
            className="pk-press inline-flex items-center rounded-lg px-2.5 py-1.5 font-medium hover:bg-white/[0.06] hover:text-zinc-100"
            title="Every Claude session, what it works on and what it remembers; and how the cards are linked"
          >
            Sessions
            {sessionsRunning ? <span className="pk-num ml-1.5 rounded bg-emerald-400/[0.12] px-1 font-mono text-[10px] text-emerald-300">{sessionsRunning}</span> : null}
          </button>
          <button
            onClick={() => setFoldersOpen(true)}
            aria-label={folders.length ? `Folders · ${folders.length}` : 'Folders'}
            className="pk-press inline-flex items-center rounded-lg px-2.5 py-1.5 font-medium hover:bg-white/[0.06] hover:text-zinc-100"
            title="Optional folders that group cards in every lane"
          >
            Folders
            {folders.length ? <span className="pk-num ml-1.5 rounded bg-white/[0.06] px-1 font-mono text-[10px] text-zinc-400">{folders.length}</span> : null}
          </button>
          <div className="mx-1 flex items-center rounded-lg bg-white/[0.04] p-0.5" role="group" aria-label="Card density">
            {(
              [
                ['comfortable', 'Comfortable cards: title, labels and details', 'M2.5 3h11v4h-11zM2.5 9h11v4h-11z'],
                ['compact', 'Compact cards: one row each, fits long lanes on screen', 'M2.5 3h11M2.5 6.3h11M2.5 9.7h11M2.5 13h11'],
              ] as const
            ).map(([value, label, d]) => (
              <button
                key={value}
                onClick={() => setDensity(value)}
                aria-pressed={density === value}
                aria-label={label}
                title={label}
                className={cx(
                  'pk-press rounded-md p-1.5',
                  density === value ? 'bg-white/[0.09] text-zinc-100' : 'text-zinc-500 hover:text-zinc-200',
                )}
              >
                <svg viewBox="0 0 16 16" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
                  <path d={d} strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
            ))}
          </div>
          <Settings
            confirmDeletes={confirmDeletes}
            onConfirmDeletesChange={(on) => {
              setConfirmDelete(on);
              setConfirmDeletes(on);
            }}
            confirmLinks={confirmLinks}
            onConfirmLinksChange={(on) => {
              setConfirmLink(on);
              setConfirmLinks(on);
            }}
            settings={settings}
            onChange={(changes) => {
              setSettings((s) => ({ ...s, ...changes }));
              void run(() => api!.saveSettings(changes));
            }}
            keepSessions={keepSessions}
            onKeepSessionsChange={(on) => {
              setKeepSessions(on);
              void run(() => api!.saveKeepSessions(on));
            }}
            chatReplies={chatReplies}
            onChatRepliesChange={(on) => {
              setChatReplies(on);
              void run(() => api!.saveChatReplies(on));
            }}
            mainSession={main?.ownSession}
            onMainSessionChange={main && snapshot?.chatLocal ? (on) => void run(() => api!.updateFolder(MAIN_SESSION, { ownSession: on })) : undefined}
          />
          <WorkerIndicator
            connection={connection}
            workers={snapshot?.workers}
            tasks={snapshot?.tasks ?? []}
            onOpenCard={setOpenId}
          />
        </nav>
      </header>

      {allLabels.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 px-5 pt-3">
          <span className="mr-1 text-[11px] font-medium text-zinc-500">Filter by label</span>
          {allLabels.map((label) => {
            const on = labelFilter?.toLowerCase() === label.toLowerCase();
            return (
              <button
                key={label}
                onClick={() => setLabelFilter(on ? null : label)}
                className={cx(
                  'pk-press rounded-md px-2 py-0.5 text-[11px] font-medium',
                  labelTone(label),
                  on ? 'ring-1 ring-current' : 'opacity-55 hover:opacity-100',
                )}
              >
                {label}
              </button>
            );
          })}
          {labelFilter && (
            <button onClick={() => setLabelFilter(null)} className="ml-1 rounded px-1 text-[11px] text-zinc-500 underline-offset-2 hover:text-zinc-200 hover:underline">
              Clear filter
            </button>
          )}
        </div>
      )}

      {error && (
        <div className="mx-5 mt-3 flex items-center gap-3 rounded-lg border border-red-400/25 bg-red-500/10 px-3.5 py-2 text-[12px] text-red-100" role="alert">
          <svg viewBox="0 0 16 16" className="size-3.5 shrink-0 text-red-300" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
            <circle cx="8" cy="8" r="6" />
            <path d="M8 5v3.5M8 11h.01" strokeLinecap="round" />
          </svg>
          {error}
          <button onClick={dismissError} className="ml-auto rounded px-1.5 py-0.5 text-red-200 hover:bg-red-400/10 hover:text-red-50">
            Dismiss
          </button>
        </div>
      )}

      <div className="relative flex min-h-0 flex-1">
      <DndContext
        sensors={sensors}
        collisionDetection={pointerWithin}
        onDragStart={onDragStart}
        onDragMove={onDragMove}
        onDragEnd={onDragEnd}
        onDragCancel={() => {
          setActiveId(null);
          setOverCardId(null);
          setActiveFolder(null);
          setOverFolder(null);
          pause(false);
        }}
      >
        <main
          className="flex min-h-0 min-w-0 flex-1 gap-3 overflow-x-auto px-5 pt-3 pb-4"
          // room to scroll a lane's last card clear of the chat button
          style={boardChatHere ? ({ '--lane-end': '3.75rem' } as CSSProperties) : undefined}
        >
          {snapshot.columns.map((meta) => (
            <ColumnView
              key={meta.id}
              meta={meta}
              tasks={byColumn.get(meta.id) ?? []}
              overCardId={activeId ? overCardId : null}
              overZone={overZone}
              draggingId={activeId}
              backlinks={backlinks}
              folders={folders}
              folderSessions={snapshot.workers?.folderSessions}
              held={held}
              collapsed={collapsed}
              overFolderId={overFolder?.column === meta.id ? overFolder.above : null}
              compact={compact}
              // finished work piles up: fold all but the latest, unless a search or filter is narrowing the board
              limit={meta.id === 'done' && !terms.length && !labelFilter ? DONE_VISIBLE : undefined}
              onOpen={(task) => setOpenId(task.id)}
              onOpenMemory={openMemory}
              onAnswer={(task, question, label) =>
                void run(() => api!.reply(task.id, label, { answers: question.id, choices: [label] }).then((t) => (refresh(), t)))
              }
              onCreate={
                meta.id === 'backlog'
                  ? (title) => void run(() => api!.create({ title, column: 'backlog' }).then(refresh))
                  : undefined
              }
            />
          ))}
        </main>

        <DragOverlay dropAnimation={null}>
          {active ? (
            <CardFace task={active} dragging compact={compact} folder={folders.find((f) => f.id === active.folder)} />
          ) : activeFolder && folders.find((f) => f.id === activeFolder) ? (
            <FolderDragFace folder={folders.find((f) => f.id === activeFolder)!} />
          ) : null}
        </DragOverlay>
      </DndContext>

      {boardChatHere && !boardChat.open && (
        <BoardChatButton
          unread={boardChat.unread}
          busy={boardChatState?.status === 'thinking' || boardChatState?.status === 'queued'}
          onClick={() => boardChat.setOpen(true)}
        />
      )}
      {boardChatHere && boardChat.open && api && (
        <BoardChat
          key={selected}
          space={selected!}
          messages={snapshot.boardChat ?? []}
          state={boardChatState}
          tasks={snapshot.tasks}
          folders={folders}
          draft={boardChat.draft}
          onDraft={boardChat.setDraft}
          onSend={(text) =>
            // nothing typed is lost when the message could not be sent
            void run(() => api.sayToBoard(text)).then((sent) => sent || boardChat.setDraft(text))
          }
          onStop={() => void run(() => api.stopBoardChat())}
          onRetry={() => void run(() => api.retryBoardChat())}
          onCreate={(message, index) => run(() => api.createFromBoardChat(message, index).then((t) => (refresh(), t)))}
          onAct={(message, action, what) => run(() => api.settleChatAction(null, message, action, what).then((r) => (refresh(), r)))}
          onOpenCard={setOpenId}
          onClear={() => void run(() => api.clearBoardChat())}
          onClose={() => boardChat.setOpen(false)}
          focus={boardChat.opened}
        />
      )}
      </div>

      {foldersOpen && (
        <FoldersModal
          folders={folders}
          tasks={snapshot.tasks}
          onClose={() => setFoldersOpen(false)}
          sessions={snapshot.workers?.folderSessions ?? []}
          onCreate={(name, options) => run(() => api!.createFolder(name, options))}
          onUpdate={(id, changes) => run(() => api!.updateFolder(id, changes))}
          onDelete={(id) => run(() => api!.deleteFolder(id))}
          onStopSession={(id) => run(() => api!.stopFolderSession(id))}
          contextFiles={contextFiles}
          onOpenContext={(id) => {
            setFoldersOpen(false);
            setContextScope(id);
          }}
          onOpenMemory={openMemory && ((id) => (setFoldersOpen(false), openMemory(id)))}
        />
      )}

      {contextScope && api && (
        <Suspense fallback={null}>
          <ContextModal
            key={selected}
            api={api}
            folders={folders}
            initialScope={contextScope}
            initialName={contextName}
            onClose={() => (setContextScope(null), setContextName(undefined))}
            onChanged={setContext}
          />
        </Suspense>
      )}

      {skillsOpen && api && (
        <Suspense fallback={null}>
          <SkillsModal key={selected} api={api} onClose={() => setSkillsOpen(false)} onChanged={onSkillsChanged} />
        </Suspense>
      )}

      {pendingDelete && (
        <DeleteConfirm
          task={pendingDelete.task}
          linkedFrom={(snapshot?.tasks ?? []).filter(
            (t) => (t.related ?? []).includes(pendingDelete.task.id) || t.derivedFrom === pendingDelete.task.id,
          )}
          onCancel={() => setPendingDelete(null)}
          onConfirm={(dontAskAgain) => {
            const { task, close } = pendingDelete;
            setPendingDelete(null);
            if (dontAskAgain) {
              setConfirmDelete(false);
              setConfirmDeletes(false);
            }
            deleteCard(task, close);
          }}
        />
      )}

      {pendingLink && (
        <LinkConfirm
          dragged={pendingLink.dragged}
          target={pendingLink.target}
          onCancel={() => setPendingLink(null)}
          onConfirm={(dontAskAgain) => {
            const { dragged, target } = pendingLink;
            setPendingLink(null);
            if (dontAskAgain) {
              setConfirmLink(false);
              setConfirmLinks(false);
            }
            // the board may have moved on while the dialog was open: link against the card as it is now
            const current = snapshot?.tasks.find((t) => t.id === target.id);
            const related = current ? linkOnDrop(current, dragged.id) : null;
            if (related) link(target.id, related);
          }}
        />
      )}

      {sessionsOpen && api && selected && snapshot && (
        <Suspense fallback={null}>
          <SessionsModal
            key={selected}
            projectId={selected}
            tasks={snapshot.tasks}
            folders={folders}
            main={main}
            sessions={snapshot.workers?.folderSessions ?? []}
            onStopSession={(id) => run(() => api!.stopFolderSession(id))}
            onStartHeld={() => run(() => api!.startHeld().then((r) => (refresh(), r)))}
            api={openMemory ? api : null}
            covered={Boolean(memoryFolder || pendingDelete)}
            onUpdateFolder={(id, changes) => run(() => api!.updateFolder(id, changes))}
            onOpenMemory={openMemory}
            onOpenFolders={() => (setSessionsOpen(false), setFoldersOpen(true))}
            onClose={() => setSessionsOpen(false)}
            onCreate={async (title) => {
              const task = await run(() => api!.create({ title, column: 'backlog' }));
              refresh();
              return task;
            }}
            renderCard={(id, close, openOther) => {
              const task = snapshot.tasks.find((t) => t.id === id);
              return task ? cardDetail(task, { onClose: close, onOpenCard: openOther, embedded: true }) : null;
            }}
            onLink={(from, to) => {
              const card = snapshot.tasks.find((t) => t.id === from);
              if (!card) return 'That card is gone.';
              if ((card.related ?? []).includes(to)) return 'These cards are already linked.';
              const related = linkOnDrop(card, to);
              if (!related) return `#${card.number} already links ${MAX_RELATED} cards, the most one card can have.`;
              link(from, related);
              return null;
            }}
            onUnlink={(from, to) => {
              const card = snapshot.tasks.find((t) => t.id === from);
              if (card) link(from, (card.related ?? []).filter((id) => id !== to));
            }}
          />
        </Suspense>
      )}

      {/* after the sessions view, which it can be opened from and returns to */}
      {memoryFolder && api && (
        <Suspense fallback={null}>
          <FolderMemory
            key={`${selected}/${memoryFolder.id}`}
            api={api}
            folder={memoryFolder}
            session={snapshot.workers?.folderSessions?.find((s) => s.folder === memoryFolder.id)}
            onClose={() => setMemoryOf(null)}
            onOpenCard={(id) => (setMemoryOf(null), setSessionsOpen(false), setOpenId(id))}
            onOpenContext={(name, scope) => {
              setMemoryOf(null);
              setSessionsOpen(false);
              setContextName(name);
              setContextScope(scope);
            }}
          />
        </Suspense>
      )}

      {agentsOpen && api && (
        <Suspense fallback={null}>
          <AgentsModal key={selected} api={api} onClose={() => setAgentsOpen(false)} onChanged={setAgents} />
        </Suspense>
      )}

      {spacesOpen && (
        <SpacesModal
          projects={projects}
          currentId={selected}
          defaultId={defaultId}
          onClose={() => setSpacesOpen(false)}
          onChanged={refresh}
        />
      )}

      {open && (
        cardDetail(open, { onClose: () => setOpenId(null), onOpenCard: setOpenId })
      )}
    </div>
  );
}
