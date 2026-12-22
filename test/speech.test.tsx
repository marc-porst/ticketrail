import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatComposer } from '../web/src/components/ChatParts.tsx';
import { CardDetail } from '../web/src/components/CardDetail.tsx';
import { Settings } from '../web/src/components/Settings.tsx';
import { normalizeTask } from '../src/core/task.ts';
import { saveSpeechSettings, speechSettings, type Recognition } from '../web/src/lib/speech.ts';
import { HOLD_MS, SILENCE_MS, useHoldAnywhere } from '../web/src/lib/useSpeech.ts';

/** A microphone the test speaks into. Like the browser, it ends only after `stop` or by itself. */
class Fake implements Recognition {
  static all: Fake[] = [];
  static blocked = false;
  lang = '';
  continuous = false;
  interimResults = false;
  onstart: Recognition['onstart'] = null;
  onresult: Recognition['onresult'] = null;
  onerror: Recognition['onerror'] = null;
  onend: Recognition['onend'] = null;
  stop = vi.fn();
  abort = vi.fn();
  constructor() {
    Fake.all.push(this);
  }
  starts = 0;
  start() {
    this.starts++;
    if (!Fake.blocked) this.onstart?.();
  }
  hears(...phrases: string[]) {
    act(() => this.onresult?.({ results: phrases.map((transcript) => [{ transcript }]) }));
  }
  fails(error: string) {
    act(() => {
      this.onerror?.({ error });
      this.onend?.();
    });
  }
  ends() {
    act(() => this.onend?.());
  }
}
const mic = () => Fake.all.at(-1)!;

