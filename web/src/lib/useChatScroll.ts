import { useLayoutEffect, useRef, type RefObject } from 'react';

/** Changes this soon after opening still belong to opening: they get no animation. */
const OPENING_MS = 500;
/** A smooth scroll is over by then, also in browsers without `scrollend`. */
const GLIDE_MS = 1000;
/** This close to the end counts as being there. */
const NEAR = 40;

/**
 * Keeps a chat at its newest message. Put the returned ref on an empty element
 * after the last message; the nearest scrolling ancestor is what gets scrolled,
 * and nothing around it. The messages need an element of their own inside that
 * ancestor, or their growing goes unnoticed.
 *
 * It opens at the end, before the first paint, and stays there while the
 * content or the window still changes size. A change of `newest` later on
 * brings the end into view with a smooth scroll.
 */
export function useChatScroll(newest: string): RefObject<HTMLDivElement | null> {
  const end = useRef<HTMLDivElement>(null);
  const openedAt = useRef<number | null>(null);
  const gliding = useRef(false);
  const atEnd = useRef(true);

  useLayoutEffect(() => {
    const box = scroller(end.current);
    if (!box) return;
    openedAt.current = null;
    let top = 0;
    let height = box.clientHeight;
    // once the user does something in the chat, growing content (a section they unfold) must not move it
    let touched = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const settle = () => {
      // a jump ends with `scrollend` too, and by then the layout may have changed under it
      if (!gliding.current) return;
      clearTimeout(timer);
      gliding.current = false;
      atEnd.current = isNearEnd(box);
    };
    const onScroll = () => {
      if (gliding.current) {
        clearTimeout(timer);
        timer = setTimeout(settle, GLIDE_MS);
      } else if (isNearEnd(box)) atEnd.current = true;
      // moving up is the user reading; the end moving away because content grew is not
      else if (box.scrollTop < top) atEnd.current = false;
      top = box.scrollTop;
    };
    const onTouch = () => (touched = true);
    const inputs = ['pointerdown', 'wheel', 'touchstart', 'keydown'] as const;
    box.addEventListener('scroll', onScroll, { passive: true });
    box.addEventListener('scrollend', settle);
    for (const type of inputs) box.addEventListener(type, onTouch, { passive: true });

    // observers report after layout and before paint, so a correction here is never seen
    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(() => {
            const resized = box.clientHeight !== height;
            height = box.clientHeight;
            if (atEnd.current && !gliding.current && (resized || !touched)) jump(box);
          });
    observer?.observe(box);
    if (end.current?.parentElement) observer?.observe(end.current.parentElement);

    return () => {
      clearTimeout(timer);
      gliding.current = false;
      observer?.disconnect();
      box.removeEventListener('scroll', onScroll);
      box.removeEventListener('scrollend', settle);
      for (const type of inputs) box.removeEventListener(type, onTouch);
    };
  }, []);

  useLayoutEffect(() => {
    const box = scroller(end.current);
    if (!box) return;
    openedAt.current ??= performance.now();
    atEnd.current = true;
    const opening = performance.now() - openedAt.current < OPENING_MS;
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    if (opening || still || !box.scrollTo || isAtEnd(box)) return jump(box);
    gliding.current = true;
    box.scrollTo({ top: box.scrollHeight, behavior: 'smooth' });
  }, [newest]);

  return end;
}

const scroller = (from: Element | null) => from?.closest<HTMLElement>('.overflow-y-auto') ?? null;
const toEnd = (box: HTMLElement) => box.scrollHeight - box.clientHeight - box.scrollTop;
const isNearEnd = (box: HTMLElement) => toEnd(box) < NEAR;
const isAtEnd = (box: HTMLElement) => toEnd(box) < 1;

function jump(box: HTMLElement): void {
  box.scrollTop = box.scrollHeight;
}
