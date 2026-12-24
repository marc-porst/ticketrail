import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { normalizeFolders } from '../src/core/folder.ts';
import { normalizeTask, type Task } from '../src/core/task.ts';
import { SessionsModal } from '../web/src/components/SessionsModal.tsx';
import { folderRows, otherSessions, runningCount } from '../web/src/lib/sessions.ts';

afterEach(cleanup);

const OWN = 'aaaaaaaa-0000-4000-8000-000000000001';
const at = (m: number) => new Date(Date.UTC(2026, 0, 1, 10, m)).toISOString();
const ses = (id: string) => ({ id, transcript: '/t.jsonl', from: 0, to: null, run: `r_${id}`, startedAt: at(0), saved: false });
const card = (n: number, extra: object = {}): Task =>
  normalizeTask({ id: `t_${n}`, number: n, title: `Card ${n}`, column: 'done', updatedAt: at(0), ...extra }, `t_${n}`);
const past = (run: string, session: string, m: number) => ({ run, session, startedAt: at(m), endedAt: at(m), mode: 'implement', from: 0, to: 1 });
const question = { messages: [{ id: 'm1', at: at(5), role: 'claude', text: 'Which one?', needsAnswer: true }] };

const folders = normalizeFolders([
  { id: 'd_a', name: 'Recipes', color: 'lime', ownSession: true, sessionId: OWN },
  { id: 'd_b', name: 'Bugs', color: 'amber', ownSession: true },
  { id: 'd_c', name: 'Docs', color: 'sky' },
]);
const live = (status: 'running' | 'error' | 'idle', lastError: string | null = null) => [{ folder: 'd_a', status, pid: null, since: null, lastError }];
const state = (tasks: Task[], sessions = live('idle')) => folderRows(tasks, folders, sessions).find((r) => r.folder.id === 'd_a')!;

describe('which session worked which card', () => {
  it('tells what a folder session is doing', () => {
    const mine = { folder: 'd_a', session: ses(OWN), startedAt: at(1) };
    expect(state([]).state).toBe('idle');
    expect(state([], live('running')).state).toBe('running');
    expect(state([], live('error', 'No such model'))).toMatchObject({ state: 'error', error: 'No such model' });
    expect(state([card(1, { ...mine, column: 'in-progress' })])).toMatchObject({ state: 'running', now: { id: 't_1' } });
    expect(state([card(1, { ...mine, column: 'user-input', ...question })])).toMatchObject({ state: 'waiting', now: { id: 't_1' } });
    // the folder that was never used, and one without a session of its own
    expect(folderRows([], folders, []).map((r) => [r.folder.id, r.state])).toEqual([['d_a', 'idle'], ['d_b', 'new']]);
  });

  it('knows the card before the session has a number, and lists what comes next as it is claimed', () => {
    const tasks = [
      card(1, { folder: 'd_b', column: 'in-progress', claimedBy: 'folder-bugs' }),
      card(2, { folder: 'd_b', column: 'plan' }),
      card(3, { folder: 'd_b', column: 'implement' }),
      card(4, { folder: 'd_c', column: 'implement' }),
    ];
    const row = folderRows(tasks, folders, [])[0];
    expect(row).toMatchObject({ folder: { id: 'd_b' }, state: 'running', now: { id: 't_1' } });
    expect(row.next.map((t) => t.number)).toEqual([3, 2]);
    expect(otherSessions(tasks, folders)).toEqual([]);
  });

  it('names the model, and whether it is the default', () => {
    const used = card(1, { session: ses(OWN), startedAt: at(1), model: 'claude-opus-5-6' });
    expect(state([used])).toMatchObject({ model: 'Opus 5.6', isDefault: true });
    expect(state([])).toMatchObject({ model: '', isDefault: true });
    const chosen = folders.map((f) => ({ ...f, model: 'opus' }));
    expect(folderRows([used], chosen, [])[0]).toMatchObject({ model: 'Opus 5.6', isDefault: false });
    expect(folderRows([], chosen, [])[0].model).toBe('Opus');
  });

  it('groups every other session, running first, then the latest', () => {
    const tasks = [
      card(1, { folder: 'd_a', session: ses('old'), claimedBy: 'folder-recipes', startedAt: at(10), model: 'claude-opus-5-5' }),
      card(2, { folder: 'd_c', session: ses('term'), startedAt: at(20) }),
      card(3, { session: ses('term'), sessionHistory: [past('r1', 'old', 11), past('r2', 'lost', 1)], startedAt: at(21) }),
      card(4, { column: 'in-progress', claimedBy: 'anna', startedAt: at(2) }),
      card(5, { folder: 'd_a', session: ses(OWN), startedAt: at(30) }),
      card(6, { session: ses('hidden'), archived: true }),
      card(7),
    ];
    const found = otherSessions(tasks, folders);
    expect(found.map((s) => [s.id, s.kind, s.cards.map((t) => t.number)])).toEqual([
      [null, 'terminal', [4]],
      ['term', 'terminal', [2, 3]],
      ['old', 'reset', [1, 3]],
      ['lost', 'unknown', [3]],
    ]);
    expect(found[0]).toMatchObject({ worker: 'anna', now: { id: 't_4' } });
    expect(found[1].folders.map((f) => f?.name ?? null)).toEqual([null, 'Docs']);
    expect(found[2].model).toBe('claude-opus-5-5');
    expect(runningCount(folderRows(tasks, folders, live('running')), found)).toBe(2);
    // a folder's session that was switched off is still told apart
    const off = folders.map((f) => ({ ...f, ownSession: false }));
    expect(otherSessions(tasks, off).find((s) => s.id === OWN)?.kind).toBe('off');
  });
});

