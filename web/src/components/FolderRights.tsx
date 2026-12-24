import { useState } from 'react';
import { cx } from '../lib/ui.ts';
import { WEB_RULES, normalizeRules, readableRule, type Folder, type RuleList } from '../lib/types.ts';
import type { FolderChanges } from './FoldersModal.tsx';

const LISTS: { list: RuleList; title: string; hint: string; tone: string }[] = [
  { list: 'deny', title: 'Blocked', hint: 'never, not even with a question', tone: 'text-red-300' },
  { list: 'ask', title: 'Always asks', hint: 'even if allowed below', tone: 'text-amber-300' },
  { list: 'allow', title: 'Allowed', hint: 'runs without a question', tone: 'text-emerald-300' },
];

/**
 * What a folder's session may do: switches for the common things, and the full
 * list of rules behind them. Shown in the order they count: blocked beats
 * asking, asking beats allowed.
 */
export function FolderRights({
  folder,
  running,
  onUpdate,
}: {
  folder: Folder;
  running: boolean;
  onUpdate: (changes: FolderChanges) => Promise<unknown>;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [refused, setRefused] = useState(false);
  const [list, setList] = useState<RuleList>('allow');
  // an older server sends no rules
  const rules = normalizeRules(folder.rules);
  const sessionRules = folder.sessionRules ?? [];
  const web = WEB_RULES.every((r) => rules.allow.includes(r));

  const setRules = async (names: readonly string[], on: boolean) => {
    for (const rule of names) {
      if (on !== rules.allow.includes(rule)) await onUpdate(on ? { addRule: { list: 'allow', rule } } : { removeRule: { list: 'allow', rule } });
    }
  };
  const add = async () => {
    const rule = draft.trim();
    if (!rule) return;
    // null means the board refused it: keep what was typed, so it can be corrected
    const ok = (await onUpdate({ addRule: { list, rule } })) !== null;
    setRefused(!ok);
    if (ok) setDraft('');
  };

  const kept = rules.ask.length + rules.deny.length;
  const switches = [
    {
      label: 'Change files',
      hint: 'Edit and create files in the project without asking',
      on: folder.permissionMode === 'acceptEdits',
      set: (on: boolean) => void onUpdate({ permissionMode: on ? 'acceptEdits' : 'default' }),
    },
    {
      label: 'All Bash commands',
      hint: kept ? 'Run any command without asking, except what is blocked or always asks' : 'Run any command without asking, without exception',
      on: rules.allow.includes('Bash'),
      set: (on: boolean) => void setRules(['Bash'], on),
    },
    { label: 'Web access', hint: 'Search the web and open any page without asking', on: web, set: (on: boolean) => void setRules(WEB_RULES, on) },
  ];

  return (
    <div className="flex w-full flex-col gap-1.5" role="group" aria-label={`Permissions for ${folder.name}`}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-zinc-500">Without asking:</span>
        {switches.map((s) => (
          <label key={s.label} className="flex items-center gap-1.5 text-zinc-300" title={s.hint}>
            <input type="checkbox" checked={s.on} onChange={(e) => s.set(e.target.checked)} className="accent-sky-500" />
            {s.label}
          </label>
        ))}
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          className="rounded px-1.5 py-0.5 hover:bg-white/5 hover:text-zinc-200"
        >
          {open ? 'Hide rules' : `Rules (${kept + rules.allow.length + sessionRules.length})`}
        </button>
      </div>

      {open && (
        <div className="flex flex-col gap-2 rounded-md border border-[var(--color-line)] p-2.5">
          {LISTS.map(({ list: name, title, hint, tone }) => (
            <Rules
              key={name}
              title={title}
              hint={hint}
              tone={tone}
              rules={rules[name]}
              onRemove={(rule) => void onUpdate({ removeRule: { list: name, rule } })}
            />
          ))}
          {sessionRules.length > 0 && (
            <Rules
              title="Allowed for this session"
              hint={folder.freshSession ? 'until the card is finished' : 'until you reset it'}
              tone="text-emerald-300"
              rules={sessionRules}
              onRemove={(rule) => void onUpdate({ removeRule: { list: 'session', rule } })}
            />
          )}
          <form
            className="flex flex-wrap items-center gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              void add();
            }}
          >
            <select
              value={list}
              onChange={(e) => setList(e.target.value as RuleList)}
              aria-label="What the new rule does"
              className="rounded border border-[var(--color-line)] bg-[var(--color-surface-1)] px-1 py-1 text-zinc-300"
            >
              <option value="allow">Allow</option>
              <option value="ask">Always ask</option>
              <option value="deny">Block</option>
            </select>
            <input
              value={draft}
              onChange={(e) => {
                setDraft(e.target.value);
                setRefused(false);
              }}
              placeholder="npm test  or  WebFetch(domain:example.com)"
              aria-label="New rule"
              className="min-w-0 flex-1 rounded border border-[var(--color-line)] bg-transparent px-2 py-1 font-mono text-[11px] text-zinc-100 placeholder:text-zinc-600 focus:border-sky-500 focus:outline-none"
            />
            <button type="submit" disabled={!draft.trim()} className="rounded bg-sky-500 px-2 py-1 font-medium text-sky-950 hover:bg-sky-400 disabled:opacity-40">
              Add
            </button>
          </form>
          {refused && (
            <p role="alert" className="text-red-300">
              Not added. Enter one command without &amp;&amp;, | or ;, or a complete rule. Bash as a whole can only be
              allowed: the session needs it for the board's own commands.
            </p>
          )}
          <p className="text-zinc-600">
            A command also covers its arguments. A * stands for anything.
            {running && ' The session is running: changes made here count from its next card on.'}
          </p>
        </div>
      )}
    </div>
  );
}

function Rules({
  title,
  hint,
  tone,
  rules,
  onRemove,
}: {
  title: string;
  hint: string;
  tone: string;
  rules: string[];
  onRemove: (rule: string) => void;
}) {
  return (
    <div>
      <p className="mb-1">
        <span className={cx('font-medium', tone)}>{title}</span> <span className="text-zinc-600">{hint}</span>
      </p>
      {rules.length ? (
        <ul className="flex flex-wrap gap-1" aria-label={title}>
          {rules.map((rule) => (
            <li key={rule} title={rule} className="flex max-w-full items-center gap-1 rounded bg-white/5 px-1.5 py-0.5 text-zinc-300">
              <span className="font-mono text-[11px] break-all">{readableRule(rule)}</span>
              <button type="button" onClick={() => onRemove(rule)} aria-label={`Remove ${readableRule(rule)} from ${title}`} className="text-zinc-600 hover:text-red-400">
                ×
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-zinc-600">Nothing</p>
      )}
    </div>
  );
}
