/** What the Markdown editor's buttons do to the text, apart from any DOM. */

export type MarkdownAction = 'heading' | 'bold' | 'list' | 'link' | 'code' | 'indent';

/** Replace `from`..`to` with `insert`, then select `start`..`end`. */
export interface MarkdownEdit {
  from: number;
  to: number;
  insert: string;
  start: number;
  end: number;
}

/** Put `mark` around the selection, or take it away when it is there already. */
function wrap(value: string, start: number, end: number, mark: string, placeholder: string): MarkdownEdit {
  const n = mark.length;
  const picked = value.slice(start, end);
  if (start >= n && value.slice(start - n, start) === mark && value.slice(end, end + n) === mark) {
    return { from: start - n, to: end + n, insert: picked, start: start - n, end: end - n };
  }
  if (picked.length > 2 * n && picked.startsWith(mark) && picked.endsWith(mark)) {
    return { from: start, to: end, insert: picked.slice(n, -n), start, end: end - 2 * n };
  }
  const text = picked || placeholder;
  return { from: start, to: end, insert: mark + text + mark, start: start + n, end: start + n + text.length };
}

/** Change every line the selection touches. */
function lines(value: string, start: number, end: number, change: (lines: string[]) => string[]): MarkdownEdit {
  const from = value.lastIndexOf('\n', start - 1) + 1;
  // a selection that ends at the start of a line does not mean that line
  const last = end > start && value[end - 1] === '\n' ? end - 1 : end;
  const next = value.indexOf('\n', last);
  const to = next === -1 ? value.length : next;
  const insert = change(value.slice(from, to).split('\n')).join('\n');
  const caret = from + insert.length;
  return { from, to, insert, start: start === end ? caret : from, end: caret };
}

export function editMarkdown(action: MarkdownAction, value: string, start: number, end: number): MarkdownEdit {
  const picked = value.slice(start, end);
  switch (action) {
    case 'bold':
      return wrap(value, start, end, '**', 'bold text');
    case 'code': {
      if (!picked.includes('\n')) return wrap(value, start, end, '`', 'code');
      const before = start > 0 && value[start - 1] !== '\n' ? '\n' : '';
      const after = end < value.length && value[end] !== '\n' ? '\n' : '';
      const body = picked.replace(/\n$/, '');
      const at = start + before.length + 4;
      return { from: start, to: end, insert: `${before}\`\`\`\n${body}\n\`\`\`${after}`, start: at, end: at + body.length };
    }
    case 'link': {
      const isUrl = /^https?:\/\/\S+$/.test(picked);
      const text = isUrl || !picked ? 'text' : picked;
      const url = isUrl ? picked : 'https://';
      // what is still missing ends up selected
      const at = isUrl || !picked ? start + 1 : start + text.length + 3;
      return { from: start, to: end, insert: `[${text}](${url})`, start: at, end: at + (isUrl || !picked ? text.length : url.length) };
    }
    case 'heading':
      // # -> ## -> ### -> none
      return lines(value, start, end, (all) =>
        all.map((line) => {
          const [, marks, rest] = /^(#{0,6})\s*(.*)$/.exec(line)!;
          return marks.length >= 3 ? rest : `${'#'.repeat(marks.length + 1)} ${rest}`;
        }),
      );
    case 'list':
      return lines(value, start, end, (all) => {
        const filled = all.filter((l) => l.trim());
        if (filled.length && filled.every((l) => /^\s*- /.test(l))) return all.map((l) => l.replace(/^(\s*)- /, '$1'));
        return all.map((l) => (l.trim() || all.length === 1 ? l.replace(/^(\s*)(?:- )?/, '$1- ') : l));
      });
    case 'indent':
      if (!picked.includes('\n')) return { from: start, to: end, insert: '  ', start: start + 2, end: start + 2 };
      return lines(value, start, end, (all) => all.map((l) => (l ? `  ${l}` : l)));
  }
}
