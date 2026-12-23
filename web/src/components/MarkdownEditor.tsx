import { useEffect, useRef, useState } from 'react';
import { editMarkdown, type MarkdownAction } from '../lib/markdownEdit.ts';
import { withoutHints } from '../lib/types.ts';
import { cx } from '../lib/ui.ts';
import { DocMarkdown } from './DocMarkdown.tsx';

const BUTTONS: { action: MarkdownAction; label: string; hint: string; face: string; style?: string }[] = [
  { action: 'heading', label: 'Heading', hint: 'Heading; press again for a smaller one', face: 'H', style: 'font-semibold' },
  { action: 'bold', label: 'Bold', hint: 'Bold (⌘B)', face: 'B', style: 'font-bold' },
  { action: 'list', label: 'List', hint: 'List', face: '• List' },
  { action: 'link', label: 'Link', hint: 'Link (⌘K)', face: 'Link' },
  { action: 'code', label: 'Code', hint: 'Code; several lines become a block', face: '</>', style: 'font-mono' },
];

/** Markdown on the left with buttons for the common marks, how it reads on the right. */
export function MarkdownEditor({
  value,
  onChange,
  label,
  readOnly = false,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  readOnly?: boolean;
}) {
  const [tab, setTab] = useState<'write' | 'preview'>('write');
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => area.current?.focus(), []);

  const apply = (action: MarkdownAction) => {
    const el = area.current;
    if (!el || readOnly) return;
    const edit = editMarkdown(action, el.value, el.selectionStart, el.selectionEnd);
    el.focus();
    el.setSelectionRange(edit.from, edit.to);
    // the browser's own insert keeps ⌘Z working; setting the value would empty its history
    const typed =
      typeof document.execCommand === 'function' &&
      (edit.insert ? document.execCommand('insertText', false, edit.insert) : document.execCommand('delete'));
    if (typed) return el.setSelectionRange(edit.start, edit.end);
    onChange(el.value.slice(0, edit.from) + edit.insert + el.value.slice(edit.to));
    requestAnimationFrame(() => el.setSelectionRange(edit.start, edit.end));
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-1 border-b border-[var(--color-line)] px-4 py-1.5" role="toolbar" aria-label="Formatting">
        {!readOnly &&
          BUTTONS.map((b) => (
            <button
              key={b.action}
              type="button"
              // keep the selection in the text
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => apply(b.action)}
              disabled={tab === 'preview'}
              aria-label={b.label}
              title={b.hint}
              className={cx('rounded px-2 py-0.5 text-[11.5px] text-zinc-400 hover:bg-white/10 hover:text-zinc-100 disabled:opacity-40 lg:disabled:opacity-100', b.style)}
            >
              {b.face}
            </button>
          ))}
        <div className="ml-auto flex gap-1 lg:hidden">
          {(['write', 'preview'] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTab(t)}
              aria-pressed={tab === t}
              className={cx('rounded px-2 py-0.5 text-[11px] capitalize', tab === t ? 'bg-white/10 text-zinc-100' : 'text-zinc-500')}
            >
              {t}
            </button>
          ))}
        </div>
      </div>
      <div className="flex min-h-0 flex-1">
        <textarea
          ref={area}
          value={value}
          readOnly={readOnly}
          onChange={(e) => onChange(e.target.value)}
          spellCheck={false}
          placeholder="Write what Claude should know, in Markdown."
          aria-label={label}
          className={cx(
            'min-h-0 min-w-0 flex-1 resize-none border-r border-[var(--color-line)] bg-black/30 px-5 py-4 font-mono text-[12.5px] leading-[1.65] text-zinc-200 outline-none placeholder:text-zinc-600',
            tab === 'preview' && 'hidden lg:block',
          )}
          onKeyDown={(e) => {
            const mod = (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey;
            const key = e.key.toLowerCase();
            const action = e.key === 'Tab' && !e.shiftKey && !mod ? 'indent' : mod && key === 'b' ? 'bold' : mod && key === 'k' ? 'link' : null;
            if (!action || readOnly) return;
            e.preventDefault();
            apply(action);
          }}
        />
        <div className={cx('min-h-0 min-w-0 flex-1 overflow-y-auto px-7 py-6', tab === 'write' && 'hidden lg:block')} aria-label="Preview">
          <DocMarkdown empty="The preview shows up here as you write.">{withoutHints(value)}</DocMarkdown>
        </div>
      </div>
    </div>
  );
}
