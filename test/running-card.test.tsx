import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CardFace } from '../web/src/components/Card.tsx';
import { duration } from '../web/src/lib/ui.ts';
import { normalizeTask } from '../src/core/task.ts';
import { Store } from '../src/core/store.ts';
import { logCommand } from '../src/cli/commands/work.ts';
import { parseArgs } from '../src/cli/args.ts';
import type { Folder } from '../src/core/folder.ts';

const NOW = new Date('2026-12-23T12:00:00.000Z');
const at = (minutesAgo: number) => new Date(NOW.getTime() - minutesAgo * 60_000).toISOString();

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const running = (extra: Record<string, unknown> = {}) =>
  normalizeTask(
    {
      id: 't1',
      number: 7,
      title: 'Tick off items',
      type: 'feature',
      column: 'in-progress',
      mode: 'implement',
      claimedBy: 'folder-shopping-list',
      startedAt: at(12),
      folder: 'd_a',
      plan: 'The plan',
      messages: [{ id: 'm1', at: at(30), role: 'user', text: 'Hi' }],
      activity: [
        { at: at(40), kind: 'test', text: 'Step of an older run', step: true },
        { at: at(12), kind: 'status', text: 'Claude started implementing (worker folder-shopping-list).', model: 'claude-x' },
        { at: at(5), kind: 'file', text: 'Made every item tappable', step: true },
      ],
      ...extra,
    },
    't1',
  );
const folder = { id: 'd_a', name: 'Shopping list', ownSession: true } as Folder;

describe.each([
  ['normal', false],
  ['compact', true],
])('a running card, %s view', (_name, compact) => {
  it('shows the latest step and a run time that moves on by itself', () => {
    render(<CardFace task={running()} compact={compact} folder={folder} />);
    expect(screen.getByText('Made every item tappable')).toBeTruthy();
    expect(screen.getByText('12 min')).toBeTruthy();
    act(() => void vi.advanceTimersByTime(60_000));
    expect(screen.getByText('13 min')).toBeTruthy();
  });

  it('keeps lane changes, older runs and what the user did out of the step', () => {
    const task = running();
    task.activity.push({ at: at(2), kind: 'info', text: 'Linked #3.' }, { at: at(1), kind: 'status', text: 'Back to work.' });
    const { rerender } = render(<CardFace task={task} compact={compact} />);
    expect(screen.getByText('Made every item tappable')).toBeTruthy();

    task.activity.splice(2);
    rerender(<CardFace task={{ ...task }} compact={compact} />);
    expect(screen.getByText(/^Just started/)).toBeTruthy();
  });

  it('gives way to what the card needs from the user', () => {
    render(<CardFace task={running({ column: 'user-input', waiting: { kind: 'permission', text: 'May I use Bash?', at: at(1) } })} compact={compact} />);
    expect(screen.queryByText('Made every item tappable')).toBeNull();
    expect(screen.queryByText('12 min')).toBeNull();
    expect(screen.getByText(/May I use Bash\?/)).toBeTruthy();
  });

  it('shows none of it in another lane', () => {
    render(<CardFace task={running({ column: 'done' })} compact={compact} />);
    expect(screen.queryByText('Made every item tappable')).toBeNull();
    expect(screen.queryByText('12 min')).toBeNull();
  });
});

describe('who works a running card', () => {
  it("names the folder's own session, and leaves the counters out", () => {
    render(<CardFace task={running()} folder={folder} />);
    expect(screen.getByText('Working')).toBeTruthy();
    expect(screen.getByTitle('Worked by the own session of folder Shopping list')).toBeTruthy();
    expect(screen.queryByTitle('Has a plan')).toBeNull();
    expect(screen.queryByTitle('Conversation')).toBeNull();
    expect(screen.queryByTitle('Activity')).toBeNull();
  });

  it('names a worker, the agent and a planning run', () => {
    render(<CardFace task={running({ claimedBy: 'be', agent: 'reviewer', mode: 'plan' })} folder={{ ...folder, ownSession: false }} />);
    expect(screen.getByText('be')).toBeTruthy();
    expect(screen.getByText('Planning · reviewer')).toBeTruthy();
  });

  it('has the counters back once it is done', () => {
    render(<CardFace task={running({ column: 'done' })} folder={folder} />);
    expect(screen.getByTitle('Has a plan')).toBeTruthy();
    expect(screen.getByTitle('Conversation')).toBeTruthy();
    expect(screen.queryByTitle(/^Worked by/)).toBeNull();
  });
});

it('says a duration in minutes and hours', () => {
  expect([0, 59_000, 60_000, 3_600_000, 3_900_000].map(duration)).toEqual(['under 1 min', 'under 1 min', '1 min', '1 h', '1 h 5 min']);
});

describe('what counts as a step', () => {
  let root: string;
  beforeEach(() => {
    vi.useRealTimers();
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-step-'));
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("is what Claude logs, not the board's own notes", () => {
    const store = Store.init(root);
    store.create({ title: 'Build it', column: 'implement' });
    const { id } = store.claimNext()!;
    logCommand(store, parseArgs(['log', id, 'Reading the code']), [id, 'Reading the code']);
    store.activity(id, 'You allowed for this session: every use of Read');

    render(<CardFace task={new Store(root).get(id)!} />);
    expect(screen.getByText('Reading the code')).toBeTruthy();
  });
});
