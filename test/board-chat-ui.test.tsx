import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { BoardChat } from '../web/src/components/BoardChat.tsx';
import { normalizeFolders } from '../src/core/folder.ts';
import { normalizeTask } from '../src/core/task.ts';
import type { BoardMessage } from '../src/core/board-chat.ts';

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(cleanup);

const at = '2026-12-22T10:00:00.000Z';
const idea = { title: 'Dark mode', description: 'Add it', type: 'feature' as const, created: null as string | null };

function show(messages: BoardMessage[], card: object = {}) {
  const on = {
    onDraft: vi.fn(),
    onSend: vi.fn(),
    onStop: vi.fn(),
    onRetry: vi.fn(),
    onCreate: vi.fn(() => Promise.resolve()),
    onAct: vi.fn(() => Promise.resolve()),
    onOpenCard: vi.fn(),
    onClear: vi.fn(),
    onClose: vi.fn(),
  };
  const task = normalizeTask({ id: 't9', number: 9, title: 'Dark mode', ...card }, 't9');
  render(<BoardChat space="p1" messages={messages} state={null} tasks={[task]} folders={normalizeFolders({ folders: [{ id: 'd1', name: 'Old', ownSession: true }, { id: 'd2', name: 'Eins' }] })} draft="What is open?" {...on} />);
  return on;
}

describe('board chat window', () => {
  it('sends on Enter and closes on Escape', () => {
    const on = show([]);
    const box = screen.getByPlaceholderText('Ask about the board…');
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(on.onSend).toHaveBeenCalledWith('What is open?');
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(on.onClose).toHaveBeenCalled();
  });

  it('creates a suggested card on a click, and links to it afterwards', async () => {
    const on = show([
      { id: 'm1', at, role: 'claude', text: 'Two ideas', cards: [idea, { ...idea, title: 'Night mode', created: 't9' }] },
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Create a card' }));
    expect(on.onCreate).toHaveBeenCalledWith('m1', 0);
    await waitFor(() => expect((screen.getByRole('button', { name: 'Create a card' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: /Open #9/ }));
    expect(on.onOpenCard).toHaveBeenCalledWith('t9');
  });

  it('links to what was done, explains what was not, and confirms a delete', async () => {
    const on = show([
      {
        id: 'm1', at, role: 'claude', text: 'On it.',
        actions: [
          { id: 'a1', at, state: 'done', text: 'Created #9 Dark mode in Backlog', card: 't9', created: true, after: { title: 'Dark mode' } },
          { id: 'a2', at, state: 'failed', text: 'Move #7 to Plan', reason: 'There is no card #7.' },
          { id: 'a3', at, state: 'confirm', text: 'Delete #9 Dark mode', card: 't9' },
        ],
      },
    ]);
    expect(screen.getByText('There is no card #7.')).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: 'Open' })[0]);
    expect(on.onOpenCard).toHaveBeenCalledWith('t9');
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(on.onAct).toHaveBeenCalledWith('m1', 'a1', 'undo');
    fireEvent.click(screen.getByRole('button', { name: 'Delete it' }));
    expect(on.onAct).toHaveBeenCalledWith('m1', 'a3', 'confirm');
    await waitFor(() => expect((screen.getByRole('button', { name: 'Keep it' }) as HTMLButtonElement).disabled).toBe(false));
  });

  it('says what deleting a folder leaves behind, and undoes a rename', () => {
    const on = show([
      {
        id: 'm1', at, role: 'claude', text: 'On it.',
        actions: [
          { id: 'a1', at, state: 'confirm', text: 'Delete folder Old', folder: 'd1' },
          { id: 'a2', at, state: 'done', text: 'Renamed folder 1 to Eins', folder: 'd2', renamed: { from: '1', to: 'Eins' } },
          { id: 'a3', at, state: 'done', text: 'Renamed folder X to Y', folder: 'd3', renamed: { from: 'X', to: 'Y' } },
        ],
      },
    ], { folder: 'd1', column: 'in-progress' });
    expect(screen.getByText(/Its card stays on the board, in no folder\. Claude still finishes #9, then the folder's own session ends\. This can't be undone\./)).toBeTruthy();
    expect(screen.getByText("Can't be undone: the folder is gone.")).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(on.onAct).toHaveBeenCalledWith('m1', 'a2', 'undo');
  });

  it('asks before it deletes the conversation', () => {
    const on = show([{ id: 'm1', at, role: 'user', text: 'Hi' }]);
    fireEvent.click(screen.getByRole('button', { name: 'Start over' }));
    expect(on.onClear).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Delete it' }));
    expect(on.onClear).toHaveBeenCalled();
  });
});
