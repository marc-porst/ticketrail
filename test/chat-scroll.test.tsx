import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useChatScroll } from '../web/src/lib/useChatScroll.ts';

let content = 1000;
let view = 200;
let resized: () => void;
let scrollTo: ReturnType<typeof vi.fn>;
let clock = 0;
let observed: (string | null)[];

beforeEach(() => {
  content = 1000;
  view = 200;
  clock = 1000;
  observed = [];
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(() => content);
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(() => view);
  scrollTo = vi.fn();
  Element.prototype.scrollTo = scrollTo as any;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resized = callback;
      }
      observe(element: Element) {
        observed.push(element.getAttribute('data-testid'));
      }
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function Chat({ newest }: { newest: string }) {
  const end = useChatScroll(newest);
  return (
    <div className="overflow-y-auto" data-testid="page">
      <div className="overflow-y-auto" data-testid="chat">
        <div data-testid="messages">
          <div ref={end} />
        </div>
      </div>
    </div>
  );
}

const open = () => {
  const view = render(<Chat newest="a" />);
  return { ...view, box: view.getByTestId('chat'), page: view.getByTestId('page') };
};
const scroll = (box: HTMLElement, top: number) =>
  act(() => {
    box.scrollTop = top;
    box.dispatchEvent(new Event('scroll'));
  });

describe('chat scrolling', () => {
  it('opens at the end at once, and scrolls nothing around it', () => {
    const { box, page } = open();
    expect(box.scrollTop).toBe(1000);
    expect(page.scrollTop).toBe(0);
    expect(observed).toEqual(['chat', 'messages']);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('stays at the end without an animation while the chat is still settling', () => {
    const { box, rerender } = open();
    content = 1400;
    act(() => resized());
    expect(box.scrollTop).toBe(1400);
    clock += 100;
    content = 1500;
    rerender(<Chat newest="b" />);
    expect(box.scrollTop).toBe(1500);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('goes to the end again when the window takes its real size after the first jump', () => {
    const { box } = open();
    // the browser reports the jump only now, when narrower lines have already made the content longer
    content = 1700;
    act(() => {
      box.dispatchEvent(new Event('scroll'));
      box.dispatchEvent(new Event('scrollend'));
    });
    act(() => resized());
    expect(box.scrollTop).toBe(1700);
  });

  it('brings a later message into view with a smooth scroll', () => {
    const { box, rerender } = open();
    scroll(box, 800);
    clock += 5000;
    content = 1200;
    rerender(<Chat newest="b" />);
    expect(scrollTo).toHaveBeenCalledWith({ top: 1200, behavior: 'smooth' });
    // the message growing the content must not cut the movement short
    act(() => resized());
    expect(box.scrollTop).toBe(800);
  });

  it('does not animate for someone who prefers reduced motion', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    const { box, rerender } = open();
    scroll(box, 800);
    clock += 5000;
    content = 1200;
    rerender(<Chat newest="b" />);
    expect(box.scrollTop).toBe(1200);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('leaves the user alone who scrolled up, or unfolded something', () => {
    const { box } = open();
    scroll(box, 800);
    scroll(box, 300);
    content = 1300;
    act(() => resized());
    expect(box.scrollTop).toBe(300);

    scroll(box, 1100);
    act(() => void box.dispatchEvent(new Event('pointerdown')));
    content = 1600;
    act(() => resized());
    expect(box.scrollTop).toBe(1100);
  });

  it('follows the end when the window is resized', () => {
    const { box } = open();
    scroll(box, 800);
    act(() => void box.dispatchEvent(new Event('pointerdown')));
    view = 150;
    act(() => resized());
    expect(box.scrollTop).toBe(1000);
  });
});
