import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { cx } from '../lib/ui.ts';
import { defaultRect, drag, fit, parseRect, type Edges, type Rect, type Size } from '../lib/windowRect.ts';

/** Below this width there is no room to float: the window fills the area. */
const ROOM = 640;

const HANDLES: [Edges, string][] = [
  ['n', '-top-1 inset-x-3 h-2 cursor-ns-resize'],
  ['s', '-bottom-1 inset-x-3 h-2 cursor-ns-resize'],
  ['e', '-right-1 inset-y-3 w-2 cursor-ew-resize'],
  ['w', '-left-1 inset-y-3 w-2 cursor-ew-resize'],
  ['nw', '-top-1 -left-1 size-4 cursor-nwse-resize'],
  ['se', '-right-1 -bottom-1 size-4 cursor-nwse-resize'],
  ['ne', '-top-1 -right-1 size-4 cursor-nesw-resize'],
  ['sw', '-bottom-1 -left-1 size-4 cursor-nesw-resize'],
];

/**
 * A window over its positioned parent. Drag it by its title bar, resize it from
 * any edge or corner. Place and size are remembered in this browser under
 * `storageKey`; when the parent gets smaller the window is pulled into view,
 * and goes back to its place when there is room again.
 */
export function FloatingWindow({
  label,
  storageKey,
  title,
  children,
  onKeyDown,
}: {
  label: string;
  storageKey: string;
  /** What the title bar shows. Buttons in it still work as buttons. */
  title: ReactNode;
  children: ReactNode;
  onKeyDown?: (event: KeyboardEvent) => void;
}) {
  const frame = useRef<HTMLElement>(null);
  const [area, setArea] = useState<Size | null>(null);
  // where the user put it; null until then, which keeps it in the bottom right corner
  const [placed, setPlaced] = useState<Rect | null>(() => {
    try {
      return parseRect(localStorage.getItem(storageKey));
    } catch {
      return null;
    }
  });
  const grab = useRef<{ edges: Edges; x: number; y: number; start: Rect; last: Rect | null } | null>(null);

  useLayoutEffect(() => {
    const parent = frame.current?.offsetParent;
    if (!parent) return;
    const measure = () => setArea({ width: parent.clientWidth, height: parent.clientHeight });
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(parent);
    return () => observer.disconnect();
  }, []);

  const floats = area !== null && area.width >= ROOM;
  const rect = floats ? (placed ? fit(placed, area) : defaultRect(area)) : null;

  const pull = (edges: Edges) => ({
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      if (!rect || e.button !== 0 || (e.target as Element).closest('button')) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      grab.current = { edges, x: e.clientX, y: e.clientY, start: rect, last: null };
    },
    onPointerMove: (e: PointerEvent<HTMLElement>) => {
      const held = grab.current;
      if (!held || !area) return;
      held.last = drag(held.start, held.edges, e.clientX - held.x, e.clientY - held.y, area);
      setPlaced(held.last);
    },
    // also fires when the pointer is taken away, so a drag can never get stuck
    onLostPointerCapture: () => {
      const last = grab.current?.last;
      grab.current = null;
      if (!last) return;
      try {
        localStorage.setItem(storageKey, JSON.stringify(last));
      } catch {
        /* storage blocked: it still works for this visit */
      }
    },
  });

  return (
    <section
      ref={frame}
      aria-label={label}
      onKeyDown={onKeyDown}
      style={rect ? { left: rect.x, top: rect.y, width: rect.width, height: rect.height } : undefined}
      className={cx(
        'absolute z-20 flex flex-col bg-[var(--color-surface-1)]',
        rect ? 'rounded-2xl border border-white/10 shadow-[0_16px_48px_rgb(0_0_0/0.6)]' : 'inset-0',
      )}
    >
      <header
        {...pull('')}
        className={cx(
          'flex shrink-0 items-center gap-1 border-b border-[var(--color-line)] py-1.5 pr-2 pl-4 text-[12.5px] font-medium text-zinc-300 select-none',
          rect && 'cursor-move touch-none',
        )}
      >
        {title}
      </header>
      {children}
      {rect &&
        HANDLES.map(([edges, place]) => (
          <div key={edges} data-edges={edges} {...pull(edges)} className={cx('absolute touch-none', place)} aria-hidden="true" />
        ))}
    </section>
  );
}
