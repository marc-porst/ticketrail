import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { envVar } from '../core/paths.ts';

/** What the folder sessions and the chat share: finding claude, and saying why it failed. */

export const NO_CLAUDE = 'Claude Code was not found. Install it, or set TICKETRAIL_CLAUDE_BIN to the claude binary.';

/** Where the claude binary is: an explicit setting, then PATH, then the installer's default. */
export function findClaude(explicit?: string): string | null {
  // a binary named on purpose is the answer, found or not: never fall back to another claude
  const named = explicit ?? envVar('CLAUDE_BIN');
  if (named) return fs.existsSync(named) ? named : null;
  const names = process.platform === 'win32' ? ['claude.exe', 'claude.cmd', 'claude'] : ['claude'];
  const dirs = [...(process.env.PATH ?? '').split(path.delimiter), path.join(os.homedir(), '.local', 'bin'), path.join(os.homedir(), '.claude', 'local')];
  for (const dir of dirs) {
    if (!dir) continue;
    for (const name of names) {
      const file = path.join(dir, name);
      try {
        if (fs.statSync(file).isFile()) return file;
      } catch {
        /* not here */
      }
    }
  }
  return null;
}

const TAIL_BYTES = 64 * 1024;

/**
 * Why a run failed, in Claude Code's own words. With `--output-format
 * stream-json` it says so in its output, while stderr holds at most a code.
 */
export function failureOf(log: { file: string; from: number } | null, model: string | null): string | null {
  if (!log) return null;
  let text: string;
  try {
    const fd = fs.openSync(log.file, 'r');
    try {
      const size = fs.fstatSync(fd).size;
      const start = Math.max(log.from, size - TAIL_BYTES);
      const buf = Buffer.alloc(Math.max(0, size - start));
      fs.readSync(fd, buf, 0, buf.length, start);
      text = buf.toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
  let reason: string | null = null;
  for (const line of text.split('\n')) {
    if (!line.startsWith('{')) continue;
    let record: any;
    try {
      record = JSON.parse(line);
    } catch {
      continue; // cut off, or not Claude's
    }
    if (record?.type === 'assistant' && record.error === 'model_not_found') {
      const which = model ? `the model "${model}"` : 'the model set in Claude Code';
      return `Claude Code cannot use ${which}. It may not exist, or your account has no access to it. Choose another model for this folder.`;
    }
    if (record?.type === 'result') reason = record.is_error === true && typeof record.result === 'string' ? lastLine(record.result) : null;
  }
  return reason;
}

/** The last non-empty line of some output, for an error message. */
export function lastLine(text: string): string | null {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  return lines.length ? lines[lines.length - 1].slice(0, 400) : null;
}
