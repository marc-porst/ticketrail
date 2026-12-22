import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatComposer } from '../web/src/components/ChatParts.tsx';
import { Settings } from '../web/src/components/Settings.tsx';
import { saveSpeechSettings, speechSettings, type Recognition } from '../web/src/lib/speech.ts';
import { SILENCE_MS } from '../web/src/lib/useSpeech.ts';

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
  start() {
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
  vi.stubGlobal('webkitSpeechRecognition', Fake);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function Chat({ onSend, typed = '' }: { onSend: (text: string) => void; typed?: string }) {
  const [draft, setDraft] = useState(typed);
  return <ChatComposer draft={draft} onDraft={setDraft} onSend={onSend} placeholder="Message" />;
}
function show(typed = '') {
  const onSend = vi.fn();
  return { onSend, ...render(<Chat onSend={onSend} typed={typed} />) };
}
const text = () => (screen.getByPlaceholderText('Message') as HTMLTextAreaElement).value;
const speak = () => fireEvent.click(screen.getByRole('button', { name: 'Speak your message' }));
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
    expect(document.activeElement).toBe(screen.getByPlaceholderText('Message'));
    expect(onSend).not.toHaveBeenCalled();
  });

  it('keeps what was typed, and lets typing take over', () => {
    show('Please');
    speak();
    mic().hears('move it');
    expect(text()).toBe('Please move it');
    const heard = mic();
    fireEvent.change(screen.getByPlaceholderText('Message'), { target: { value: 'Please move #4' } });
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
    fireEvent.keyDown(screen.getByPlaceholderText('Message'), { key: 'Escape' });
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
    fireEvent.change(screen.getByPlaceholderText('Message'), { target: { value: 'typed' } });
    expect(screen.getByRole('status').textContent).toBe('');
    fireEvent.keyDown(screen.getByPlaceholderText('Message'), { key: 'Enter' });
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
    expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(false);
    render(<Settings settings={{ sound: false, desktop: false, onStart: false }} onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(screen.getByText(/no speech recognition/)).toBeTruthy();
  });
});

it('keeps language and automatic sending in this browser, and uses them', () => {
  expect(speechSettings()).toEqual({ language: '', autoSend: false });
  render(<Settings settings={{ sound: false, desktop: false, onStart: false }} onChange={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
  expect(screen.getByText(/speech service/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Language'), { target: { value: 'de-DE' } });
  fireEvent.click(screen.getByRole('switch', { name: /Send when I stop talking/ }));
  expect(speechSettings()).toEqual({ language: 'de-DE', autoSend: true });
  cleanup();
  show();
  speak();
  expect(mic().lang).toBe('de-DE');
  expect(screen.getByRole('status').textContent).toMatch(/German/);
});