beforeEach(() => {
  Fake.all = [];
  Fake.blocked = false;
  localStorage.clear();
  saveSpeechSettings({ language: '', autoSend: false });
  vi.stubGlobal('webkitSpeechRecognition', Fake);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function Chat({ onSend, typed = '', chat = 'one' }: { onSend: (text: string) => void; typed?: string; chat?: string }) {
  const [draft, setDraft] = useState(typed);
  return <ChatComposer chat={chat} draft={draft} onDraft={setDraft} onSend={onSend} placeholder="Message" />;
}
function show(typed = '') {
  const onSend = vi.fn();
  return { onSend, ...render(<Chat onSend={onSend} typed={typed} />) };
}
const text = () => (screen.getByPlaceholderText(/^Message/) as HTMLTextAreaElement).value;
const speak = () => fireEvent.click(screen.getByRole('button', { name: 'Speak your message' }));
const box = () => screen.getByRole('checkbox', { name: 'Send when I stop speaking' }) as HTMLInputElement;
const isOff = () => screen.queryByRole('button', { name: 'Speak your message' }) !== null;

describe('speaking into a chat', () => {
  it('listens only after a click, shows the words live, and leaves sending to the user', () => {
    const { onSend } = show();
    expect(Fake.all).toHaveLength(0);
    speak();
    expect(screen.getByRole('status').textContent).toMatch(/Listening for English/);
    mic().hears('create a');
    expect(text()).toBe('create a');
    mic().hears('Create a card', ' and start it');
    expect(text()).toBe('Create a card and start it');
    fireEvent.click(screen.getByRole('button', { name: 'Stop listening' }));
    expect(mic().stop).toHaveBeenCalled();
    // the last words arrive after stopping
    mic().hears('Create a card', ' and start it now');
    mic().ends();
    expect(isOff()).toBe(true);
    expect(text()).toBe('Create a card and start it now');
    expect(document.activeElement).toBe(screen.getByPlaceholderText(/^Message/));
    expect(onSend).not.toHaveBeenCalled();
  });

  it('keeps what was typed, and lets typing take over', () => {
    show('Please');
    speak();
    mic().hears('move it');
    expect(text()).toBe('Please move it');
    const heard = mic();
    fireEvent.change(screen.getByPlaceholderText(/^Message/), { target: { value: 'Please move #4' } });
    expect(isOff()).toBe(true);
    heard.hears('move it to plan');
    expect(text()).toBe('Please move #4');
  });

  it('stops on Escape without closing anything around it, and never sends then', () => {
    saveSpeechSettings({ language: '', autoSend: true });
    const { onSend } = show();
    const outer = vi.fn();
    window.addEventListener('keydown', outer);
    speak();
    mic().hears('delete it');
    fireEvent.keyDown(screen.getByRole('button', { name: 'Stop listening' }), { key: 'Escape' });
    expect(isOff()).toBe(true);
    expect(outer).not.toHaveBeenCalled();
    expect(text()).toBe('delete it');
    fireEvent.keyDown(screen.getByPlaceholderText(/^Message/), { key: 'Escape' });
    expect(outer).toHaveBeenCalledOnce();
    window.removeEventListener('keydown', outer);
    expect(onSend).not.toHaveBeenCalled();
  });

  it('stops when the message is sent, and late words do not fill the box again', () => {
    const { onSend } = show();
    speak();
    mic().hears('hello');
    const heard = mic();
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(onSend).toHaveBeenCalledWith('hello');
    expect(heard.abort).toHaveBeenCalled();
    heard.hears('hello there');
    expect(text()).toBe('');
  });

  it('listens in one chat at a time, and stops when the chat closes', () => {
    const { unmount } = show();
    render(<Chat onSend={vi.fn()} />);
    const buttons = screen.getAllByRole('button', { name: 'Speak your message' });
    fireEvent.click(buttons[1]);
    const second = mic();
    fireEvent.click(buttons[0]);
    expect(second.abort).toHaveBeenCalled();
    expect(screen.getAllByRole('button', { name: 'Stop listening' })).toHaveLength(1);
    const first = mic();
    unmount();
    expect(first.abort).toHaveBeenCalled();
  });
});

describe('sending by itself', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    saveSpeechSettings({ language: '', autoSend: true });
  });

  it('sends once, after a silence, with everything in the box', () => {
    const { onSend } = show('Hi,');
    speak();
    act(() => void vi.advanceTimersByTime(SILENCE_MS * 3));
    expect(mic().stop).not.toHaveBeenCalled();
    mic().hears('what is');
    act(() => void vi.advanceTimersByTime(SILENCE_MS - 100));
    mic().hears('what is open');
    act(() => void vi.advanceTimersByTime(SILENCE_MS - 100));
    expect(mic().stop).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(200));
    expect(mic().stop).toHaveBeenCalledOnce();
    mic().ends();
    expect(onSend.mock.calls).toEqual([['Hi, what is open']]);
    expect(text()).toBe('');
  });

  it('does not send after an error, or when nothing was said', () => {
    const { onSend } = show('typed');
    speak();
    mic().ends();
    speak();
    mic().hears('half a sen');
    mic().fails('network');
    expect(onSend).not.toHaveBeenCalled();
    expect(text()).toBe('typed half a sen');
  });
});

