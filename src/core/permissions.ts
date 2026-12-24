/**
 * Standing permissions: what the user allowed for a session or a folder, so
 * the same prompt does not come twice. The rules are Claude Code's own
 * (`Bash(npm test *)`, `WebFetch(domain:example.com)`, `Edit(src/**)`) and
 * only Claude Code ever matches them: it splits chained commands, looks inside
 * `$(...)`, and puts deny before ask before allow. Ticketrail stores the rules
 * and hands them over; it never decides itself whether a command fits one.
 *
 * Pure, so the browser can use it too.
 */

/** One rule as Claude Code's hooks exchange it. */
export interface PermissionRule {
  toolName: string;
  ruleContent?: string;
}

export const RULE_LISTS = ['allow', 'ask', 'deny'] as const;
export type RuleList = (typeof RULE_LISTS)[number];
export type FolderRules = Record<RuleList, string[]>;

/** Commands that keep asking even where all of Bash is allowed, until the user takes them off the list. */
export const SENSITIVE_RULES: readonly string[] = [
  'Bash(git push *)',
  'Bash(git reset --hard *)',
  'Bash(git clean *)',
  'Bash(rm *)',
  'Bash(sudo *)',
  'Bash(npm publish *)',
];

export const WEB_RULES: readonly string[] = ['WebFetch', 'WebSearch'];

export const MAX_RULES = 200;
export const MAX_RULE_LENGTH = 400;

/** A built-in tool (`Bash`) or an MCP one (`mcp__server__tool`), alone or with something in brackets. */
const RULE = /^([A-Z][A-Za-z]*|mcp__[A-Za-z0-9_*-]+)(?:\((.+)\))?$/;

export function isRule(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_RULE_LENGTH && !/[\r\n\0]/.test(value) && RULE.test(value);
}

/**
 * What the user typed, as a rule. A plain command (`npm test`) stands for that
 * command with any arguments; anything already written as a rule stays as it is.
 * Null when it cannot be one.
 */
