import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { CardDetail, type ChatControls } from '../web/src/components/CardDetail.tsx';
import { nobodyToWork } from '../web/src/lib/workers.ts';
import { normalizeTask } from '../src/core/task.ts';

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(cleanup);

const at = '2026-12-22T10:00:00.000Z';
const offer = { id: 'm2', at, role: 'claude', text: 'Yes, in **print.tsx**. Shall I?', chat: true, offer: true };

function show(raw: Record<string, unknown> = {}, chat: Partial<ChatControls> = {}) {
  const task = normalizeTask({ id: 't1', number: 1, title: 'Export', messages: [{ id: 'm1', at, role: 'user', text: 'CSV?' }, offer], ...raw }, 't1');
  const controls: ChatControls = { direct: true, state: null, unattended: false, onStart: vi.fn(), onAct: vi.fn(() => Promise.resolve()), onStop: vi.fn(), onRetry: vi.fn(), ...chat };
  const onReply = vi.fn();
  render(
    <CardDetail
      task={task}
      projectId="p"
      onClose={vi.fn()}
      onPatch={vi.fn()}
      onReply={onReply}
      chat={controls}
      onDelete={vi.fn()}
      onUpload={vi.fn()}
      onRemoveAttachment={vi.fn()}
      onDerive={vi.fn()}
      labelSuggestions={[]}
      allTasks={[task]}
      onOpenCard={vi.fn()}
    />,
  );
  if (!screen.queryByRole('button', { name: 'Send' })) fireEvent.click(screen.getByRole('button', { name: /^Chat/ }));
  return { controls, onReply };
}

