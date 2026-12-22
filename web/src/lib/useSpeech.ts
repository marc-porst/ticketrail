import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react';
import { INSECURE, NOT_READY, recognitionClass, speechProblem, speechSettings, type Recognition } from './speech.ts';

/** With automatic sending: this long without a new word means the user is done. */
export const SILENCE_MS = 2000;
/** The space bar held this long means speaking; anything shorter is a space. */
export const HOLD_MS = 400;
/** A browser that stops listening sooner than this would only do it again. */
const TOO_SOON_MS = 500;

/** Ends whatever chat is listening in this window: there is one microphone. */
let endCurrent: (() => void) | null = null;

export interface Speech {
  /** False when this browser has no speech recognition. */
  supported: boolean;
  /** `starting` until the browser really listens: it may be asking for permission. */
  status: 'off' | 'starting' | 'listening' | 'sending';
  /** Listening for as long as a key is held. */
  holding: boolean;
  /** The language being listened for. */
  language: string;
  /** Why it did not work, in words for the user. */
  problem: string | null;
  start: () => void;
  /** Listen until `release`, however long the pauses are. `typed` is what the box holds. */
  hold: (typed: string) => void;
  /** The key was let go: take in the last words, and send if that is set. With `lost`, stop and never send. */
  release: (lost?: boolean) => void;
  /** The user is done: take in the last words, and send if that is set. */
  finish: () => void;
  /** Stop at once and never send. The text so far stays. */
  cancel: () => void;
}

/**
 * Speaking into a text box. The words are added to what is in it as they are
 * recognised. With `autoSend`, `onSend` is called with the whole text at the end.
 */
