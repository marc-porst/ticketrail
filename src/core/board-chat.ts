import fs from 'node:fs';
import path from 'node:path';
import { normalizeActions, type ChatAction } from './chat-action.ts';
import { withLock } from './lock.ts';
import { readJson, refuse, writeJsonAtomic, type Store } from './store.ts';
import { isTaskType, makeId, normalizeChatSession, now, type ChatSession, type Task, type TaskType } from './task.ts';

/**
 * The chat about the whole board: one ongoing conversation that belongs to no
 * card. It lives in `.ticketrail/.runtime/`, which is never committed, so it
 * stays on this machine. Suggested cards are made on a click; what the user
 * tells it to do is carried out by chat-actions.ts.
 */

/** A card Claude suggests in the board chat. */
export interface CardIdea {
  title: string;
  description: string;
  type: TaskType | null;
  /** The card made from it, once the user clicked. */
  created: string | null;
}

export interface BoardMessage {
  id: string;
  at: string;
  role: 'user' | 'claude';
  text: string;
  cards?: CardIdea[];
  /** What this answer did to the board, on the user's word. */
  actions?: ChatAction[];
}

interface BoardChatFile {
  messages: BoardMessage[];
  session: ChatSession | null;
}

/** Most cards one answer may suggest. */
export const MAX_CARD_IDEAS = 5;
/** Older messages drop off the end, so the file and every snapshot stay small. */
const MAX_MESSAGES = 200;

export class BoardChat {
  private readonly file: string;

  constructor(private readonly store: Store) {
    this.file = path.join(store.paths.runtime, 'board-chat.json');
  }

  read(): BoardChatFile {
    const raw = readJson<any>(this.file);
    const messages: BoardMessage[] = (Array.isArray(raw?.messages) ? raw.messages : [])
      .filter((m: any) => typeof m?.id === 'string' && typeof m.text === 'string')
      .map((m: any) => {
        const cards = cardIdeas(m.cards);
        const actions = normalizeActions(m.actions);
        return {
          id: m.id,
          at: typeof m.at === 'string' ? m.at : now(),
          role: m.role === 'claude' ? ('claude' as const) : ('user' as const),
          text: m.text,
          ...(cards.length ? { cards } : {}),
          ...(actions.length ? { actions } : {}),
        };
      });
    return { messages, session: normalizeChatSession(raw?.session) };
  }

  say(text: string): BoardMessage {
    return this.add({ role: 'user', text });
  }

  reply(text: string, cards: CardIdea[], session: ChatSession, actions: ChatAction[] = []): BoardMessage {
    return this.add({ role: 'claude', text, ...(cards.length ? { cards } : {}), ...(actions.length ? { actions } : {}) }, session);
  }

  /** Change stored messages in place. */
  edit(change: (messages: BoardMessage[]) => void): void {
    this.update((chat) => change(chat.messages));
  }

  /** Make the card the user clicked on. A second click gives back the same card. */
  createCard(messageId: string, index: number): Task {
    return this.update((chat) => {
      const idea = chat.messages.find((m) => m.id === messageId)?.cards?.[index];
      if (!idea) throw refuse(404, 'That suggestion is gone. The chat was started over.');
      const existing = idea.created ? this.store.get(idea.created) : null;
      if (existing && !existing.archived) return existing;
      const task = this.store.create({ title: idea.title, description: idea.description, type: idea.type, column: 'backlog' });
      idea.created = task.id;
      return task;
    });
  }

  /** Forget the Claude session, so its next answer starts from the board and the thread. */
  resetSession(): void {
    this.update((chat) => void (chat.session = null));
  }

  /** Start over with an empty conversation. */
  clear(): void {
    this.update((chat) => {
      chat.messages = [];
      chat.session = null;
    });
  }

  private add(message: Omit<BoardMessage, 'id' | 'at'>, session?: ChatSession): BoardMessage {
    return this.update((chat) => {
      const added: BoardMessage = { id: makeId('m'), at: now(), ...message };
      chat.messages = [...chat.messages, added].slice(-MAX_MESSAGES);
      if (session) chat.session = session;
      return added;
    });
  }

  private update<T>(change: (chat: BoardChatFile) => T): T {
    // a lock of its own: making a card takes the board's lock inside it
    return withLock(path.join(this.store.paths.locks, 'board-chat.lock'), () => {
      const chat = this.read();
      const result = change(chat);
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      writeJsonAtomic(this.file, chat);
      return result;
    });
  }
}

/** Card suggestions as Claude or the file has them, with anything unusable left out. */
export function cardIdeas(raw: unknown): CardIdea[] {
  return (Array.isArray(raw) ? raw : [])
    .filter((c) => typeof c?.title === 'string' && c.title.trim())
    .slice(0, MAX_CARD_IDEAS)
    .map((c) => ({
      title: c.title.trim(),
      description: typeof c.description === 'string' ? c.description.trim() : '',
      type: isTaskType(c.type) ? c.type : null,
      created: typeof c.created === 'string' ? c.created : null,
    }));
}