describe('holding the space bar', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    saveSpeechSettings({ language: '', autoSend: true });
  });
  const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
  const area = () => screen.getByPlaceholderText(/^Message/) as HTMLTextAreaElement;
  /** Like a browser: the key types its space unless the page prevents it. */
  const press = (repeat = false) => {
    if (fireEvent.keyDown(area(), { key: ' ', repeat })) fireEvent.change(area(), { target: { value: `${text()} ` } });
  };
  const letGo = () => fireEvent.keyUp(area(), { key: ' ' });
  const hold = () => {
    press();
    wait(HOLD_MS);
    press(true);
    press(true);
  };

  it('types a space on a short press, also while other keys follow quickly', () => {
    show('a');
    press();
    wait(HOLD_MS - 50);
    letGo();
    press();
    fireEvent.keyDown(area(), { key: 'b' });
    wait(HOLD_MS * 2);
    expect(text()).toBe('a  ');
    expect(Fake.all).toHaveLength(0);
  });

  it('sends on letting go, after the last words', () => {
    const { onSend } = show('Please');
    hold();
    expect(text()).toBe('Please');
    expect(screen.getByRole('status').textContent).toMatch(/Let go to send/);
    mic().hears('move');
    wait(SILENCE_MS * 5);
    expect(mic().stop).not.toHaveBeenCalled();
    letGo();
    expect(mic().stop).toHaveBeenCalledOnce();
    expect(onSend).not.toHaveBeenCalled();
    mic().hears('move it');
    mic().ends();
    expect(onSend.mock.calls).toEqual([['Please move it']]);
    expect(text()).toBe('');
    expect(isOff()).toBe(true);
  });

  it('leaves the text in the box when this chat does not send by itself', () => {
    const { onSend } = show();
    fireEvent.click(box());
    act(() => area().focus());
    hold();
    expect(screen.getByRole('status').textContent).toMatch(/Let go to finish/);
    mic().hears('move');
    letGo();
    mic().hears('move it');
    mic().ends();
    expect(text()).toBe('move it');
    expect(document.activeElement).toBe(area());
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.keyDown(area(), { key: 'Enter' });
    expect(onSend.mock.calls).toEqual([['move it']]);
  });

  it('goes on listening when the browser stops at a pause', () => {
    const { onSend } = show();
    hold();
    mic().hears('create a card');
    wait(8000);
    mic().ends();
    wait(8000);
    mic().fails('no-speech');
    expect(mic().starts).toBe(3);
    mic().hears('for the login');
    expect(text()).toBe('create a card for the login');
    letGo();
    mic().ends();
    expect(onSend.mock.calls).toEqual([['create a card for the login']]);
  });

  it('gives up when the browser stops at once, instead of trying forever', () => {
    const { onSend } = show();
    hold();
    mic().ends();
    expect(mic().starts).toBe(1);
    expect(screen.getByRole('status').textContent).toMatch(/stopped/);
    letGo();
    expect(onSend).not.toHaveBeenCalled();
  });

  it('sends nothing when nothing was heard, or after an error', () => {
    const { onSend } = show('typed');
    hold();
    letGo();
    mic().ends();
    expect(screen.getByRole('status').textContent).toMatch(/Nothing was heard/);
    hold();
    mic().hears('half');
    mic().fails('network');
    letGo();
    expect(text()).toBe('typed half');
    expect(onSend).not.toHaveBeenCalled();
  });

  it('sends nothing after Escape, though the key is let go later', () => {
    const { onSend } = show();
    hold();
    mic().hears('delete it');
    fireEvent.keyDown(area(), { key: 'Escape' });
    press(true);
    letGo();
    expect(isOff()).toBe(true);
    expect(text()).toBe('delete it');
    expect(onSend).not.toHaveBeenCalled();
  });

  it('stops without sending when the window loses the focus', () => {
    const { onSend } = show();
    hold();
    mic().hears('hello');
    fireEvent.blur(window);
    expect(mic().abort).toHaveBeenCalled();
    expect(isOff()).toBe(true);
    expect(text()).toBe('hello');
    press();
    fireEvent.blur(window);
    wait(HOLD_MS * 2);
    expect(Fake.all).toHaveLength(1);
    expect(onSend).not.toHaveBeenCalled();
  });

  it('says so when the key is let go before the microphone is ready', () => {
    Fake.blocked = true;
    const { onSend } = show();
    hold();
    letGo();
    expect(mic().abort).toHaveBeenCalled();
    expect(isOff()).toBe(true);
    expect(screen.getByRole('status').textContent).toMatch(/not ready yet/);
    expect(onSend).not.toHaveBeenCalled();
  });
});

