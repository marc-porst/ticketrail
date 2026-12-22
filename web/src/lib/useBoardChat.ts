import { useCallback, useEffect, useState } from 'react';
import type { BoardMessage } from './types.ts';

const OPEN = 'pk:board-chat';
const seenKey = (projectId: string) => `pk:board-chat-seen:${projectId}`;

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage blocked: it still works for this visit */
  }
}

/**
 * The board chat's window in this browser: open or closed, the text being
 * written, whether the user opened it on this visit (`opened`), and whether Claude answered while it was closed.
 */
export function useBoardChat(projectId: string | null, messages: BoardMessage[]) {
  const [open, setOpenState] = useState(() => read(OPEN) === 'open');
  const [opened, setOpened] = useState(false);
  const [draft, setDraft] = useState('');
  const [seen, setSeen] = useState<string | null>(null);
  const last = messages.at(-1);

  useEffect(() => {
    setDraft('');
    setSeen(projectId ? read(seenKey(projectId)) : null);
  }, [projectId]);

  useEffect(() => {
    if (!open || !projectId || !last) return;
    setSeen(last.id);
    write(seenKey(projectId), last.id);
  }, [open, projectId, last?.id]);

  const setOpen = useCallback((value: boolean) => {
    setOpenState(value);
    setOpened(value);
    write(OPEN, value ? 'open' : 'closed');
  }, []);

  return { open, setOpen, opened, draft, setDraft, unread: !open && last?.role === 'claude' && last.id !== seen };
}