export function toRule(text: unknown): string | null {
  if (typeof text !== 'string') return null;
  const typed: string = text.trim();
  if (!typed) return null;
  if (isRule(typed as unknown)) return typed;
  // a half-written rule or a chained command is a mistake, not a command name
  if (/[\r\n\0;&|`$<>()]/.test(typed)) return null;
  const rule = `Bash(${typed.replace(/\\/g, '\\\\')}${typed.endsWith('*') ? '' : ' *'})`;
  return isRule(rule) ? rule : null;
}

/** The settings form of a hook rule. Brackets inside it are escaped, as Claude Code does. */
export function ruleText(rule: PermissionRule): string {
  if (!rule.ruleContent) return rule.toolName;
  return `${rule.toolName}(${rule.ruleContent.replace(/[\\()]/g, '\\$&')})`;
}

/** The other way round: a stored rule in the form the hooks take. */
export function parseRule(rule: string): PermissionRule {
  const [, toolName, content] = RULE.exec(rule) ?? [null, rule];
  return content ? { toolName, ruleContent: content.replace(/\\([\\()])/g, '$1') } : { toolName };
}

/** Stored lists as they should be: real rules only, no repeats, capped. */
export function cleanRules(values: unknown): string[] {
  if (!Array.isArray(values)) return [];
  return [...new Set(values.filter(isRule))].slice(0, MAX_RULES);
}

export function defaultRules(): FolderRules {
  return { allow: [], ask: [...SENSITIVE_RULES], deny: [] };
}

/** A folder without the field (made before it existed) gets the defaults; an emptied list stays empty. */
export function normalizeRules(raw: any): FolderRules {
  if (!raw || typeof raw !== 'object') return defaultRules();
  return { allow: cleanRules(raw.allow), ask: cleanRules(raw.ask), deny: cleanRules(raw.deny) };
}

/** A rule as the user reads it: the command itself for Bash, else the rule. */
export function readableRule(rule: string): string {
  const command = /^Bash\((.+)\)$/.exec(rule);
  if (command) return command[1].replace(/\\([\\()])/g, '$1');
  return rule === 'Bash' ? 'all Bash commands' : rule;
}

/**
 * Would asking for or blocking this rule catch the board's own commands? A
 * folder session has to run them before it holds a card, when nobody can be
 * asked, so such a rule would leave the folder unable to work at all.
 */
export function catchesCommand(rule: string, command: string): boolean {
  if (rule === 'Bash') return true;
  const content = /^Bash\((.+)\)$/.exec(rule)?.[1];
  if (!content) return false;
  const pattern = content.replace(/:\*$/, ' *').replace(/\\([\\()])/g, '$1');
  const source = pattern
    .replace(/ \*$/, '\0')
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace('\0', '( .*)?');
  return new RegExp(`^${source}$`, 's').test(`${command} next`);
}

/** An absolute path inside a file rule: `//` anchors it at the root of the disk. */
export function filesUnder(root: string, rest: string): string {
  return `/${root.replace(/[[\]*?!\\]/g, '\\$&')}/${rest}`;
}

/** The part of a folder that decides what its session may do. */
export interface FolderRights {
  permissionMode: string;
  rules: FolderRules;
  sessionRules: string[];
}

/** Changes whenever a folder's rights or its model do, so a running session can tell what it started with is out of date. */
export function rightsKey(folder: FolderRights & { model?: string | null }): string {
  const key: unknown[] = [folder.permissionMode, folder.rules.allow, folder.rules.ask, folder.rules.deny, folder.sessionRules];
  if (folder.model) key.push(folder.model);
  return JSON.stringify(key);
}

/**
 * The `permissions` settings a folder's session starts with. On top of the
 * user's lists, it may never edit the file its own rights are in, and always
 * asks before it changes the project's Claude settings or the context files,
 * which steer every later card.
 */
export function sessionPermissions(folder: FolderRights, root: string, foldersFile: string): FolderRules {
  return {
    allow: [...new Set([...folder.rules.allow, ...folder.sessionRules])],
    ask: [
      ...folder.rules.ask,
      `Edit(${filesUnder(root, '.claude/settings.json')})`,
      `Edit(${filesUnder(root, '.claude/settings.local.json')})`,
      `Edit(${filesUnder(foldersFile.replace(/[\\/][^\\/]*$/, ''), 'context/**')})`,
    ],
    deny: [...folder.rules.deny, `Edit(${filesUnder(foldersFile, '').replace(/\/$/, '')})`],
  };
}

// ---------------------------------------------------- what a prompt can offer

export type GrantScope = 'session' | 'folder';

/** A standing permission a prompt offers, next to Allow and Deny. */
export interface Grant {
  scope: GrantScope;
  rules: PermissionRule[];
  /** What it covers, in a few words, for the card's activity. */
  what: string;
  label: string;
  description: string;
}

const FILE_TOOLS = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'];
const MAX_LABEL = 110;
const MAX_DESCRIPTION = 390;

/** The rules Claude Code suggests for this prompt: its own reading of "similar". */
function suggestedRules(suggestions: unknown): PermissionRule[] {
  if (!Array.isArray(suggestions)) return [];
  const rules: PermissionRule[] = [];
  for (const s of suggestions) {
    if (s?.type !== 'addRules' || s.behavior !== 'allow' || !Array.isArray(s.rules)) continue;
    for (const r of s.rules) {
      if (typeof r?.toolName !== 'string') continue;
      const rule: PermissionRule = {
        toolName: r.toolName,
        ...(typeof r.ruleContent === 'string' && r.ruleContent ? { ruleContent: r.ruleContent } : {}),
      };
      // one rule that cannot be stored means the set would not cover the command
      if (!isRule(ruleText(rule))) return [];
      rules.push(rule);
    }
  }
  return rules;
}

/**
 * What a permission prompt can offer to stop asking about: the commands Claude
 * Code calls similar, and the whole tool. Nothing at all when Claude Code
 * suggests nothing: then an ask rule caused the prompt, and no allow rule
 * would silence it.
 */
export function grantsFor(
  prompt: { tool: string; suggestions: unknown },
  where: { root: string; folder: { name: string; rules: FolderRules; main?: boolean; fresh?: boolean } | null },
): Grant[] {
  if (!Array.isArray(prompt.suggestions) || !prompt.suggestions.length) return [];
  const { tool } = prompt;
  const files = FILE_TOOLS.includes(tool);
  const whole: PermissionRule[] = [files ? { toolName: 'Edit', ruleContent: filesUnder(where.root, '**') } : { toolName: tool }];
  if (!whole.every((r) => isRule(ruleText(r)))) return [];
  const similar = files ? [] : suggestedRules(prompt.suggestions);
  const sameAsWhole = similar.length === 1 && ruleText(similar[0]) === ruleText(whole[0]);

  const sets: { rules: PermissionRule[]; what: string; name: string; detail: (scope: GrantScope) => string }[] = [];
  if (similar.length && !sameAsWhole) {
    const texts = similar.map((r) => readableRule(ruleText(r)));
    const list = texts.map((t) => `“${t}”`).join(' and ');
    const what = list.length <= 60 ? list : `these ${similar.length === 1 ? 'commands' : `${similar.length} rules`}`;
    const detail = `Exactly: ${texts.join('  ·  ')}${texts.some((t) => t.endsWith('*')) ? '  (* is anything)' : ''}`;
    // never offer what cannot be shown in full
    if (detail.length <= MAX_DESCRIPTION - 80) sets.push({ rules: similar, what, name: texts.join(', '), detail: () => detail });
  }
  const everything = files ? 'all file changes in this project' : tool === 'Bash' ? 'all Bash commands' : `every use of ${tool}`;
  sets.push({
    rules: whole,
    what: everything,
    name: everything,
    detail: (scope) => {
      if (files) return 'Every file in the project folder, no matter which';
      if (tool !== 'Bash') return `Whatever it is used for`;
      const kept = scope === 'folder' || where.folder ? [...where.folder!.rules.ask, ...where.folder!.rules.deny] : [...SENSITIVE_RULES];
      const names = kept.filter((r) => r.startsWith('Bash(')).map((r) => readableRule(r).replace(/ \*$/, ''));
      if (!names.length) return 'Any command at all, without exception';
      const shown = names.slice(0, 8).join(', ');
      return `Any command. Not included: ${shown}${names.length > 8 ? ` and ${names.length - 8} more` : ''}`;
    },
  });

  const grants: Grant[] = [];
  for (const scope of where.folder ? (['session', 'folder'] as const) : (['session'] as const)) {
    for (const set of sets) {
      const until = scope === 'folder' ? where.folder!.main ? 'For every card the main session works, until you remove it under Sessions.' : `For every card in ${where.folder!.name}, until you remove it under Folders.` : where.folder?.fresh ? 'Only for this card: the session is reset after it.' : where.folder ? 'Until you reset the session.' : 'Until this session ends.';
      grants.push({
        scope,
        rules: set.rules,
        what: set.name,
        label: scope === 'folder' ? `Always allow ${set.what} for ${where.folder!.main ? "the main session's" : "this folder's"} cards` : `Allow ${set.what} for this session`,
        description: `${set.detail(scope)}. ${until}`.slice(0, MAX_DESCRIPTION),
      });
    }
  }
  return grants.filter((g) => g.label.length <= MAX_LABEL);
}