describe('holding the space bar outside the text box', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    saveSpeechSettings({ language: '', autoSend: true });
  });
  const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
  const down = (el: Element = document.body, repeat = false) => fireEvent.keyDown(el, { key: ' ', repeat });
  const up = (el: Element = document.activeElement ?? document.body) => fireEvent.keyUp(el, { key: ' ' });

  function Board({ onSend }: { onSend: (text: string) => void }) {
    const [open, setOpen] = useState(false);
    useHoldAnywhere('board', () => setOpen(true));
    return (
      <>
        <button>Other</button>
        <input aria-label="Search" />
        <div data-testid="lane" />
        {open && <Chat chat="board" onSend={onSend} />}
      </>
    );
  }
  function board() {
    const onSend = vi.fn();
    render(
      <StrictMode>
        <Board onSend={onSend} />
      </StrictMode>,
    );
    return onSend;
  }
  const closed = () => screen.queryByPlaceholderText(/^Message/) === null;

  it('opens the chat, listens until the key is let go, and sends', () => {
    const onSend = board();
    const button = screen.getByRole('button', { name: 'Other' });
    button.focus();
    expect(down(button)).toBe(true);
    expect(down(button, true)).toBe(false);
    wait(HOLD_MS);
    wait(1);
    expect(Fake.all.filter((m) => m.starts && !m.abort.mock.calls.length)).toHaveLength(1);
    expect(document.activeElement).toBe(screen.getByPlaceholderText(/^Message/));
    expect(down(document.activeElement!, true)).toBe(false);
    mic().hears('what is open');
    // so the focused button is not clicked
    expect(up()).toBe(false);
    mic().ends();
    expect(onSend.mock.calls).toEqual([['what is open']]);
    // open already: it listens again, wherever the focus is
    button.focus();
    down(button);
    wait(HOLD_MS + 1);
    mic().hears('and now');
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    up();
    expect(closed()).toBe(false);
    expect(text()).toBe('and now');
    expect(onSend).toHaveBeenCalledOnce();
  });

  it('leaves a short press alone', () => {
    board();
    const button = screen.getByRole('button', { name: 'Other' });
    expect(down(button)).toBe(true);
    wait(HOLD_MS - 50);
    expect(up(button)).toBe(true);
    down(button);
    fireEvent.keyDown(button, { key: 'a' });
    wait(HOLD_MS * 2);
    down(button);
    fireEvent.blur(window);
    wait(HOLD_MS * 2);
    expect(closed()).toBe(true);
  });

  it('does not listen when the key is let go just as the chat opens', () => {
    board();
    down();
    wait(HOLD_MS);
    up(document.body);
    wait(50);
    expect(closed()).toBe(false);
    expect(isOff()).toBe(true);
  });

  it('puts back what the first press scrolled', () => {
    board();
    const lane = screen.getByTestId('lane');
    Object.defineProperty(lane, 'scrollHeight', { value: 900 });
    lane.scrollTo = vi.fn();
    lane.scrollTop = 100;
    down();
    lane.scrollTop = 500;
    wait(HOLD_MS);
    expect(lane.scrollTo).toHaveBeenCalledWith({ top: 100, behavior: 'instant' });
  });

  it('does nothing in a text field, under another window or menu, or without speech recognition', () => {
    board();
    down(screen.getByRole('textbox', { name: 'Search' }));
    wait(HOLD_MS * 2);
    const dialog = render(<div role="dialog" aria-modal="true" />);
    down();
    wait(HOLD_MS * 2);
    dialog.unmount();
    const menu = render(<button aria-haspopup="dialog" aria-expanded="true" />);
    down();
    wait(HOLD_MS * 2);
    menu.unmount();
    const editor = render(<textarea data-unsaved />);
    down();
    wait(HOLD_MS * 2);
    editor.unmount();
    vi.stubGlobal('webkitSpeechRecognition', undefined);
    down();
    wait(HOLD_MS * 2);
    expect(closed()).toBe(true);
  });

  it.each([
    ['description', {}],
    ['plan', { plan: '# The plan', column: 'planned' }],
  ])('opens the chat of the open card, from its %s', (_tab, raw) => {
    localStorage.setItem('pk:side-chat', 'closed');
    const onReply = vi.fn();
    render(
      <CardDetail
        task={normalizeTask({ id: 't1', number: 1, title: 'Export', ...raw }, 't1')}
        projectId="p"
        onClose={vi.fn()}
        onPatch={vi.fn()}
        onReply={onReply}
        onDelete={vi.fn()}
        onUpload={vi.fn()}
        onRemoveAttachment={vi.fn()}
        onDerive={vi.fn()}
        labelSuggestions={[]}
        allTasks={[]}
        onOpenCard={vi.fn()}
      />,
    );
    down();
    wait(HOLD_MS);
    wait(1);
    mic().hears('build it');
    up();
    mic().ends();
    expect(onReply.mock.calls[0][0]).toBe('build it');
    expect(screen.queryByText('The plan') !== null).toBe('plan' in raw);
  });
});

