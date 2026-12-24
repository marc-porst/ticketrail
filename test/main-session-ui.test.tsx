import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAIN_SESSION, normalizeFolders, normalizeMain } from '../src/core/folder.ts';
import { normalizeTask, type Task } from '../src/core/task.ts';
import { CardFace } from '../web/src/components/Card.tsx';
import { SessionsModal } from '../web/src/components/SessionsModal.tsx';
import { Settings } from '../web/src/components/Settings.tsx';
import { mainRow, onHold, otherSessions } from '../web/src/lib/sessions.ts';
import { describeIndicator, nobodyToWork } from '../web/src/lib/workers.ts';

afterEach(cleanup);

const SESSION = 'aaaaaaaa-0000-4000-8000-000000000001';
const at = '2026-01-01T10:00:00.000Z';
const ses = (id: string) => ({ id, transcript: '/t.jsonl', from: 0, to: null, run: 'r_1', startedAt: at, saved: false });
const card = (n: number, extra: object = {}): Task =>
  normalizeTask({ id: `t_${n}`, number: n, title: `Card ${n}`, column: 'implement', updatedAt: at, order: `a${n}`, ...extra }, `t_${n}`);
const folders = normalizeFolders([
  { id: 'd_a', name: 'Recipes', ownSession: true },
  { id: 'd_b', name: 'Docs' },
]);
const main = (extra: object = {}) => normalizeMain({ main: extra });
const live = (extra: object = {}) => [{ folder: MAIN_SESSION, status: 'idle' as const, pid: null, since: null, lastError: null, ...extra }];

describe('what the board says about the main session', () => {
  it('knows its card and what it takes next: not what other sessions, workers or a hold keep', () => {
    const tasks = [
      card(1, { column: 'in-progress', claimedBy: MAIN_SESSION, folder: 'd_b' }),
      card(2, { column: 'plan' }),
      card(3, { folder: 'd_b' }),
      card(4, { folder: 'd_a' }),
      card(5, { worker: 'fe' }),
      card(6, { hold: 'remote' }),
    ];
    const row = mainRow(tasks, folders, live(), main());
    expect(row).toMatchObject({ state: 'running', now: { id: 't_1' } });
    expect(row.next.map((t) => t.number)).toEqual([3, 2]);
    expect(tasks.filter((t) => onHold(t, folders, main())).map((t) => t.number)).toEqual([6]);
    expect(otherSessions(tasks, folders, main())).toEqual([]);
    // switched off, a hold means nothing: the card waits for a worker like every other
    expect(onHold(tasks[5], folders, main({ ownSession: false }))).toBe(false);
  });

  it('lists the session before a reset as an earlier main session', () => {
    const tasks = [card(1, { column: 'done', claimedBy: MAIN_SESSION, session: ses('old'), startedAt: at })];
    expect(otherSessions(tasks, folders, main({ sessionId: SESSION }))).toMatchObject([{ id: 'old', kind: 'main', worker: null }]);
  });

  it('the header says that Claude starts by itself, or that it stopped', () => {
    const say = (sessions: ReturnType<typeof live>) => describeIndicator('live', { waiting: 0, lastSeen: null, folderSessions: sessions }, []);
    expect(say(live())).toMatchObject({ tone: 'green', label: 'ready', title: expect.stringMatching(/by itself/) });
    expect(say(live({ status: 'error', lastError: 'Not logged in' }))).toMatchObject({ tone: 'amber', title: expect.stringMatching(/Not logged in/) });
    expect(say([])).toMatchObject({ label: 'no worker', title: expect.stringMatching(/Settings/) });
  });

  it('a queued card has somebody to work it, unless it is meant for a worker who is not there', () => {
    const workers = { waiting: 0, lastSeen: null, folderSessions: live() };
    expect(nobodyToWork(card(1), folders, workers, [])).toBe(false);
    expect(nobodyToWork(card(1, { worker: 'fe' }), folders, workers, [])).toBe(true);
    expect(nobodyToWork(card(1), folders, { ...workers, folderSessions: [] }, [])).toBe(true);
  });

  it('a card names it, and says when it is on hold', () => {
    render(<CardFace task={card(1, { column: 'in-progress', claimedBy: MAIN_SESSION })} />);
    expect(screen.getByTitle('Worked by the main session')).toBeTruthy();
    render(<CardFace task={card(2, { hold: 'update' })} held />);
    expect(screen.getByText(/On hold/)).toBeTruthy();
  });
});

