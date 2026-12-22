/** The arithmetic of a window that floats over an area: where it may be, and what a drag does to it. */

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Size {
  width: number;
  height: number;
}

/** Which edges a drag pulls: any of n, s, e, w; none moves the whole window. */
export type Edges = '' | 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

export const MIN_SIZE: Size = { width: 300, height: 280 };
export const DEFAULT_SIZE: Size = { width: 400, height: 560 };
/** Kept free between the window and the area's edges. */
export const MARGIN = 12;

const between = (value: number, low: number, high: number) => Math.max(low, Math.min(value, high));

/** The bottom right corner, where the button that opens it is. */
export function defaultRect(area: Size): Rect {
  return fit({ x: area.width, y: area.height, ...DEFAULT_SIZE }, area);
}

/** The same window, moved and if need be shrunk so all of it is inside the area. */
export function fit(rect: Rect, area: Size): Rect {
  const width = Math.min(Math.max(rect.width, MIN_SIZE.width), Math.max(0, area.width - 2 * MARGIN));
  const height = Math.min(Math.max(rect.height, MIN_SIZE.height), Math.max(0, area.height - 2 * MARGIN));
  return {
    width,
    height,
    x: between(rect.x, MARGIN, Math.max(MARGIN, area.width - MARGIN - width)),
    y: between(rect.y, MARGIN, Math.max(MARGIN, area.height - MARGIN - height)),
  };
}

/** The window after the pointer moved by dx, dy. The edges not pulled stay where they are. */
export function drag(start: Rect, edges: Edges, dx: number, dy: number, area: Size): Rect {
  if (!edges) return fit({ ...start, x: start.x + dx, y: start.y + dy }, area);
  let { x, y, width, height } = start;
  const right = x + width;
  const bottom = y + height;
  if (edges.includes('e')) width = between(width + dx, MIN_SIZE.width, area.width - MARGIN - x);
  if (edges.includes('s')) height = between(height + dy, MIN_SIZE.height, area.height - MARGIN - y);
  if (edges.includes('w')) {
    x = between(x + dx, MARGIN, right - MIN_SIZE.width);
    width = right - x;
  }
  if (edges.includes('n')) {
    y = between(y + dy, MARGIN, bottom - MIN_SIZE.height);
    height = bottom - y;
  }
  return fit({ x, y, width, height }, area);
}

/** A remembered window, or null when there is none worth using. */
export function parseRect(text: string | null): Rect | null {
  try {
    const raw = JSON.parse(text ?? 'null');
    const { x, y, width, height } = raw ?? {};
    return [x, y, width, height].every(Number.isFinite) ? { x, y, width, height } : null;
  } catch {
    return null;
  }
}
