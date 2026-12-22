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

/** The last non-empty line of some output, for an error message. */
export function lastLine(text: string): string | null {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  return lines.length ? lines[lines.length - 1].slice(0, 400) : null;
}
