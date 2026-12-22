import { useCallback, useEffect, useRef, useState } from 'react';
import { INSECURE, recognitionClass, speechProblem, speechSettings, type Recognition } from './speech.ts';

/** With automatic sending: this long without a new word means the user is done. */
export const SILENCE_MS = 2000;

/** Ends whatever chat is listening in this window: there is one microphone. */
let endCurrent: (() => void) | null = null;

export interface Speech {
  /** False when this browser has no speech recognition. */
  supported: boolean;
  /** `starting` until the browser really listens: it may be asking for permission. */
  status: 'off' | 'starting' | 'listening';
  /** The language being listened for. */
  language: string;
  /** Why it did not work, in words for the user. */
  problem: string | null;
  start: () => void;
  /** The user is done: take in the last words, and send if that is set. */
  finish: () => void;
  /** Stop at once and never send. The text so far stays. */
  cancel: () => void;
}

/**
 * Speaking into a text box. The words are added to what is in it as they are
 * recognised. `onSend` is called with the whole text when automatic sending is on.
 */
export function useSpeech(draft: string, onDraft: (text: string) => void, onSend: (text: string) => void): Speech {
  const [status, setStatus] = useState<Speech['status']>('off');
  const [problem, setProblem] = useState<string | null>(null);
  const [language, setLanguage] = useState('');
  const latest = useRef({ draft, onDraft, onSend });
  latest.current = { draft, onDraft, onSend };
  const running = useRef<{ recognition: Recognition; end: () => void } | null>(null);

  const cancel = useCallback(() => {
    running.current?.end();
    setProblem(null);
  }, []);

  // still asking for permission: there are no last words to wait for
  const finish = useCallback(() => (status === 'listening' ? running.current?.recognition.stop() : cancel()), [status, cancel]);

  const start = useCallback(() => {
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

    const typed = latest.current.draft;
    let text = typed;
    let heard = false;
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

    recognition.onstart = () => setStatus('listening');
    recognition.onresult = ({ results }) => {
      const spoken = Array.from(results, (r) => r[0]?.transcript.trim() ?? '')
        .filter(Boolean)
        .join(' ');
      if (!spoken) return;
      heard = true;
      text = typed && !/\s$/.test(typed) ? `${typed} ${spoken}` : typed + spoken;
      latest.current.onDraft(text);
      if (!settings.autoSend) return;
      clearTimeout(silence);
      silence = setTimeout(() => recognition.stop(), SILENCE_MS);
    };
    recognition.onerror = ({ error }) => {
      // silence after some words is just the end of them
      if (error === 'no-speech' && heard) return;
      failed = true;
      setProblem(speechProblem(error));
    };
    recognition.onend = () => {
      end();
      if (settings.autoSend && heard && !failed) latest.current.onSend(text);
    };

    running.current = { recognition, end };
    endCurrent = end;
    setLanguage(recognition.lang);
    setStatus('starting');
    try {
      recognition.start();
    } catch (err) {
      end();
      setProblem(speechProblem((err as Error).name));
    }
  }, []);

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

  return { supported: recognitionClass() !== null, status, language, problem, start, finish, cancel };
}