describe('direct chat', () => {
  it('opens on an offer, renders markdown, and starts work with one click', () => {
    const { controls } = show();
    expect(screen.getByText('print.tsx').tagName).toBe('STRONG');
    fireEvent.click(screen.getByRole('button', { name: 'Make a plan first' }));
    expect(controls.onStart).toHaveBeenCalledWith('plan');
  });

  it('shows what an answer did to the card, with an undo while that works', () => {
    const action = { id: 'a1', at, state: 'done', text: 'Moved #1 Export to Plan', card: 't1', before: { column: 'backlog' }, after: { column: 'plan' } };
    const messages = [{ id: 'm3', at, role: 'claude', text: 'On it.', chat: true, actions: [action] }];
    const { controls } = show({ column: 'plan', messages });
    expect(screen.queryByRole('button', { name: 'Open' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(controls.onAct).toHaveBeenCalledWith('m3', 'a1', 'undo');
    cleanup();
    show({ column: 'in-progress', messages });
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    expect(screen.getByText(/a worker has picked up the card/)).toBeTruthy();
  });

  it('shows what was started, no longer clickable', () => {
    show({ column: 'implement', messages: [{ ...offer, offerTaken: 'implement' }] });
    expect((screen.getByRole('button', { name: /Implement it/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('never offers Implement on an investigation', () => {
    show({ type: 'investigation' });
    expect(screen.queryByRole('button', { name: 'Implement it' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Look into it' })).toBeTruthy();
  });

  it('says what Claude is doing, can stop it, and still sends', () => {
    const { controls, onReply } = show({}, { state: { task: 't1', status: 'thinking', detail: 'Reading a.ts', error: null } });
    expect(screen.getByText('Reading a.ts…')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(controls.onStop).toHaveBeenCalled();
    fireEvent.change(screen.getByPlaceholderText('Message Claude…'), { target: { value: 'and PDF?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(onReply).toHaveBeenCalledWith('and PDF?');
  });

  it('shows a failure with a way to try again', () => {
    const { controls } = show({}, { state: { task: 't1', status: 'error', detail: null, error: 'Not logged in' } });
    expect(screen.getByText(/Not logged in/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(controls.onRetry).toHaveBeenCalled();
  });

  it('is a note while a worker has the card, or when direct answers are off', () => {
    show({ column: 'in-progress' });
    expect(screen.getByPlaceholderText('Leave a note for Claude…')).toBeTruthy();
    cleanup();
    show({}, { direct: false });
    expect(screen.getByPlaceholderText('Leave a note for Claude…')).toBeTruthy();
  });

  it('warns when the started card has nobody to work it', () => {
    show({ column: 'implement' }, { unattended: true });
    expect(screen.getByText(/main session is switched off/)).toBeTruthy();
    cleanup();
    show({ column: 'implement', worker: 'fe' }, { unattended: true });
    expect(screen.getByText(/waits for the worker fe/)).toBeTruthy();
  });
});

it('knows when a queued card has nobody to work it', () => {
  const queued = normalizeTask({ id: 'a', column: 'implement' }, 'a');
  const gone = { waiting: 0, lastSeen: null };
  expect(nobodyToWork(queued, [], gone, [queued])).toBe(true);
  expect(nobodyToWork(queued, [], { waiting: 1, lastSeen: null }, [queued])).toBe(false);
  expect(nobodyToWork(queued, [], gone, [queued, normalizeTask({ id: 'b', column: 'in-progress' }, 'b')])).toBe(false);
  expect(nobodyToWork({ ...queued, folder: 'f' }, [{ id: 'f', ownSession: true } as any], gone, [queued])).toBe(false);
  expect(nobodyToWork({ ...queued, column: 'backlog' }, [], gone, [queued])).toBe(false);
});

describe('chat beside a plan or result', () => {
  const wide = (matches: boolean) =>
    vi.stubGlobal('matchMedia', () => ({ matches, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  const talk = { messages: [{ id: 'm1', at, role: 'user', text: 'CSV?' }], plan: '# The plan', result: 'The result' };
  const tab = (name: RegExp) => fireEvent.click(screen.getAllByRole('button', { name })[0]);
  const box = () => screen.queryByPlaceholderText('Message Claude…') as HTMLTextAreaElement | null;

  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('is open beside the drawer on a wide screen, and keeps the draft across tabs', () => {
    wide(true);
    const { onReply } = show(talk);
    tab(/^Plan$/);
    expect(screen.getByText('The plan')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Chat' }).closest('aside')).toBeNull();
    fireEvent.change(box()!, { target: { value: 'step 2 is wrong' } });
    tab(/^Result$/);
    expect(screen.getByText('The result')).toBeTruthy();
    expect(box()!.value).toBe('step 2 is wrong');
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(onReply).toHaveBeenCalledWith('step 2 is wrong');
    tab(/^Description$/);
    expect(box()).toBeNull();
  });

  it('starts closed under the text on a narrow screen, and remembers being opened', () => {
    wide(false);
    show(talk);
    tab(/^Plan$/);
    expect(box()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Open chat/ }));
    expect(box()).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Chat' }).closest('aside')).toBeTruthy();
    expect(localStorage.getItem('pk:side-chat')).toBe('open');
  });

  it('says on the button that Claude is answering or waiting for you', () => {
    wide(false);
    show({ ...talk, messages: [offer] });
    tab(/^Plan/);
    expect(screen.getByRole('button', { name: 'Open chat: Claude is waiting for you' }).textContent).toBe('Chat1');
    cleanup();
    show(talk, { state: { task: 't1', status: 'thinking', detail: null, error: null } });
    tab(/^Plan/);
    expect(screen.getByRole('button', { name: 'Open chat: Claude is answering' })).toBeTruthy();
  });

  it('can be hidden beside the drawer, and stays away without a plan', () => {
    wide(true);
    show(talk);
    tab(/^Plan$/);
    fireEvent.click(screen.getByRole('button', { name: 'Hide chat' }));
    expect(box()).toBeNull();
    // it sits with the card's other buttons, where it covers no text
    expect(screen.getByRole('button', { name: /^Open chat/ }).closest('aside header')).toBeTruthy();
    cleanup();
    localStorage.clear();
    show({ messages: [] });
    tab(/^Plan$/);
    expect(screen.queryByRole('region', { name: 'Chat' })).toBeNull();
  });
});
