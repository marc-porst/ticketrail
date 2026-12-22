/**
 * The browser's own speech recognition, and how this browser likes to use it.
 * Ticketrail never sees or stores audio. The browser may send it to its maker's
 * speech service; Chrome uses Google's.
 */

/** The part of the Web Speech API used here; TypeScript does not know it. */
export interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start(): void;
  /** Ends listening; what was heard still arrives, then `onend`. */
  stop(): void;
  /** Ends it at once, without another result. */
  abort(): void;
  onstart: (() => void) | null;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
}

export function recognitionClass(): (new () => Recognition) | null {
  const w = window as any;
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export const SPEECH_LANGUAGES = [
  { id: 'en-US', label: 'English (US)' },
  { id: 'en-GB', label: 'English (UK)' },
  { id: 'de-DE', label: 'German' },
  { id: 'fr-FR', label: 'French' },
  { id: 'es-ES', label: 'Spanish' },
  { id: 'it-IT', label: 'Italian' },
] as const;

export interface SpeechSettings {
  /** One of SPEECH_LANGUAGES; empty for the browser's language. */
  language: string;
  /** Send the message once the user stops talking. */
  autoSend: boolean;
}

const LANGUAGE = 'pk:speech-language';
const AUTO_SEND = 'pk:speech-auto-send';

export function speechSettings(): SpeechSettings {
  try {
    const stored = localStorage.getItem(LANGUAGE) ?? '';
    return {
      language: SPEECH_LANGUAGES.some((l) => l.id === stored) ? stored : '',
      autoSend: localStorage.getItem(AUTO_SEND) === 'on',
    };
  } catch {
    return { language: '', autoSend: false };
  }
}

export function saveSpeechSettings({ language, autoSend }: SpeechSettings): void {
  try {
    if (language) localStorage.setItem(LANGUAGE, language);
    else localStorage.removeItem(LANGUAGE);
    if (autoSend) localStorage.setItem(AUTO_SEND, 'on');
    else localStorage.removeItem(AUTO_SEND);
  } catch {
    /* storage blocked: the defaults apply */
  }
}

/** "German" for "de-DE". */
export function languageName(code: string): string {
  const known = SPEECH_LANGUAGES.find((l) => l.id === code);
  if (known) return known.label;
  try {
    return new Intl.DisplayNames(['en'], { type: 'language' }).of(code) ?? code;
  } catch {
    return code;
  }
}

export const INSECURE =
  'Browsers only allow the microphone on localhost or over HTTPS. Open the board at http://localhost on the machine that serves it.';

/** What to tell the user about an error; null for one that needs no words. */
export function speechProblem(error: string): string | null {
  switch (error) {
    case 'aborted':
      return null;
    case 'not-allowed':
      return "The microphone is blocked. Allow it for this page in the browser's site settings, and for the browser in the system's privacy settings.";
    case 'service-not-allowed':
      return 'This browser does not allow speech recognition here. In Safari, Dictation has to be on in the system settings.';
    case 'audio-capture':
      return 'No microphone was found.';
    case 'no-speech':
      return 'Nothing was heard. Click the microphone to try again.';
    case 'network':
      return "The browser's speech service could not be reached. Check the internet connection; some browsers have no such service.";
    case 'language-not-supported':
      return 'This browser cannot recognise the language chosen in Settings.';
    default:
      return `Speech recognition stopped (${error}).`;
  }
}
