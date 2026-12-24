import { cleanRules, normalizeRules, type FolderRules } from './permissions.ts';
import type { Task } from './task.ts';

/**
 * The board's main session: the Claude that takes every card without a folder
 * and every card in a folder without its own session. It is stored and run
 * like a folder's own session, under this id, but it is not a folder: no card
 * is ever filed in it, and `folders()` does not list it. Also its worker name.
 */
export const MAIN_SESSION = 'main-session';

/**
 * Folders group cards across the whole board. A card keeps its folder as it
 * moves between lanes; each lane draws the folder as a group holding only its
 * own cards. Folders are optional -- a board without any looks exactly as it
 * did before they existed.
 */
export const FOLDER_COLORS = ['slate', 'rose', 'amber', 'lime', 'emerald', 'sky', 'violet', 'fuchsia'] as const;

export type FolderColor = (typeof FOLDER_COLORS)[number];

export const MAX_FOLDER_NAME = 48;

export interface Folder {
  id: string;
  name: string;
  color: FolderColor;
  /** Fractional key: the order groups appear in, in every lane. */
  order: string;
  createdAt: string;
  /**
   * Run this folder's cards in a Claude session of its own: only the folder's
   * session may claim them, and the board server starts that session itself.
   */
  ownSession: boolean;
  /** The folder session's Claude Code session id, set on its first run; null starts a fresh one. */
  sessionId: string | null;
  /** Reset the session after each card: every card runs in a new one and nothing is remembered. */
  freshSession: boolean;
  /** What its session runs on: an alias such as `sonnet` or a full model name. null: the model set in Claude Code. */
  model: string | null;
  /** How the folder session handles permission prompts: every one on the card, or file edits allowed. */
  permissionMode: FolderPermissionMode;
  /** What its session may do without asking, must ask for, and may never do. Claude Code's own rule syntax. */
  rules: FolderRules;
  /** Allowed "for this session" on a card. Kept here because `--resume` forgets it; gone when the session is reset. */
  sessionRules: string[];
}

export const FOLDER_PERMISSION_MODES = ['default', 'acceptEdits'] as const;
export type FolderPermissionMode = (typeof FOLDER_PERMISSION_MODES)[number];

export function isFolderPermissionMode(value: unknown): value is FolderPermissionMode {
  return typeof value === 'string' && (FOLDER_PERMISSION_MODES as readonly string[]).includes(value);
}

/** Offered in the folder menu. Claude Code itself resolves an alias to the current version. */
export const MODEL_ALIASES = ['opus', 'sonnet', 'haiku', 'fable'] as const;

/** An alias or a full name, also as Bedrock and Vertex write them. Never something that reads as a flag. */
const MODEL_NAME = /^[a-z0-9][a-z0-9._:/@[\]-]{0,199}$/i;

/** A model choice as stored: null for Claude Code's own setting, undefined for anything that is no model name. */
export function readFolderModel(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (typeof value !== 'string') return undefined;
  const name = value.trim();
  if (name === '' || name.toLowerCase() === 'default') return null;
  return MODEL_NAME.test(name) ? name : undefined;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isFolderColor(value: unknown): value is FolderColor {
  return typeof value === 'string' && (FOLDER_COLORS as readonly string[]).includes(value);
}

export function cleanFolderName(value: unknown): string {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').slice(0, MAX_FOLDER_NAME) : '';
}

/** Tolerant reader for folders.json: `{ folders: [...] }` or a bare array. */
export function normalizeFolders(raw: any): Folder[] {
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.folders) ? raw.folders : [];
  const out: Folder[] = [];
  for (const f of list) {
    const name = cleanFolderName(f?.name);
    if (typeof f?.id !== 'string' || !name || out.some((o) => o.id === f.id)) continue;
    out.push({
      id: f.id,
      name,
      color: isFolderColor(f?.color) ? f.color : 'slate',
      order: typeof f?.order === 'string' && f.order ? f.order : 'n',
      createdAt: typeof f?.createdAt === 'string' ? f.createdAt : new Date(0).toISOString(),
      ownSession: f?.ownSession === true,
      sessionId: typeof f?.sessionId === 'string' && UUID.test(f.sessionId) ? f.sessionId : null,
      freshSession: f?.freshSession === true,
      model: readFolderModel(f?.model) ?? null,
      permissionMode: isFolderPermissionMode(f?.permissionMode) ? f.permissionMode : 'default',
      rules: normalizeRules(f?.rules),
      sessionRules: cleanRules(f?.sessionRules),
    });
  }
  return out.sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : a.createdAt < b.createdAt ? -1 : 1));
}