function show(tasks: Task[], { session = main(), sessions = live(), here = true }: { session?: ReturnType<typeof main>; sessions?: any[]; here?: boolean } = {}) {
  const memory = { status: 'none', lastActivity: null, tokens: null, compact: null, runs: [], files: [], summary: null, job: { running: false, error: null } };
  const on = { onUpdateFolder: vi.fn(async () => ({}) as unknown), onStopSession: vi.fn(async () => ({})), onStartHeld: vi.fn(async () => ({})) };
  render(
    <SessionsModal
      projectId="p"
      tasks={tasks}
      folders={folders}
      main={session}
      sessions={sessions}
      api={here ? ({ folderMemory: vi.fn(async () => memory) } as any) : null}
      renderCard={(id) => <p>Detail of {id}</p>}
      onClose={vi.fn()}
      onOpenFolders={vi.fn()}
      onLink={() => null}
      onUnlink={vi.fn()}
      {...on}
    />,
  );
  return { ...on, panel: within(screen.getByRole('region', { name: 'Main session' })) };
}

describe('its panel in the Sessions view', () => {
  it('is there first, before it ever ran, and can be set up like a folder session', async () => {
    const { panel, onUpdateFolder } = show([]);
    expect(screen.getAllByRole('region')[0].getAttribute('aria-label')).toBe('Main session');
    expect(panel.getByText('not started')).toBeTruthy();
    expect(panel.getByText(/starts by itself when a card is in Plan or Implement/)).toBeTruthy();
    fireEvent.change(panel.getByLabelText('Model for Main session'), { target: { value: 'sonnet' } });
    expect(onUpdateFolder).toHaveBeenCalledWith(MAIN_SESSION, { model: 'sonnet' });
    fireEvent.click(panel.getByLabelText('Change files'));
    expect(onUpdateFolder).toHaveBeenCalledWith(MAIN_SESSION, { permissionMode: 'acceptEdits' });
    fireEvent.click(panel.getByLabelText('Start cards by itself'));
    expect(onUpdateFolder).toHaveBeenCalledWith(MAIN_SESSION, { ownSession: false });
    await waitFor(() => expect(panel.getByText(/begins with the first card/)).toBeTruthy());
  });

  it('shows the card in work with a way to stop it', () => {
    const { panel, onStopSession } = show([card(1, { column: 'in-progress', claimedBy: MAIN_SESSION })], { sessions: live({ status: 'running' }) });
    expect(panel.getByRole('button', { name: 'Open #1 Card 1' })).toBeTruthy();
    fireEvent.click(panel.getByRole('button', { name: 'Stop' }));
    expect(onStopSession).toHaveBeenCalledWith(MAIN_SESSION);
  });

  it('lists the cards on hold, and starts them on a click', () => {
    const { panel, onStartHeld } = show([card(1, { hold: 'update' }), card(2, { hold: 'remote' })]);
    expect(panel.getByText('2 cards are on hold.')).toBeTruthy();
    fireEvent.click(panel.getByRole('button', { name: 'Start all 2' }));
    expect(onStartHeld).toHaveBeenCalled();
  });

  it('says why nothing happens: switched off, a worker in a terminal, no free place', () => {
    show([card(1)], { session: main({ ownSession: false }), sessions: [] }).panel.getByText(/Switched off/);
    cleanup();
    show([card(1)], { sessions: live({ waitsFor: 'terminal' }) }).panel.getByText(/worker in a terminal is there/);
    cleanup();
    show([card(1)], { sessions: live({ waitsFor: 'slot' }) }).panel.getByText(/as many sessions run as may/);
  });

  it('can only be changed on the computer that runs the board', () => {
    const { panel } = show([card(1, { hold: 'remote' })], { here: false });
    expect(panel.queryByLabelText('Start cards by itself')).toBeNull();
    expect(panel.queryByRole('button', { name: 'Start it' })).toBeNull();
    expect(panel.getByText(/Start them on the computer that runs the board/)).toBeTruthy();
  });
});

it('the settings switch it off for the whole board', () => {
  const change = vi.fn();
  render(<Settings settings={{ sound: false, desktop: false, onStart: false }} onChange={vi.fn()} mainSession onMainSessionChange={change} />);
  fireEvent.click(screen.getByLabelText('Settings'));
  fireEvent.click(screen.getByRole('switch', { name: /Main session/ }));
  expect(change).toHaveBeenCalledWith(false);
});