describe('the checkbox of each chat', () => {
  it('starts from Settings, then keeps its own choice per chat', () => {
    localStorage.clear();
    const { rerender } = render(<Chat onSend={vi.fn()} chat="one" />);
    expect(box().checked).toBe(true);
    act(() => saveSpeechSettings({ language: '', autoSend: false }));
    expect(box().checked).toBe(false);
    fireEvent.click(box());
    rerender(<Chat onSend={vi.fn()} chat="two" />);
    expect(box().checked).toBe(false);
    rerender(<Chat onSend={vi.fn()} chat="one" />);
    expect(box().checked).toBe(true);
  });

  it('counts at the end, also when it was changed while speaking', () => {
    vi.useFakeTimers();
    const { onSend } = show();
    fireEvent.click(box());
    speak();
    expect(screen.getByRole('status').textContent).toMatch(/Sends when you stop/);
    mic().hears('wait');
    fireEvent.click(box());
    act(() => void vi.advanceTimersByTime(SILENCE_MS * 2));
    expect(mic().stop).not.toHaveBeenCalled();
    mic().ends();
    expect(text()).toBe('wait');
    expect(onSend).not.toHaveBeenCalled();
  });
});

describe('when it cannot listen', () => {
  it.each([
    ['not-allowed', /microphone is blocked/],
    ['no-speech', /Nothing was heard/],
    ['network', /could not be reached/],
    ['audio-capture', /No microphone/],
  ])('explains %s, and typing still works', (error, words) => {
    const { onSend } = show();
    speak();
    mic().fails(error);
    expect(screen.getByRole('status').textContent).toMatch(words);
    expect(isOff()).toBe(true);
    fireEvent.change(screen.getByPlaceholderText(/^Message/), { target: { value: 'typed' } });
    expect(screen.getByRole('status').textContent).toBe('');
    fireEvent.keyDown(screen.getByPlaceholderText(/^Message/), { key: 'Enter' });
    expect(onSend).toHaveBeenCalledWith('typed');
  });

  it('lets go at once while the browser is still asking for permission', () => {
    Fake.blocked = true;
    show();
    speak();
    expect(screen.getByRole('status').textContent).toMatch(/Allow it/);
    fireEvent.click(screen.getByRole('button', { name: 'Stop listening' }));
    expect(mic().abort).toHaveBeenCalled();
    expect(isOff()).toBe(true);
  });

  it('says why on a page that is not secure', () => {
    vi.stubGlobal('isSecureContext', false);
    show();
    speak();
    expect(Fake.all).toHaveLength(0);
    expect(screen.getByRole('status').textContent).toMatch(/localhost or over HTTPS/);
  });

  it('has no button without browser support, and Settings says so', () => {
    vi.stubGlobal('webkitSpeechRecognition', undefined);
    show('typed');
    expect(isOff()).toBe(false);
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(false);
    render(<Settings settings={{ sound: false, desktop: false, onStart: false }} onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(screen.getByText(/no speech recognition/)).toBeTruthy();
  });
});

it('keeps language and automatic sending in this browser, and uses them', () => {
  localStorage.clear();
  expect(speechSettings()).toEqual({ language: '', autoSend: true });
  render(<Settings settings={{ sound: false, desktop: false, onStart: false }} onChange={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
  expect(screen.getByText(/speech service/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Language'), { target: { value: 'de-DE' } });
  fireEvent.click(screen.getByRole('switch', { name: /Send when I stop speaking/ }));
  expect(speechSettings()).toEqual({ language: 'de-DE', autoSend: false });
  cleanup();
  show();
  speak();
  expect(mic().lang).toBe('de-DE');
  expect(screen.getByRole('status').textContent).toMatch(/German/);
});