/**
 * The main session's settings from folders.json. On unless switched off, so a
 * board written before it existed has it too, with a new folder's rights.
 */
export function normalizeMain(raw: any): Folder {
  const main = raw?.main && typeof raw.main === 'object' && !Array.isArray(raw.main) ? raw.main : {};
  const [read] = normalizeFolders([{ ...main, id: MAIN_SESSION, name: 'Main session' }]);
  return { ...read, ownSession: main.ownSession !== false };
}

/** How messages on a card name a session the board runs. */
export function sessionLabel(folder: Pick<Folder, 'id' | 'name'>): string {
  return folder.id === MAIN_SESSION ? 'The main session' : `Folder ${folder.name}'s session`;
}

/** The folder a card is shown in: its own, unless that folder no longer exists. */
export function effectiveFolder(task: Pick<Task, 'folder'>, folders: readonly Folder[]): string | null {
  return task.folder && folders.some((f) => f.id === task.folder) ? task.folder : null;
}

/**
 * The order a lane shows its cards in, and therefore the order Claude claims
 * them in: unfiled cards first, then each folder in folder order, each by its
 * fractional key. One function for both so "top card first" means the card at
 * the top of the screen.
 */
export function laneOrder<T extends Pick<Task, 'folder' | 'order' | 'number'>>(tasks: T[], folders: readonly Folder[]): T[] {
  const rank = new Map(folders.map((f, i) => [f.id, i]));
  const group = (t: T) => (t.folder && rank.has(t.folder) ? rank.get(t.folder)! : -1);
  return [...tasks].sort((a, b) => {
    const ga = group(a);
    const gb = group(b);
    if (ga !== gb) return ga - gb;
    if (a.order !== b.order) return a.order < b.order ? -1 : 1;
    return a.number - b.number;
  });
}

/** Queued cards in the order they are claimed: Implement before Plan, each from the top. */
export function claimOrder<T extends Pick<Task, 'folder' | 'order' | 'number' | 'column'>>(tasks: readonly T[], folders: readonly Folder[]): T[] {
  return (['implement', 'plan'] as const).flatMap((column) => laneOrder(tasks.filter((t) => t.column === column), folders));
}

/** Who is asking to claim: a named worker, a folder's session, and the worker's own filter. */
export interface Claimant {
  worker: string | null;
  /** The folder whose session this is (`--folder`), MAIN_SESSION for the board's main one, or null for an ordinary worker. */
  folder: string | null;
  match: (task: Task) => boolean;
}

/**
 * May this worker claim this card? A folder with its own session keeps its
 * cards for that session alone, whatever any filter or Worker box says, so
 * its context never mixes with another folder's. A folder session takes only
 * its folder's cards. The main session takes the rest, except cards sent to
 * another worker and cards on hold. Everything else follows the ordinary rule: a card sent
 * to a worker waits for that worker, otherwise the filter decides.
 */
export function mayClaim(task: Task, folders: readonly Folder[], who: Claimant): boolean {
  const folder = effectiveFolder(task, folders);
  if (folder && folders.some((f) => f.id === folder && f.ownSession)) return who.folder === folder && who.match(task);
  if (who.folder === MAIN_SESSION) return (!task.worker || task.worker === who.worker) && !task.hold && who.match(task);
  if (who.folder) return folder === who.folder && who.match(task);
  return task.worker ? task.worker === who.worker : who.match(task);
}

/** The worker name a folder session goes by: `folder-<name>`, made safe for `--worker`. */
export function folderWorkerName(folder: Pick<Folder, 'name' | 'id'>): string {
  if (folder.id === MAIN_SESSION) return MAIN_SESSION;
  const slug = folder.name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 33);
  return `folder-${slug || folder.id.slice(-6)}`;
}
