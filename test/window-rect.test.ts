import { describe, expect, it } from 'vitest';
import { defaultRect, drag, fit, MIN_SIZE, parseRect } from '../web/src/lib/windowRect.ts';

const area = { width: 1400, height: 800 };
const start = { x: 500, y: 100, width: 400, height: 400 };

describe('floating window', () => {
  it('starts in the bottom right corner', () => {
    expect(defaultRect(area)).toEqual({ x: 988, y: 228, width: 400, height: 560 });
  });

  it('moves, but never out of the area', () => {
    expect(drag(start, '', -50, 30, area)).toEqual({ ...start, x: 450, y: 130 });
    expect(drag(start, '', 5000, -5000, area)).toEqual({ ...start, x: 988, y: 12 });
  });

  it('resizes from any side and keeps the opposite one still', () => {
    expect(drag(start, 'se', 60, 40, area)).toEqual({ ...start, width: 460, height: 440 });
    expect(drag(start, 'nw', -60, -40, area)).toEqual({ x: 440, y: 60, width: 460, height: 440 });
    const small = drag(start, 'nw', 5000, 5000, area);
    expect(small).toMatchObject(MIN_SIZE);
    expect([small.x + small.width, small.y + small.height]).toEqual([900, 500]);
    expect(drag(start, 'e', 5000, 0, area)).toEqual({ ...start, width: 888 });
  });

  it('is pulled back into a smaller area', () => {
    const area = { width: 700, height: 300 };
    expect(fit({ x: 988, y: 228, width: 400, height: 560 }, area)).toEqual({ x: 288, y: 12, width: 400, height: 276 });
  });

  it('ignores a broken memory', () => {
    expect(parseRect(JSON.stringify(start))).toEqual(start);
    for (const bad of [null, '', '{', '{"x":1}', '[]', '{"x":"1","y":2,"width":3,"height":4}']) expect(parseRect(bad)).toBeNull();
  });
});
