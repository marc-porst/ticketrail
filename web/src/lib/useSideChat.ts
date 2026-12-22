import { useCallback, useEffect, useState } from 'react';

const KEY = 'pk:side-chat';
/** From here on the chat window fits beside the drawer, which gives up some width for it if needed. */
const WIDE = '(min-width: 1024px)';

function load(): boolean | null {
  try {
    const stored = localStorage.getItem(KEY);
    return stored === 'open' ? true : stored === 'closed' ? false : null;
  } catch {
    return null;
  }
}

/**
 * The chat shown with a card's plan or result: a window beside the drawer when
 * the screen has room (`beside`), else a panel under the text. Open or closed
 * is remembered in this browser; until chosen, it is open only beside the
 * drawer, where it covers nothing.
 */
export function useSideChat(canSitBeside: boolean) {
  const [wide, setWide] = useState(() => window.matchMedia?.(WIDE).matches ?? false);
  const [chosen, setChosen] = useState(load);

  useEffect(() => {
    const query = window.matchMedia?.(WIDE);
    if (!query) return;
    const update = () => setWide(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);

  const setOpen = useCallback((open: boolean) => {
    setChosen(open);
    try {
      localStorage.setItem(KEY, open ? 'open' : 'closed');
    } catch {
      /* storage blocked: it still works for this visit */
    }
  }, []);

  const beside = canSitBeside && wide;
  return { beside, open: chosen ?? beside, setOpen };
}