const run = (n: number, inMemory = true) => ({ id: `r${n}`, card: { id: `t_${n}`, number: n, title: `Card ${n}`, exists: true }, mode: 'implement', at: at(n), inMemory });
const base = { status: 'ready', lastActivity: null, tokens: 84_000, compact: null, runs: [], files: [], summary: null, job: { running: false, error: null } };

function show(tasks: Task[], { memory = {}, sessions = live('idle'), here = true, props = {} }: { memory?: object; sessions?: ReturnType<typeof live>; here?: boolean; props?: object } = {}) {
  const api = {
    folderMemory: vi.fn(async () => ({ ...base, ...memory })),
    summarizeMemory: vi.fn(async () => ({ running: true, error: null })),
    stopMemorySummary: vi.fn(async () => ({ stopped: true })),
    context: vi.fn(async () => ({ project: [], folders: {} })),
    createContext: vi.fn(async (_s: string, name: string) => ({ name })),
    updateFolder: vi.fn(async () => folders[0]),
  };
  const on = { onClose: vi.fn(), onUpdateFolder: vi.fn(async () => folders[0] as unknown), onOpenMemory: vi.fn(), onOpenFolders: vi.fn() };
  const element = (more: object = {}) => (
    <SessionsModal
      projectId="p"
      tasks={tasks}
      folders={folders}
      sessions={sessions}
      api={here ? (api as any) : null}
      renderCard={(id, close) => <p onClick={close}>Detail of {id}</p>}
      onLink={() => null}
      onUnlink={vi.fn()}
      {...on}
      {...props}
      {...more}
    />
  );
  const { rerender } = render(element());
  return { api, ...on, again: (more: object) => rerender(element(more)), panel: () => within(screen.getByRole('region', { name: 'Session of Recipes' })) };
}

