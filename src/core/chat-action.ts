import type { Folder } from './folder.ts';
import type { Column, Task } from './task.ts';

/**
 * What a chat answer did to the board, as it is stored with that answer and
 * shown under it. This file is free of Node imports: the browser uses it too.
 */

/** The parts of a card a chat can change. */
export interface CardChange {
  title?: string;
  description?: string;
  folder?: string | null;
  column?: Column;
}

export interface ChatAction {
  id: string;
  /** When it was started. */
  at: string;
  /**
   * Saved as `running` before it is carried out, so it can never run twice; one
   * that stays there was cut off by the server stopping. `confirm` is a delete
   * waiting for the user's click, `kept` one the user turned down.
   */
  state: 'running' | 'done' | 'failed' | 'confirm' | 'kept' | 'undone';
  /** What happened, or for one that did not: what was asked for. */
  text: string;
  /** Why it failed. */
  reason?: string;
  card?: string;
  /** The card was made by this action; undoing deletes it. */
  created?: true;
  /** For undo: how the changed parts were, and what they were changed to. */
  before?: CardChange & { order?: string; finishedAt?: string | null };
  after?: CardChange;
  /** A folder made by this action; undoing removes it again if it is empty. */
  newFolder?: string;
  /** An existing folder this is about: to be deleted, or `renamed`. */
  folder?: string;
  /** For undo: what the folder was called, and what it was renamed to. */
  renamed?: { from: string; to: string };
}

/** Most actions one answer may carry out. */
export const MAX_ACTIONS = 10;

const STATES: ChatAction['state'][] = ['running', 'done', 'failed', 'confirm', 'kept', 'undone'];

export function normalizeActions(raw: unknown): ChatAction[] {
  if (!Array.isArray(raw)) return [];
  const object = (v: unknown) => (v && typeof v === 'object' ? (v as any) : undefined);
  return raw
    .filter((a) => typeof a?.id === 'string' && STATES.includes(a.state))
    .map((a) => ({
      id: a.id,
      at: typeof a.at === 'string' ? a.at : '',
      state: a.state,
      text: typeof a.text === 'string' ? a.text : '',
      ...(typeof a.reason === 'string' ? { reason: a.reason } : {}),
      ...(typeof a.card === 'string' ? { card: a.card } : {}),
      ...(a.created === true ? { created: true as const } : {}),
      ...(object(a.before) ? { before: a.before } : {}),
      ...(object(a.after) ? { after: a.after } : {}),
      ...(typeof a.newFolder === 'string' ? { newFolder: a.newFolder } : {}),
      ...(typeof a.folder === 'string' ? { folder: a.folder } : {}),
      ...(typeof a.renamed?.from === 'string' && typeof a.renamed.to === 'string'
        ? { renamed: { from: a.renamed.from, to: a.renamed.to } }
        : {}),
    }));
}

/** Whether this is the kind of action that has an undo at all. */
export function canUndo(action: ChatAction): boolean {
  return action.state === 'done' && Boolean(action.created || action.after || action.newFolder || action.renamed);
}

/** Why an action can no longer be undone, or null when it can. */
export function undoProblem(action: ChatAction, tasks: readonly Task[], folders: readonly Folder[]): string | null {
  if (action.renamed) {
    const { from, to } = action.renamed;
    const folder = folders.find((f) => f.id === action.folder);
    if (!folder) return 'the folder is gone';
    if (folder.name !== to) return 'the folder has been renamed since';
    const taken = folders.some((f) => f !== folder && f.name.toLowerCase() === from.toLowerCase());
    return taken ? `another folder is called ${from} now` : null;
  }
  if (!action.card) {
    if (!folders.some((f) => f.id === action.newFolder)) return 'the folder is gone';
    return tasks.some((t) => t.folder === action.newFolder) ? 'the folder has cards in it' : null;
  }
  const card = tasks.find((t) => t.id === action.card);
  if (!card) return 'the card is gone';
  const held = card.column === 'in-progress' || (card.column === 'user-input' && card.returnColumn === 'in-progress');
  if (held || (card.startedAt && card.startedAt >= action.at)) return 'a worker has picked up the card';
  const changed = (Object.keys(action.after ?? {}) as (keyof CardChange)[]).some((key) => card[key] !== action.after![key]);
  // a new card goes away with everything on it, so there must be nothing on it yet
  const grown = action.created && Boolean(card.messages.length || card.attachments.length || card.plan || card.result);
  return changed || grown ? 'the card has changed since' : null;
}

/** One line about an action, for Claude and for plain text. */
export function actionLine(action: ChatAction): string {
  switch (action.state) {
    case 'done':
      return action.text;
    case 'undone':
      return `${action.text} (undone by the user)`;
    case 'failed':
      return `Not done: ${action.text}. ${action.reason ?? ''}`.trim();
    case 'confirm':
      return `${action.text}: waiting for the user to confirm with a click`;
    case 'kept':
      return `${action.text}: the user decided against it`;
    case 'running':
      return `${action.text}: interrupted, may or may not have happened`;
  }
}
