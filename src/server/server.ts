import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { refuse, Store, type BoardConfig } from '../core/store.ts';
import {
  addProject,
  describeProject,
  describeProjects,
  findProject,
  isBoard,
  projectId,
  removeProject,
  shortenPath,
} from '../core/registry.ts';
import { MAIN_SESSION } from '../core/folder.ts';
import { cliCommand, initBoard } from '../core/board-init.ts';
import { catchesCommand, toRule } from '../core/permissions.ts';
import { chooseFolder } from './folder-dialog.ts';
import { BoardWatcher, type BoardEvent } from '../core/watch.ts';
import { workerPresence } from '../core/presence.ts';
import { createAgent, deleteAgent, listAgents, readAgent, writeAgent } from '../core/agents.ts';
import { appendContext, changeContext, createContext, deleteContext, listContext, readContext, writeContext } from '../core/context.ts';
import { createSkill, deleteSkill, deleteSkills, listSkills, readSkill, writeSkill } from '../core/skills.ts';
import { forgetScans, importSkills, scanRepo } from '../core/skill-import.ts';
import { COLUMNS, COLUMN_HINTS, COLUMN_LABELS, isColumn, isTaskType, stopMessage, TASK_TYPES } from '../core/task.ts';
import { displayName, mimeForExtension } from '../core/files.ts';
import { Router, readJsonBody, sendJson, type Ctx, type Handler } from './http.ts';
import { SseHub } from './sse.ts';
import { readMemory, readMemoryRun } from '../core/folder-memory.ts';
import { MemoryRunner, type MemoryRunnerOptions } from './memory-runner.ts';
import { sendSavedSession, sendSession, streamSession } from './session.ts';
import { streamToFile } from './upload.ts';
import { resolveWebRoot, serveStatic } from './static.ts';
import { FolderRunner, type FolderRunnerOptions } from './folder-runner.ts';
import { BoardChat } from '../core/board-chat.ts';
import { settleAction } from '../core/chat-actions.ts';
import { BOARD_CHAT, ChatRunner, type ChatRunnerOptions } from './chat-runner.ts';

export interface ServerHandle {
  port: number;
  url: string;
  close(): Promise<void>;
}

/** The settings the browser may see and change. */
function settingsOf(config: BoardConfig) {
  const { title, notifications, keepSessions, chatReplies } = config;
  return { title, notifications, keepSessions, chatReplies };
}

function snapshot(store: Store, runner?: FolderRunner | null, chat?: ChatRunner | null) {
  return {
    title: store.projectName(),
    project: {
      id: projectId(store.root),
      name: store.projectName(),
      path: store.root,
      shortPath: shortenPath(store.root),
    },
    settings: store.config().notifications,
    keepSessions: store.config().keepSessions,
    chatReplies: store.config().chatReplies,
    chat: chat?.states() ?? [],
    boardChat: new BoardChat(store).read().messages,
    columns: COLUMNS.map((id) => ({ id, label: COLUMN_LABELS[id], hint: COLUMN_HINTS[id] })),
    folders: store.folders(),
    main: store.main(),
    tasks: store.list(),
    workers: presenceOf(store, runner),
  };
}

/** Worker heartbeats, plus the sessions the board runs itself. */
function presenceOf(store: Store, runner?: FolderRunner | null) {
  return { ...workerPresence(store), folderSessions: runner?.states() ?? [] };
}

/** How often the server re-reads worker heartbeats; expiry is time-based, so it has to poll. */
const PRESENCE_POLL_MS = 5_000;

/**
 * Compare against the Host the request actually used, rather than a port
 * guessed up front -- the server may have been asked to pick its own.
 * No Origin at all means a non-browser caller (curl, the CLI), which is fine.
 */
