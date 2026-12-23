/**
 * The parts of the context files that need no filesystem, shared by the
 * server, the CLI and the board UI.
 */

/** The scope that is the whole project; every other scope is a folder's id. */
export const PROJECT_SCOPE = 'project';
export const CLAUDE_MD = 'CLAUDE.md';

/**
 * `always`: the text comes with every card. `on-demand`: Claude is told the
 * file exists and reads it when it helps. `off`: Claude is told nothing.
 */
export const CONTEXT_MODES = ['always', 'on-demand', 'off'] as const;
export type ContextMode = (typeof CONTEXT_MODES)[number];

export const MAX_CONTEXT_NAME = 80;
export const MAX_CONTEXT_BYTES = 256 * 1024;
/** Above this much text with every card, the board points out what it costs. */
export const CONTEXT_TOKENS_WARN = 5_000;
/** Anthropic's advice for a CLAUDE.md. */
export const CLAUDE_MD_LINES = 200;

export interface ContextSummary {
  /** `project`, or the id of the folder the file belongs to. */
  scope: string;
  name: string;
  /** Where it is, relative to the project. */
  path: string;
  mode: ContextMode;
  /** The project's CLAUDE.md: Claude Code loads it by itself, so it has no mode and no other name. */
  builtIn: boolean;
  /** Reached through a symlink: shown, never written, renamed or deleted from here. */
  readonly: boolean;
  /** The first heading, or the first line. */
  about: string;
  tokens: number;
  lines: number;
  updatedAt: string;
}

export interface ContextDoc extends ContextSummary {
  raw: string;
  /** Changes whenever the file does; a save must quote the one it read. */
  version: string;
}

/** Every context file on a board. */
export interface ContextListing {
  project: ContextSummary[];
  folders: Record<string, ContextSummary[]>;
}

const NAME = /^[\p{L}\p{N}][\p{L}\p{N} ._-]*\.md$/u;

/** One plain file name: no separators, no leading dot, nothing but `.md`. */
export function isContextName(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_CONTEXT_NAME && NAME.test(value);
}

/** What the user typed as a file name: `.md` is added when it is missing. */
export function contextNameFrom(typed: string): string {
  const name = typed.trim().normalize('NFC');
  return !name || /\.md$/i.test(name) ? name.replace(/\.md$/i, '.md') : `${name}.md`;
}

/** Names that differ only in case, or in how an umlaut is stored, are one file on many disks. */
export function sameName(a: string, b: string): boolean {
  return a.normalize('NFC').toLowerCase() === b.normalize('NFC').toLowerCase();
}

export function isContextMode(value: unknown): value is ContextMode {
  return typeof value === 'string' && (CONTEXT_MODES as readonly string[]).includes(value);
}

/** A rough count, good enough to see what a file costs. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

export function countLines(text: string): number {
  return text ? text.replace(/\n$/, '').split('\n').length : 0;
}

export function aboutText(text: string): string {
  const lines = text.split('\n').map((l) => l.trim());
  const line = lines.find((l) => /^#{1,6}\s+\S/.test(l)) ?? lines.find(Boolean) ?? '';
  return line.replace(/^#{1,6}\s+/, '').slice(0, 120);
}

const HINT = /^ {0,3}<!--\s*Hint:/i;

/** Does the text hold hints from a template (`<!-- Hint: ... -->` on lines of their own)? */
export function hasHints(text: string): boolean {
  return withoutHints(text) !== text;
}

/** The text without a template's hints. All else stays, other comments and code blocks included. */
export function withoutHints(text: string): string {
  return strip(text, false);
}

/**
 * What Claude gets of a file: no hints, and no headings that have a hint but
 * nothing written under them. A template nobody filled in is empty.
 * Claude Code loads the project's CLAUDE.md itself (`builtIn`): it leaves out
 * comments, but not headings.
 */
export function textForClaude(text: string, builtIn = false): string {
  return strip(text, !builtIn);
}

function strip(text: string, dropEmpty: boolean): string {
  if (!/<!--\s*Hint:/i.test(text)) return text;
  const source = text.split('\n');
  const lines: { text: string; level: number; hinted: boolean }[] = [];
  let heading: (typeof lines)[number] | undefined;
  let fence = '';
  let found = false;
  for (let i = 0; i < source.length; i++) {
    const line = source[i];
    const mark = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (mark && mark[1][0] === fence[0] && mark[1].length >= fence.length && !mark[2].trim()) fence = '';
    } else if (mark) {
      fence = mark[1];
    } else if (HINT.test(line)) {
      const end = source.findIndex((l, at) => at >= i && l.includes('-->'));
      if (end >= 0) {
        found = true;
        if (heading) heading.hinted = true;
        // text after the comment is the user's
        const rest = source[end].slice(source[end].indexOf('-->') + 3);
        if (rest.trim()) lines.push({ text: rest.trimStart(), level: 0, hinted: false });
        i = end;
        continue;
      }
    }
    const level = fence || mark ? 0 : (/^ {0,3}(#{1,6})(?:\s|$)/.exec(line)?.[1].length ?? 0);
    const entry = { text: line, level, hinted: false };
    if (level) heading = entry;
    lines.push(entry);
  }
  if (!found) return text;
  if (!dropEmpty) return lines.map((l) => l.text).join('\n');

  // from the end, so that a heading over nothing but empty sections goes too
  const kept: typeof lines = [];
  for (const line of lines.reverse()) {
    if (line.level && line.hinted) {
      const next = kept.findLast((l) => l.text.trim());
      if (!next || (next.level && next.level <= line.level)) {
        while (kept.length && !kept[kept.length - 1].text.trim()) kept.pop();
        continue;
      }
    }
    kept.push(line);
  }
  const result = kept.reverse().map((l) => l.text).join('\n');
  return result.trim() ? result : '';
}

/** What a set of files adds to every card. */
export function tokensPerCard(files: readonly Pick<ContextSummary, 'mode' | 'tokens'>[]): number {
  return files.reduce((sum, f) => sum + (f.mode === 'always' ? f.tokens : 0), 0);
}