export function useSpeech(draft: string, onDraft: (text: string) => void, onSend: (text: string) => void, autoSend: boolean): Speech {
  const [status, setStatus] = useState<Speech['status']>('off');
  const [holding, setHolding] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [language, setLanguage] = useState('');
  const latest = useRef({ draft, onDraft, onSend, autoSend });
  latest.current = { draft, onDraft, onSend, autoSend };
  const running = useRef<{ recognition: Recognition; end: () => void; release: (lost: boolean) => void } | null>(null);

  const cancel = useCallback(() => {
    running.current?.end();
    setProblem(null);
  }, []);

  // still asking for permission: there are no last words to wait for
  const finish = useCallback(() => (status === 'listening' ? running.current?.recognition.stop() : cancel()), [status, cancel]);

  const listen = useCallback((typed: string, hold: boolean) => {
    const Recognizer = recognitionClass();
    if (!Recognizer) return;
    endCurrent?.();
    setProblem(null);
    if (window.isSecureContext === false) return setProblem(INSECURE);

    const settings = speechSettings();
    const recognition = new Recognizer();
    recognition.lang = settings.language || navigator.language || 'en-US';
    recognition.continuous = true;
    recognition.interimResults = true;

    let before = typed;
    let text = typed;
    let heard = false;
    let held = hold;
    /** The browser has listened at least once, and is doing so now. */
    let ready = false;
    let live = false;
    let startedAt = Date.now();
    let failed = false;
    let silence: ReturnType<typeof setTimeout> | undefined;

    /** Let go of the microphone; nothing that still arrives counts. */
    const end = () => {
      clearTimeout(silence);
      recognition.onstart = recognition.onresult = recognition.onerror = recognition.onend = null;
      if (running.current?.recognition === recognition) running.current = null;
      if (endCurrent === end) endCurrent = null;
      setStatus('off');
      try {
        recognition.abort();
      } catch {
        /* it had not started */
      }
    };

    const done = () => {
      end();
      if (failed) return;
      if (heard && latest.current.autoSend) latest.current.onSend(text);
      else if (hold && !heard) setProblem(speechProblem('no-speech'));
    };

    const release = (lost: boolean) => {
      if (!held) return;
      held = false;
      if (lost || !ready) {
        end();
        if (!ready) setProblem(NOT_READY);
      } else if (live) {
        setStatus('sending');
        recognition.stop();
      } else done();
    };

    recognition.onstart = () => {
      ready = live = true;
      setStatus('listening');
    };
    recognition.onresult = ({ results }) => {
      const spoken = Array.from(results, (r) => r[0]?.transcript.trim() ?? '')
        .filter(Boolean)
        .join(' ');
      if (!spoken) return;
      heard = true;
      text = before && !/\s$/.test(before) ? `${before} ${spoken}` : before + spoken;
      latest.current.onDraft(text);
      if (hold) return;
      clearTimeout(silence);
      // asked at the end: the choice can change while listening
      silence = setTimeout(() => latest.current.autoSend && recognition.stop(), SILENCE_MS);
    };
    recognition.onerror = ({ error }) => {
      // silence after some words is just the end of them
      if (error === 'no-speech' && (heard || held)) return;
      failed = true;
      setProblem(speechProblem(error));
    };
    recognition.onend = () => {
      live = false;
      if (held && !failed) {
        // browsers stop by themselves after a pause; the key says there is more to come
        if (Date.now() - startedAt >= TOO_SOON_MS) {
          before = text;
          startedAt = Date.now();
          try {
            return recognition.start();
          } catch {
            /* it will not go on */
          }
        }
        failed = true;
        setProblem(speechProblem('ended early'));
      }
      done();
    };

    running.current = { recognition, end, release };
    endCurrent = end;
    setLanguage(recognition.lang);
    setHolding(hold);
    setStatus('starting');
    try {
      recognition.start();
    } catch (err) {
      end();
      setProblem(speechProblem((err as Error).name));
    }
  }, []);

  const start = useCallback(() => listen(latest.current.draft, false), [listen]);
  const hold = useCallback((typed: string) => listen(typed, true), [listen]);
  const release = useCallback((lost = false) => running.current?.release(lost), []);

  // the chat closes, or another card opens
  useEffect(() => cancel, [cancel]);

  // Escape is for the microphone first; the window or card around it stays open
  useEffect(() => {
    if (status === 'off') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      cancel();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [status, cancel]);

  return { supported: recognitionClass() !== null, status, holding, language, problem, start, hold, release, finish, cancel };
}

/** The space bar by itself, not as part of a shortcut or an input method. */
const isSpace = (e: KeyboardEvent) => e.key === ' ' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && !e.isComposing;

/** The text boxes on screen that can listen, by chat. */
const talkers = new Map<string, () => void>();
/** A chat that is being opened to speak into; its text box starts listening when it appears. */
let wanted: string | null = null;

/**
 * Hold the space bar in the text box to speak, let go to finish. The first space
 * is typed at once, so fast typing stays in order, and taken back when the key
 * turns out to be held. Returns the key handler for the box.
 */
export function useHoldToTalk(
  chat: string,
  box: RefObject<HTMLTextAreaElement | null>,
  { supported, hold, release }: Speech,
  draft: string,
  onDraft: (text: string) => void,
) {
  const waiting = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const latest = useRef(draft);
  latest.current = draft;

  // held outside the box, see useHoldAnywhere
  useEffect(() => {
    const begin = () => {
      wanted = null;
      box.current?.focus();
      hold(latest.current);
    };
    talkers.set(chat, begin);
    // a moment later: React may mount a new box twice, and the first one goes away again
    const first = setTimeout(() => wanted === chat && begin());
    return () => {
      clearTimeout(first);
      if (talkers.get(chat) === begin) talkers.delete(chat);
    };
  }, [chat, box, hold]);

  useEffect(() => {
    const up = (e: KeyboardEvent) => {
      if (e.key !== ' ') return;
      clearTimeout(waiting.current);
      release();
    };
    // letting go elsewhere is never reported here, so do not guess that it was meant to be sent
    const away = () => {
      clearTimeout(waiting.current);
      release(true);
    };
    window.addEventListener('keyup', up, true);
    window.addEventListener('blur', away);
    return () => {
      clearTimeout(waiting.current);
      window.removeEventListener('keyup', up, true);
      window.removeEventListener('blur', away);
    };
  }, [release]);

  return ({ nativeEvent: e }: ReactKeyboardEvent) => {
    if (!supported) return;
    if (isSpace(e) && e.repeat) return e.preventDefault();
    clearTimeout(waiting.current);
    if (!isSpace(e)) return;
    waiting.current = setTimeout(() => {
      onDraft(draft);
      hold(draft);
    }, HOLD_MS);
  };
}

/** Fields that need the space bar themselves; a chat's own box is handled by useHoldToTalk. */
const FIELDS = 'textarea, select, [contenteditable="true"], input:not([type="checkbox"], [type="radio"], [type="button"])';

/** Every place on the page that is scrolled or could be, with where it stands. */
const scrollPlaces = () =>
  Array.from(document.querySelectorAll('*'))
    .filter((el) => el.scrollHeight > el.clientHeight)
    .map((el) => [el, el.scrollTop] as const);

/**
 * Hold the space bar anywhere else to open a chat and speak into it. A short
 * press keeps doing what it always did. `chat` is null while there is none to
 * open. `inWindow`: the chat belongs to a window over the board; with any
 * other window or menu open, nothing happens.
 */
export function useHoldAnywhere(chat: string | null, openChat: () => void, inWindow = false) {
  const open = useRef(openChat);
  open.current = openChat;

  useEffect(() => {
    if (chat === null) return;
    let waiting: ReturnType<typeof setTimeout> | undefined;
    /** This press began here and may turn into speaking; `held` once it has. */
    let pressed = false;
    let held = false;

    const covered = () =>
      document.querySelectorAll('[aria-modal="true"]').length !== (inWindow ? 1 : 0) ||
      document.querySelector('[aria-haspopup][aria-expanded="true"], [data-unsaved]') !== null;

    const down = (e: KeyboardEvent) => {
      if (isSpace(e) && e.repeat) {
        // no more scrolling
        if (pressed) e.preventDefault();
        return;
      }
      clearTimeout(waiting);
      pressed = held = false;
      if (!isSpace(e) || !recognitionClass() || covered()) return;
      if (e.target instanceof Element && e.target.closest(FIELDS)) return;
      pressed = true;
      // the first press scrolls like any other; take that back if it turns out to be held
      const places = scrollPlaces();
      waiting = setTimeout(() => {
        held = true;
        for (const [el, top] of places) if (el.scrollTop !== top) el.scrollTo({ top, behavior: 'instant' });
        wanted = chat;
        open.current();
        talkers.get(chat)?.();
      }, HOLD_MS);
    };
    const drop = () => {
      clearTimeout(waiting);
      pressed = held = false;
      if (wanted === chat) wanted = null;
    };
    const up = (e: KeyboardEvent) => {
      if (e.key !== ' ') return;
      // or the button that has the focus would be clicked
      if (held) e.preventDefault();
      drop();
    };
    window.addEventListener('keydown', down, true);
    window.addEventListener('keyup', up, true);
    window.addEventListener('blur', drop);
    return () => {
      drop();
      window.removeEventListener('keydown', down, true);
      window.removeEventListener('keyup', up, true);
      window.removeEventListener('blur', drop);
    };
  }, [chat, inWindow]);
}