function sameOrigin(origin: string | undefined, host: string | undefined): boolean {
  if (!origin) return true;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/**
 * The folder dialog opens a window on the machine running the server, so it is
 * only ever meaningful to a browser on that same machine.
 */
function isLoopback(req: IncomingMessage): boolean {
  const address = req.socket.remoteAddress ?? '';
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

const ACTION_CLICK = '"message", "action" and "do" (confirm, keep or undo) are needed';
function isActionClick(body: any): body is { message: string; action: string; do: 'confirm' | 'keep' | 'undo' } {
  return typeof body.message === 'string' && typeof body.action === 'string' && ['confirm', 'keep', 'undo'].includes(body.do);
}

function refuseRemoteChat(res: ServerResponse): void {
  sendJson(res, 403, { error: 'Chat answers run Claude Code on the machine serving the board. Ask from a browser there.' });
}

/** A folder's memory holds whatever its session read, so it stays on this machine. */
function localOnly(req: IncomingMessage): void {
  if (!isLoopback(req)) throw refuse(403, "A folder's memory can only be opened in a browser on the machine serving the board.");
}

function refuseRemoteSession(res: ServerResponse): void {
  sendJson(res, 403, {
    error: 'This session runs Claude Code on the machine serving the board. Change it from a browser on that machine.',
  });
}

/**
 * Lasting permissions come from a click in a browser on this machine, never
 * from a script: a browser always sends Origin with a write (and it was checked
 * against the host), while a plain curl from Claude's own shell does not.
 */
function mayGrant(req: IncomingMessage): boolean {
  return isLoopback(req) && Boolean(req.headers.origin);
}

function refuseGrant(res: ServerResponse): void {
  sendJson(res, 403, {
    error: 'Lasting permissions can only be changed in a browser on the machine serving the board. Allowing once works from anywhere.',
  });
}

export async function startServer(
  store: Store,
  options: { port?: number; host?: string; folderRunner?: FolderRunnerOptions | false; chat?: ChatRunnerOptions; memory?: MemoryRunnerOptions } = {},
): Promise<ServerHandle> {
  const config = store.config();
  const port = options.port ?? config.port;
  const host = options.host ?? '127.0.0.1';
  const hub = new SseHub();
  const webRoot = resolveWebRoot();

  const defaultId = projectId(store.root);
  const stores = new Map<string, Store>([[defaultId, store]]);
  const watchers = new Map<string, BoardWatcher>();
  const presencePolls = new Map<string, NodeJS.Timeout>();
  /** One runner per board: it starts the main session and those of folders that have their own. */
  const runners = new Map<string, FolderRunner>();
  /** One chat runner per board, made when somebody first writes in a chat. */
  const chats = new Map<string, ChatRunner>();
  /** One per board, made when somebody first opens a folder's memory. */
  const memories = new Map<string, MemoryRunner>();
  const tickTimers = new Map<string, NodeJS.Timeout>();

  const runnerFor = (id: string, target: Store): FolderRunner | null => {
    if (options.folderRunner === false) return null;
    const existing = runners.get(id);
    if (existing) return existing;
    const runner = new FolderRunner(target, {
      ...options.folderRunner,
      onChange: () => hub.broadcastWorkers(id, presenceOf(target, runners.get(id))),
    });
    runners.set(id, runner);
    runner.start();
    // board changes are what bring a folder work, so the runner listens to them
    watch(id, target);
    return runner;
  };

  /** A session was switched on or off: the board says so at once, not with the next look at the heartbeats. */
  const tellSessions = (target: Store) => {
    const id = projectId(target.root);
    hub.broadcastWorkers(id, presenceOf(target, runners.get(id)));
  };

  const tellBoardChat = (target: Store) =>
    hub.broadcastBoardChat(projectId(target.root), new BoardChat(target).read().messages);

  const chatFor = ({ base: target }: Store): ChatRunner => {
    const id = projectId(target.root);
    let chat = chats.get(id);
    if (!chat) {
      chat = new ChatRunner(target, {
        ...options.chat,
        onChange: () => hub.broadcastChat(id, chats.get(id)?.states() ?? []),
        onBoardReply: () => tellBoardChat(target),
      });
      chats.set(id, chat);
    }
    return chat;
  };

  const memoryFor = ({ base: target }: Store): MemoryRunner => {
    const id = projectId(target.root);
    const runner = memories.get(id) ?? new MemoryRunner(target, options.memory);
    memories.set(id, runner);
    return runner;
  };

  /** `chatLocal`: whether a message from this browser gets a direct answer, which runs Claude on this machine. */
  const snap = (target: Store, req: IncomingMessage) => {
    const id = projectId(target.root);
    return { ...snapshot(target, runners.get(id), chats.get(id)), chatLocal: isLoopback(req) };
  };

  /** Every board has a main session, so every board gets a runner, and with it a watcher. */
  const ensureRunner = (id: string, target: Store): void => {
    try {
      runnerFor(id, target);
    } catch {
      /* a board that cannot be read: no runner until it is opened again */
    }
  };

  /** A burst of writes (a claim touches several files) is one look for work. */
  const nudge = (id: string): void => {
    const runner = runners.get(id);
    if (!runner || tickTimers.has(id)) return;
    const timer = setTimeout(() => {
      tickTimers.delete(id);
      runner.tick();
    }, 300);
    timer.unref?.();
    tickTimers.set(id, timer);
  };

  /** Resolve a project id to a board, or nothing if it is unknown or gone. */
  const storeFor = (id: string): Store | null => {
    const cached = stores.get(id);
    if (cached) return cached;
    const record = findProject(id);
    if (!record || !isBoard(record.path)) return null;
    const resolved = new Store(record.path);
    stores.set(id, resolved);
    ensureRunner(id, resolved);
    return resolved;
  };

  /** A watcher per project, started the first time somebody subscribes to it. */
  const watch = (id: string, target: Store): void => {
    if (watchers.has(id)) return;
    const watcher = new BoardWatcher(target).start();
    watcher.on('board', (event: BoardEvent) => {
      hub.broadcast(id, event);
      nudge(id);
    });
    watchers.set(id, watcher);

    // .runtime/ is a dot-dir the watcher skips, and a heartbeat expires without
    // any write at all, so presence is polled and pushed only when it changes.
    let last = JSON.stringify(presenceOf(target, runners.get(id)));
    const poll = setInterval(() => {
      if (!hub.watching(id)) return;
      const presence = presenceOf(target, runners.get(id));
      const next = JSON.stringify(presence);
      if (next === last) return;
      last = next;
      hub.broadcastWorkers(id, presence);
    }, PRESENCE_POLL_MS);
    poll.unref?.();
    presencePolls.set(id, poll);
  };

  const router = new Router();

  /** Wrap a handler so it always receives a real board, or answers 404. */
  const board = (handler: (store: Store, ctx: Ctx) => void | Promise<void>): Handler => {
    return (ctx) => {
      const resolved = storeFor(ctx.params.pid ?? defaultId);
      if (!resolved) {
        return sendJson(ctx.res, 404, {
          error: `Unknown project "${ctx.params.pid}". Register it with: ticketrail projects add <path>`,
        });
      }
      // what another device queues waits for a click on this machine; see Store.asRemote
      return handler(isLoopback(ctx.req) ? resolved : resolved.asRemote(), ctx);
    };
  };

  router.get('/api/projects', ({ res }) =>
    sendJson(res, 200, {
      defaultId,
      projects: describeProjects().map((p) => ({ ...p, isDefault: p.id === defaultId })),
    }),
  );

  // Registered before the :pid routes below: the router matches in insertion
  // order and "browse" would otherwise be read as a project id.
  router.post('/api/projects/browse', async ({ req, res }) => {
    if (!isLoopback(req)) {
      return sendJson(res, 403, {
        error: 'The folder picker opens on the machine running the board. Type the path instead.',
      });
    }
    const picked = await chooseFolder();
    sendJson(res, 200, picked ? { path: picked } : { cancelled: true });
  });

  /** Add a space: initialise the folder as a board if it is not one yet. */
  router.post('/api/projects', async ({ req, res }) => {
    const body = await readJsonBody(req);
    const raw = typeof body?.path === 'string' ? body.path.trim() : '';
    if (!raw) return sendJson(res, 400, { error: 'A folder path is required' });

    const root = path.resolve(raw.startsWith('~') ? raw.replace(/^~/, os.homedir()) : raw);
    if (!fs.existsSync(root)) return sendJson(res, 400, { error: `No such folder: ${root}` });
    if (!fs.statSync(root).isDirectory()) return sendJson(res, 400, { error: `Not a folder: ${root}` });

    const created = !isBoard(root);
    if (created) initBoard(root);
    const record = addProject(root);
    const id = projectId(root);
    stores.delete(id);
    // its main session is there from the first card on, without the board being opened first
    storeFor(id);

    sendJson(res, created ? 201 : 200, {
      created,
      project: { ...describeProject(record), isDefault: id === defaultId },
    });
  });

  /** Rename a space. The name lives in that board's own config.json. */
  router.patch('/api/projects/:pid', async ({ req, res, params }) => {
    const record = findProject(params.pid);
    if (!record) return sendJson(res, 404, { error: `Unknown project "${params.pid}"` });
    if (!isBoard(record.path)) {
      return sendJson(res, 404, { error: 'That folder no longer holds a board, so it cannot be renamed.' });
    }
    const body = await readJsonBody(req);
    const title = typeof body?.title === 'string' ? body.title.trim() : '';
    if (!title) return sendJson(res, 400, { error: 'A name is required' });

    new Store(record.path).updateSettings({ title });
    sendJson(res, 200, { ...describeProject(record), isDefault: record.id === defaultId });
  });

  /** Unregister a space. Nothing on disk is touched. */
  router.delete('/api/projects/:pid', async ({ res, params }) => {
    const record = findProject(params.pid);
    if (!record) return sendJson(res, 404, { error: `Unknown project "${params.pid}"` });
    if (record.id === defaultId) {
      return sendJson(res, 409, {
        error: 'This is the board the server was started in — it re-registers itself on every start.',
      });
    }
    removeProject(record.id);
    stores.delete(record.id);
    // nobody sees this board any more, so nothing keeps working on it; its cards go back to their lanes
    const runner = runners.get(record.id);
    runners.delete(record.id);
    await runner?.close();
    clearInterval(presencePolls.get(record.id));
    presencePolls.delete(record.id);
    const watcher = watchers.get(record.id);
    if (watcher) {
      await watcher.stop();
      watchers.delete(record.id);
    }
    sendJson(res, 200, { removed: { id: record.id, path: record.path } });
  });

  router.get('/api/projects/:pid/board', board((s, { req, res }) => sendJson(res, 200, snap(s, req))));

  router.get(
    '/api/projects/:pid/settings',
    board((s, { res }) => {
      const config = s.config();
      sendJson(res, 200, settingsOf(config));
    }),
  );

  router.patch(
    '/api/projects/:pid/settings',
    board(async (s, { req, res }) => {
      const body = await readJsonBody(req);
      const flags = ['sound', 'desktop', 'onStart'] as const;
      const notifications: Record<string, boolean> = {};
      for (const flag of flags) {
        if (typeof body?.notifications?.[flag] === 'boolean') notifications[flag] = body.notifications[flag];
      }
      const keepSessions = typeof body?.keepSessions === 'boolean' ? body.keepSessions : undefined;
      const chatReplies = typeof body?.chatReplies === 'boolean' ? body.chatReplies : undefined;
      const config = s.updateSettings({ title: body.title, notifications, keepSessions, chatReplies });
      sendJson(res, 200, settingsOf(config));
    }),
  );

  router.get(
    '/api/projects/:pid/events',
    board((s, { req, res, params }) => {
      const id = params.pid ?? defaultId;
      watch(id, s);
      hub.attach(id, res, snap(s, req));
    }),
  );

  router.post(
    '/api/projects/:pid/tasks',
    board(async (s, { req, res }) => {
      const body = await readJsonBody(req);
      if (typeof body.title !== 'string' || !body.title.trim()) {
        return sendJson(res, 400, { error: 'A title is required' });
      }
      sendJson(
        res,
        201,
        s.create({
          title: body.title,
          description: typeof body.description === 'string' ? body.description : '',
          column: isColumn(body.column) ? body.column : 'backlog',
          position: body.position === 'bottom' ? 'bottom' : 'top',
          type: isTaskType(body.type) ? body.type : null,
          labels: Array.isArray(body.labels) ? body.labels : [],
        }),
      );
    }),
  );

  router.patch(
    '/api/projects/:pid/tasks/:id',
    board(async (s, { req, res, params }) => {
      const body = await readJsonBody(req);
      if (body.column !== undefined && !isColumn(body.column)) {
        return sendJson(res, 400, { error: `Unknown column "${body.column}"` });
      }
      if (body.type !== undefined && body.type !== null && !isTaskType(body.type)) {
        return sendJson(res, 400, { error: `Unknown type "${body.type}". One of: ${TASK_TYPES.join(', ')}` });
      }
      if (body.related !== undefined && !Array.isArray(body.related)) {
        return sendJson(res, 400, { error: '"related" must be an array of card ids' });
      }
      if (body.folder !== undefined && body.folder !== null && typeof body.folder !== 'string') {
        return sendJson(res, 400, { error: '"folder" must be a folder id or null' });
      }
      if (body.agent !== undefined && body.agent !== null && typeof body.agent !== 'string') {
        return sendJson(res, 400, { error: '"agent" must be an agent name or null' });
      }
      if (body.worker !== undefined && body.worker !== null && typeof body.worker !== 'string') {
        return sendJson(res, 400, { error: '"worker" must be a worker name or null' });
      }
      sendJson(res, 200, s.patch(params.id, body));
    }),
  );

  // The worker's terminal for this card, read from its Claude Code transcript.
  router.get('/api/projects/:pid/tasks/:id/session', board((s, { res, params }) => sendSession(s, params.id, res)));
  router.get(
    '/api/projects/:pid/tasks/:id/session/events',
    board((s, { res, params }) => streamSession(s, params.id, res)),
  );
  router.delete(
    '/api/projects/:pid/tasks/:id/session',
    board((s, { res, params }) => sendJson(res, 200, s.clearSession(params.id))),
  );
  router.get(
    '/api/projects/:pid/tasks/:id/sessions/:run',
    board((s, { res, params }) => sendSavedSession(s, params.id, params.run, res)),
  );

  // Folders: optional groups that span every lane. The watcher broadcasts the
  // new list to every open tab once folders.json is written.
  router.get('/api/projects/:pid/folders', board((s, { res }) => sendJson(res, 200, s.folders())));

  router.post(
    '/api/projects/:pid/folders',
    board(async (s, { req, res }) => {
      const body = await readJsonBody(req);
      if (body.ownSession === true && !isLoopback(req)) return refuseRemoteSession(res);
      sendJson(res, 201, s.createFolder({ name: body.name, color: body.color, ownSession: body.ownSession }));
      nudge(projectId(s.root));
    }),
  );

  router.patch(
    '/api/projects/:pid/folders/:fid',
    board(async (s, { req, res, params }) => {
      const { sessionId: _ignored, ...body } = (await readJsonBody(req)) ?? {};
      // a folder session runs Claude on this machine: only a browser on this machine may turn one on
      const main = params.fid === MAIN_SESSION;
      if ((main || body.ownSession === true || body.permissionMode !== undefined) && !isLoopback(req)) {
        return refuseRemoteSession(res);
      }
      if (body.addRule !== undefined || body.removeRule !== undefined) {
        if (!mayGrant(req)) return refuseGrant(res);
        if (body.addRule) {
          const typed = body.addRule.rule;
          const rule = toRule(typed);
          if (!rule) {
            return sendJson(res, 400, {
              error: `"${typed}" is not a rule. Type one command such as "npm test", or a rule such as WebFetch(domain:example.com).`,
            });
          }
          const cli = (options.folderRunner || undefined)?.cli ?? cliCommand(s.root);
          if (body.addRule.list !== 'allow' && catchesCommand(rule, cli)) {
            return sendJson(res, 400, {
              error: `${rule} would also stop the board's own commands, and the session could not work any more. Name the commands you mean.`,
            });
          }
          body.addRule = { list: body.addRule.list, rule };
        }
      }
      sendJson(res, 200, s.updateFolder(params.fid, body));
      tellSessions(s);
      nudge(projectId(s.root));
    }),
  );

  router.post(
    '/api/projects/:pid/folders/:fid/session/stop',
    board((s, { res, params }) => {
      const runner = runners.get(projectId(s.root));
      sendJson(res, 200, { stopped: runner?.stop(params.fid) ?? false });
    }),
  );

  /** Let the main session take cards that are on hold: those named, or all. It starts Claude here, so only from here. */
  router.post(
    '/api/projects/:pid/main-session/start',
    board(async (s, { req, res }) => {
      if (!isLoopback(req)) return refuseRemoteSession(res);
      const { cards } = (await readJsonBody(req)) ?? {};
      if (cards !== undefined && !(Array.isArray(cards) && cards.every((c) => typeof c === 'string'))) {
        return sendJson(res, 400, { error: '"cards" must be an array of card ids' });
      }
      sendJson(res, 200, { released: s.release(cards) });
      nudge(projectId(s.root));
    }),
  );

  router.delete(
    '/api/projects/:pid/folders/:fid',
    board((s, { res, params }) => sendJson(res, 200, s.deleteFolder(params.fid))),
  );

  // What a folder's own session remembers. The browser names a folder and a run, never a file.
  router.get(
    '/api/projects/:pid/folders/:fid/memory',
    board(async (s, { req, res, params }) => {
      localOnly(req);
      // the job first: one that ends meanwhile has its summary in what is read next
      const job = memoryFor(s).job(params.fid);
      sendJson(res, 200, { ...(await readMemory(s, params.fid)), job });
    }),
  );
  router.get(
    '/api/projects/:pid/folders/:fid/memory/runs/:run',
    board(async (s, { req, res, url, params }) => {
      localOnly(req);
      const before = url.searchParams.get('before');
      if (before !== null && !/^\d{1,15}$/.test(before)) return sendJson(res, 400, { error: '"before" must be a number' });
      sendJson(res, 200, await readMemoryRun(s, params.fid, params.run, before === null ? null : Number(before)));
    }),
  );
  router.post(
    '/api/projects/:pid/folders/:fid/memory/summary',
    board(async (s, { req, res, params }) => {
      localOnly(req);
      await memoryFor(s).start(params.fid);
      sendJson(res, 202, memoryFor(s).job(params.fid));
    }),
  );
  router.delete(
    '/api/projects/:pid/folders/:fid/memory/summary',
    board((s, { req, res, params }) => {
      localOnly(req);
      sendJson(res, 200, { stopped: memoryFor(s).stop(params.fid) });
    }),
  );

  // Context files: the project's CLAUDE.md and .ticketrail/context/. `:scope` is
  // "project" or a folder id. Like skills, not watched.
  router.get('/api/projects/:pid/context', board((s, { res }) => sendJson(res, 200, listContext(s))));

  router.post(
    '/api/projects/:pid/context/:scope',
    board(async (s, { req, res, params }) => {
      const body = await readJsonBody(req);
      sendJson(res, 201, createContext(s, params.scope, { name: body.name, raw: body.raw }));
    }),
  );

  router.get(
    '/api/projects/:pid/context/:scope/:name',
    board((s, { res, params }) => sendJson(res, 200, readContext(s, params.scope, params.name))),
  );

  router.put(
    '/api/projects/:pid/context/:scope/:name',
    board(async (s, { req, res, params }) => {
      const body = await readJsonBody(req);
      sendJson(res, 200, writeContext(s, params.scope, params.name, body.raw, body.version, body.force === true));
    }),
  );

  router.post(
    '/api/projects/:pid/context/:scope/:name/append',
    board(async (s, { req, res, params }) => {
      const body = await readJsonBody(req);
      sendJson(res, 200, appendContext(s, params.scope, params.name, body.raw));
    }),
  );

  router.patch(
    '/api/projects/:pid/context/:scope/:name',
    board(async (s, { req, res, params }) => {
      const body = await readJsonBody(req);
      sendJson(res, 200, changeContext(s, params.scope, params.name, { name: body.name, mode: body.mode }));
    }),
  );

  router.delete(
    '/api/projects/:pid/context/:scope/:name',
    board((s, { res, params }) => sendJson(res, 200, deleteContext(s, params.scope, params.name))),
  );

  // Skills: the project's .claude/skills/<name>/SKILL.md. Not watched; the
  // skills view reloads on open, after each change and on focus.
  router.get('/api/projects/:pid/skills', board((s, { res }) => sendJson(res, 200, listSkills(s.root))));

  // Import from git: clone and list first, then copy the skills picked.
  router.post(
    '/api/projects/:pid/skills/import/scan',
    board(async (s, { req, res }) => {
      const body = await readJsonBody(req);
      sendJson(res, 200, await scanRepo(s.root, body.url));
    }),
  );

  router.post(
    '/api/projects/:pid/skills/import',
    board(async (s, { req, res }) => {
      const body = await readJsonBody(req);
      sendJson(res, 200, importSkills(s.root, body));
    }),
  );

  router.post(
    '/api/projects/:pid/skills/delete',
    board(async (s, { req, res }) => {
      const body = await readJsonBody(req);
      sendJson(res, 200, deleteSkills(s.root, body.names));
    }),
  );

  router.get(
    '/api/projects/:pid/skills/:name',
    board((s, { res, params }) => sendJson(res, 200, readSkill(s.root, params.name))),
  );

  router.post(
    '/api/projects/:pid/skills',
    board(async (s, { req, res }) => {
      const body = await readJsonBody(req);
      sendJson(res, 201, createSkill(s.root, body));
    }),
  );

  router.put(
    '/api/projects/:pid/skills/:name',
    board(async (s, { req, res, params }) => {
      const body = await readJsonBody(req);
      sendJson(res, 200, writeSkill(s.root, params.name, body.raw, body.version, body.force === true));
    }),
  );

  router.delete(
    '/api/projects/:pid/skills/:name',
    board((s, { res, params }) => sendJson(res, 200, deleteSkill(s.root, params.name))),
  );

  // Agents: the project's .claude/agents/<name>.md. Like skills, not watched;
  // the agents view reloads on open, after each change and on focus.
  router.get('/api/projects/:pid/agents', board((s, { res }) => sendJson(res, 200, listAgents(s.root))));

  router.get(
    '/api/projects/:pid/agents/:name',
    board((s, { res, params }) => sendJson(res, 200, readAgent(s.root, params.name))),
  );

  router.post(
    '/api/projects/:pid/agents',
    board(async (s, { req, res }) => {
      const body = await readJsonBody(req);
      sendJson(res, 201, createAgent(s.root, body));
    }),
  );

  router.put(
    '/api/projects/:pid/agents/:name',
    board(async (s, { req, res, params }) => {
      const body = await readJsonBody(req);
      sendJson(res, 200, writeAgent(s.root, params.name, body.raw, body.version, body.force === true));
    }),
  );

  router.delete(
    '/api/projects/:pid/agents/:name',
    board((s, { res, params }) => sendJson(res, 200, deleteAgent(s.root, params.name))),
  );

  router.delete(
    '/api/projects/:pid/tasks/:id',
    board((s, { res, params }) => sendJson(res, 200, s.deleteTask(params.id))),
  );

  /** Spawn a Feature card from a finished investigation. */
  router.post(
    '/api/projects/:pid/tasks/:id/derive',
    board((s, { res, params }) => sendJson(res, 201, s.deriveImplementation(params.id))),
  );

  router.post(
    '/api/projects/:pid/tasks/:id/messages',
    board(async (s, { req, res, params }) => {
      const body = await readJsonBody(req);
      if (typeof body.text !== 'string' || !body.text.trim()) {
        return sendJson(res, 400, { error: 'A message needs text' });
      }
      const role = body.role === 'claude' ? 'claude' : 'user';
      if (Array.isArray(body.choices) && !mayGrant(req)) {
        const open = s.get(params.id)?.messages.filter((m) => m.needsAnswer && !m.answeredBy && !m.withdrawn) ?? [];
        if (open.some((m) => m.options?.some((o) => o.grant && body.choices.includes(o.label)))) return refuseGrant(res);
      }
      const { task, message } = s.message(params.id, body.text.trim(), role, {
        // the question a click on one of its options answers, and which options were picked
        ...(role === 'user' && typeof body.answers === 'string' ? { answers: body.answers } : {}),
        ...(role === 'user' && Array.isArray(body.choices)
          ? { choices: body.choices.filter((c: unknown): c is string => typeof c === 'string') }
          : {}),
      });
      sendJson(res, 201, task);
      // An answer to a question goes to the Claude that asked it. Anything else gets a direct
      // reply, which runs Claude here, so only for a browser on this machine. A typed answer
      // may still ask to stop the work; the chat looks at it only then.
      const answered = task.messages.some((m) => m.answeredBy === message.id);
      if (role === 'user' && (!answered || stopMessage(task)) && isLoopback(req)) chatFor(s).ask(task.id);
    }),
  );

  /** The buttons under a chat offer: send the card to Plan or Implement. */
  router.post(
    '/api/projects/:pid/tasks/:id/chat/start',
    board(async (s, { req, res, params }) => {
      const { mode } = await readJsonBody(req);
      if (mode !== 'plan' && mode !== 'implement') return sendJson(res, 400, { error: '"mode" must be plan or implement' });
      sendJson(res, 200, s.startFromChat(params.id, mode));
    }),
  );
  router.post(
    '/api/projects/:pid/tasks/:id/chat/stop',
    board((s, { res, params }) => sendJson(res, 200, { stopped: chatFor(s).stop(params.id) })),
  );
  router.post(
    '/api/projects/:pid/tasks/:id/chat/retry',
    board((s, { req, res, params }) => {
      if (!isLoopback(req)) return refuseRemoteChat(res);
      sendJson(res, 200, { asked: chatFor(s).ask(params.id) });
    }),
  );

  /** The chat about the whole board. Every message in it runs Claude here, so it is for browsers on this machine. */
  router.post(
    '/api/projects/:pid/chat/messages',
    board(async (s, { req, res }) => {
      if (!isLoopback(req)) return refuseRemoteChat(res);
      const { text } = await readJsonBody(req);
      if (typeof text !== 'string' || !text.trim()) return sendJson(res, 400, { error: 'A message needs text' });
      if (!s.config().chatReplies) return sendJson(res, 409, { error: 'Claude\'s chat answers are turned off in the settings.' });
      const message = new BoardChat(s).say(text.trim());
      tellBoardChat(s);
      sendJson(res, 201, message);
      chatFor(s).ask(BOARD_CHAT);
    }),
  );
  router.post(
    '/api/projects/:pid/chat/stop',
    board((s, { res }) => sendJson(res, 200, { stopped: chatFor(s).stop(BOARD_CHAT) })),
  );
  router.post(
    '/api/projects/:pid/chat/retry',
    board((s, { req, res }) => {
      if (!isLoopback(req)) return refuseRemoteChat(res);
      sendJson(res, 200, { asked: chatFor(s).ask(BOARD_CHAT) });
    }),
  );
  /** Create one of the cards Claude suggested. */
  router.post(
    '/api/projects/:pid/chat/cards',
    board(async (s, { req, res }) => {
      const { message, index } = await readJsonBody(req);
      if (typeof message !== 'string' || !Number.isInteger(index)) return sendJson(res, 400, { error: '"message" and "index" are needed' });
      const task = new BoardChat(s).createCard(message, index);
      tellBoardChat(s);
      sendJson(res, 201, task);
    }),
  );
  /** The buttons under what an answer did or wants to do: undo it, or confirm or drop a delete. */
  router.post(
    '/api/projects/:pid/chat/actions',
    board(async (s, { req, res }) => {
      if (!isLoopback(req)) return refuseRemoteChat(res);
      const body = await readJsonBody(req);
      if (!isActionClick(body)) return sendJson(res, 400, { error: ACTION_CLICK });
      try {
        settleAction(s, null, body.message, body.action, body.do);
      } finally {
        tellBoardChat(s);
      }
      sendJson(res, 200, { ok: true });
    }),
  );
  router.post(
    '/api/projects/:pid/tasks/:id/chat/actions',
    board(async (s, { req, res, params }) => {
      const body = await readJsonBody(req);
      if (!isActionClick(body)) return sendJson(res, 400, { error: ACTION_CLICK });
      if (!s.get(params.id)) return sendJson(res, 404, { error: `No task with id "${params.id}"` });
      settleAction(s, params.id, body.message, body.action, body.do);
      sendJson(res, 200, { ok: true });
    }),
  );
  /** Start the conversation over. */
  router.delete(
    '/api/projects/:pid/chat',
    board((s, { req, res }) => {
      if (!isLoopback(req)) return refuseRemoteChat(res);
      chatFor(s).stop(BOARD_CHAT);
      new BoardChat(s).clear();
      tellBoardChat(s);
      sendJson(res, 200, { cleared: true });
    }),
  );

  router.post(
    '/api/projects/:pid/tasks/:id/attachments',
    board(async (s, { req, res, params }) => {
      if (!s.get(params.id)) return sendJson(res, 404, { error: `No task with id "${params.id}"` });

      const header = req.headers['x-filename'];
      const rawName = typeof header === 'string' ? decodeURIComponent(header) : '';
      const mime = (req.headers['content-type'] ?? 'application/octet-stream').split(';')[0].trim();
      const name = displayName(rawName, 'upload');

      const id = s.newAttachmentId(name, mime);
      const size = await streamToFile(req, s.filePath(id));
      const { attachment } = s.finishAttachment(params.id, {
        id,
        name,
        mime,
        size,
        addedAt: new Date().toISOString(),
        addedBy: 'user',
      });
      sendJson(res, 201, attachment);
    }),
  );

  router.delete(
    '/api/projects/:pid/tasks/:id/attachments/:fileId',
    board((s, { res, params }) => sendJson(res, 200, s.detach(params.id, params.fileId))),
  );

  router.get(
    '/api/projects/:pid/files/:fileId',
    board((s, { res, url, params }) => {
      // fileId is a single path segment so it cannot traverse, but resolve and
      // check against the project's own files directory before opening it.
      const dir = path.resolve(s.paths.files);
      const file = path.resolve(dir, params.fileId);
      if (!file.startsWith(dir) || !fs.existsSync(file)) {
        return sendJson(res, 404, { error: 'No such file' });
      }
      const known = s
        .list()
        .flatMap((t) => t.attachments)
        .find((a) => a.id === params.fileId);

      res.writeHead(200, {
        'content-type': known?.mime ?? mimeForExtension(path.extname(file)),
        'content-length': fs.statSync(file).size,
        'cache-control': 'private, max-age=31536000, immutable',
        ...(url.searchParams.has('download') && known
          ? { 'content-disposition': `attachment; filename="${known.name.replace(/"/g, '')}"` }
          : {}),
      });
      fs.createReadStream(file).pipe(res);
    }),
  );

  // Aliases for the project this server was started in, so a page left open
  // from before projects existed keeps working.
  router.get('/api/board', board((s, { req, res }) => sendJson(res, 200, snap(s, req))));
  router.get(
    '/api/events',
    board((s, { req, res }) => {
      watch(defaultId, s);
      hub.attach(defaultId, res, snap(s, req));
    }),
  );

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    const method = req.method ?? 'GET';

    // One server now reaches every board on the machine, so a page you happen
    // to be visiting must not be able to drive it. Same-origin only for writes;
    // a missing Origin (curl, the CLI) is fine.
    if (method !== 'GET' && method !== 'HEAD' && !sameOrigin(req.headers.origin, req.headers.host)) {
      return sendJson(res, 403, { error: 'Cross-origin requests are not allowed' });
    }

    const route = router.match(method, url.pathname);

    if (route) {
      const fail = (err: Error) => {
        if (res.headersSent) return res.end();
        // Stores tag a deliberate refusal with a status; anything else is a fault.
        const tagged = (err as Error & { status?: number }).status;
        const missing = /No task with id/.test(err.message);
        sendJson(res, tagged ?? (missing ? 404 : 500), { error: err.message });
      };
      // A synchronous handler that throws never reaches .catch, so without this
      // try the request hangs until the client gives up rather than answering.
      try {
        Promise.resolve(route.handler({ req, res, url, params: route.params })).catch(fail);
      } catch (err) {
        fail(err as Error);
      }
      return;
    }

    if (url.pathname.startsWith('/api/')) return sendJson(res, 404, { error: 'Not found' });

    if (webRoot && method === 'GET' && serveStatic(webRoot, url.pathname, res)) return;

    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(
      webRoot
        ? 'Not found'
        : 'The Ticketrail UI has not been built. Run "npm run build:web" in the ticketrail package.',
    );
  });

  addProject(store.root);
  ensureRunner(defaultId, store);
  // every board on the switcher gets its sessions, without being opened first
  for (const project of describeProjects()) {
    if (project.id !== defaultId && !project.missing) storeFor(project.id);
  }

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });

  const actualPort = (server.address() as { port: number }).port;
  const url = `http://localhost:${actualPort}`;

  fs.mkdirSync(store.paths.runtime, { recursive: true });
  fs.writeFileSync(store.paths.serverInfo, JSON.stringify({ pid: process.pid, port: actualPort, url }, null, 2));

  const close = async () => {
    for (const timer of tickTimers.values()) clearTimeout(timer);
    tickTimers.clear();
    // stop folder sessions first: their cards go back to their lanes while the board is still there
    await Promise.all([...runners.values(), ...chats.values(), ...memories.values()].map((r) => r.close()));
    runners.clear();
    chats.clear();
    memories.clear();
    for (const watcher of watchers.values()) await watcher.stop();
    watchers.clear();
    for (const poll of presencePolls.values()) clearInterval(poll);
    forgetScans();
    presencePolls.clear();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    try {
      // only clear the record if it is still ours: a newer server may own it
      const current = JSON.parse(fs.readFileSync(store.paths.serverInfo, 'utf8')) as { pid: number };
      if (current.pid === process.pid) fs.rmSync(store.paths.serverInfo, { force: true });
    } catch {
      /* nothing to clean up */
    }
  };

  return { port: actualPort, url, close };
}