describe('the sessions view', () => {
  const working = card(5, { folder: 'd_a', column: 'in-progress', mode: 'plan', session: ses(OWN), startedAt: at(1), activity: [{ at: at(2), kind: 'info', text: 'Reading the code', step: true }] });

  it('shows a running session: card, step, size and what it remembers', async () => {
    const { panel, api } = show([working, card(2), card(3)], { memory: { tokens: 289_000, runs: [run(5), run(3), run(2, false), run(3, false)] } });
    expect(await screen.findByText('289k')).toBeTruthy();
    const now = panel().getByRole('button', { name: 'Open #5 Card 5' });
    expect(now.textContent).toContain('Planning');
    expect(now.textContent).toContain('Reading the code');
    expect(panel().getByText('running')).toBeTruthy();
    expect(within(panel().getByRole('group', { name: 'Only as a summary' })).getAllByRole('button').map((b) => b.textContent)).toEqual(['#2Card 2']);
    expect(within(panel().getByRole('group', { name: 'Remembers in full' })).getAllByRole('button').map((b) => b.textContent)).toEqual(['#3Card 3', '#5Card 5']);
    expect(panel().getByText('Reset could pay off.').parentElement!.textContent).toContain('1 earlier card as a summary');
    expect(screen.getByRole('list', { name: 'Not started' }).textContent).toContain('Bugs');
    // looking starts nothing
    expect(api.summarizeMemory).not.toHaveBeenCalled();
  });

  it('shows one that waits for an answer, and one that stopped with an error', async () => {
    const { panel } = show([card(5, { folder: 'd_a', column: 'user-input', session: ses(OWN), ...question })]);
    expect(panel().getByText('waiting on you')).toBeTruthy();
    expect(panel().getByText('Which one?')).toBeTruthy();
    cleanup();
    const failed = show([], { sessions: live('error', 'No such model') });
    expect(failed.panel().getByText('No such model')).toBeTruthy();
    expect(await screen.findByText('84k')).toBeTruthy();
    expect(screen.queryByText('Reset could pay off.')).toBeNull();
  });

  it('reads the size again when a card ends', async () => {
    const { api, again } = show([working]);
    await screen.findByText('84k');
    const before = api.folderMemory.mock.calls.length;
    again({ tasks: [card(5, { folder: 'd_a', session: ses(OWN), startedAt: at(1) })] });
    await waitFor(() => expect(api.folderMemory.mock.calls.length).toBe(before + 1));
  });

  it('writes a summary only when asked', async () => {
    const { api, panel } = show([]);
    fireEvent.click(await panel().findByRole('button', { name: 'Write one' }));
    expect(api.summarizeMemory).toHaveBeenCalledWith('d_a');
    cleanup();
    const stale = show([], { memory: { summary: { text: '**Kept**', at: at(0), stale: true } } });
    expect(await stale.panel().findByText('Kept')).toBeTruthy();
    fireEvent.click(stale.panel().getByRole('button', { name: 'Update' }));
    expect(stale.api.summarizeMemory).toHaveBeenCalled();
  });

  it('asks before a reset', async () => {
    const { onUpdateFolder, onClose, panel } = show([]);
    fireEvent.click(panel().getByRole('button', { name: 'Reset session' }));
    expect(onUpdateFolder).not.toHaveBeenCalled();
    // Esc leaves the question, not the view
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(panel().getByRole('button', { name: 'Reset session' }));
    fireEvent.click(panel().getByRole('button', { name: 'Reset' }));
    expect(onUpdateFolder).toHaveBeenCalledWith('d_a', { resetSession: true });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });

  it('says so when a reset is refused', async () => {
    const { panel } = show([], { props: { onUpdateFolder: vi.fn(async () => null) } });
    fireEvent.click(panel().getByRole('button', { name: 'Reset session' }));
    fireEvent.click(panel().getByRole('button', { name: 'Reset' }));
    expect(await screen.findByText('The session of Recipes could not be reset.')).toBeTruthy();
  });

  it('saves the summary first and resets after', async () => {
    const { api, panel } = show([], { memory: { summary: { text: 'Use metric units', at: at(0), stale: false } } });
    await panel().findByText('Use metric units');
    fireEvent.click(panel().getByRole('button', { name: 'Reset session' }));
    fireEvent.click(panel().getByRole('button', { name: 'Save summary first…' }));
    const create = await screen.findByRole('button', { name: 'Create file and reset' });
    await waitFor(() => expect((create as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(create);
    expect(await screen.findByText(/Saved in memory.md/)).toBeTruthy();
    expect(api.createContext).toHaveBeenCalledWith('d_a', 'memory.md', 'Use metric units\n');
    expect(api.updateFolder).toHaveBeenCalledWith('d_a', { resetSession: true });
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('works without the memory on another computer', () => {
    const { panel, api } = show([card(5, { folder: 'd_a', session: ses(OWN), startedAt: at(1) })], { here: false, props: { onOpenMemory: undefined } });
    expect(panel().getByText(/only shown on the computer/)).toBeTruthy();
    expect(panel().queryByRole('button', { name: 'Open memory' })).toBeNull();
    expect(panel().getByRole('group', { name: 'Cards in this session' }).textContent).toContain('Card 5');
    expect(api.folderMemory).not.toHaveBeenCalled();
  });

  it('lists workers from the terminal and earlier sessions, and opens their cards', () => {
    show([
      card(1, { column: 'in-progress', claimedBy: 'anna', session: ses('bbbbbbbb-1'), startedAt: at(2) }),
      ...Array.from({ length: 12 }, (_, i) => card(20 + i, { folder: 'd_c', session: ses('cccccccc-1'), startedAt: at(1) })),
    ]);
    expect(within(screen.getByRole('region', { name: 'Terminal worker anna' })).getByText('running')).toBeTruthy();
    const earlier = within(screen.getByRole('region', { name: 'Earlier sessions' }));
    expect(earlier.getByText('cccccc')).toBeTruthy();
    expect(earlier.getByText('Docs')).toBeTruthy();
    expect(earlier.queryByRole('button', { name: '#31 Card 31' })).toBeNull();
    fireEvent.click(earlier.getByRole('button', { name: '3 more' }));
    fireEvent.click(earlier.getByRole('button', { name: '#31 Card 31' }));
    expect(screen.getByText('Detail of t_31')).toBeTruthy();
    // the open card stays when the tab changes
    fireEvent.click(screen.getByRole('tab', { name: 'Links' }));
    expect(screen.getByText('Detail of t_31')).toBeTruthy();
  });

  it('leaves Esc to a window on top', () => {
    const { onClose } = show([], { props: { covered: true } });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
  });
});
