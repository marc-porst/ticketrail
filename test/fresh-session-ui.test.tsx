import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAIN_SESSION, normalizeFolders, normalizeMain } from '../src/core/folder.ts';
import { normalizeTask } from '../src/core/task.ts';
import { FolderMemory } from '../web/src/components/FolderMemory.tsx';
import { FoldersModal } from '../web/src/components/FoldersModal.tsx';
import { SessionsModal } from '../web/src/components/SessionsModal.tsx';
import { folderRows } from '../web/src/lib/sessions.ts';

afterEach(cleanup);

const SESSION = 'aaaaaaaa-0000-4000-8000-000000000001';
const folder = (extra: object = {}) => normalizeFolders([{ id: 'd_a', name: 'Recipes', ownSession: true, ...extra }])[0];
const idle = (id: string) => ({ folder: id, status: 'idle' as const, pid: null, since: null, lastError: null });
const running = (id: string) => ({ ...idle(id), status: 'running' as const });
const memory = (extra: object = {}) => ({ status: 'none', lastActivity: null, tokens: null, compact: null, runs: [], files: [], summary: null, job: { running: false, error: null }, ...extra });
const done = normalizeTask({ id: 't_1', number: 1, title: 'One', column: 'done', folder: 'd_a', claimedBy: 'folder-recipes', startedAt: '2026-01-01T10:00:00.000Z', model: 'claude-haiku-5-5' }, 't_1');
const NAME = 'Reset the session of Recipes after each card';

function folders(f = folder(), session: ReturnType<typeof idle> | ReturnType<typeof running> = idle('d_a')) {
  const onUpdate = vi.fn(async () => ({}));
  const nothing = async () => {};
  render(<FoldersModal folders={[f]} tasks={[]} sessions={[session]} onClose={() => {}} onCreate={nothing} onUpdate={onUpdate} onDelete={nothing} />);
  return onUpdate;
}

describe('Reset session after each card, in the folder menu', () => {
  it('is off, says what it does, and can be ticked', () => {
    const onUpdate = folders();
    const box = screen.getByLabelText(NAME) as HTMLInputElement;
    expect(box.checked).toBe(false);
    expect(screen.getByText(/Uses fewer tokens, but Claude does not remember earlier cards/)).toBeTruthy();
    fireEvent.click(box);
    expect(onUpdate).toHaveBeenCalledWith('d_a', { freshSession: true });
  });

  it('is only there for a folder with its own session', () => {
    folders(folder({ ownSession: false }));
    expect(screen.queryByLabelText(NAME)).toBeNull();
  });

  it('says when it takes effect, and that a memory is about to go', () => {
    folders(folder({ freshSession: true, sessionId: SESSION }));
    expect(screen.getByText(/What this session remembers now is gone then/)).toBeTruthy();
    cleanup();
    folders(folder({ freshSession: true, sessionId: SESSION }), running('d_a'));
    expect(screen.getByText(/card in work is finished first/)).toBeTruthy();
    expect(screen.queryByText(/is gone then/)).toBeNull();
  });
});

describe('and in the Sessions view', () => {
  const show = (f = folder(), main = normalizeMain({})) => {
    const onUpdateFolder = vi.fn(async () => ({}) as unknown);
    render(
      <SessionsModal
        projectId="p" tasks={[done]} folders={[f]} main={main} sessions={[idle(MAIN_SESSION), idle('d_a')]}
        api={{ folderMemory: vi.fn(async () => memory()) } as any}
        renderCard={() => null} onClose={vi.fn()} onOpenFolders={vi.fn()} onLink={() => null} onUnlink={vi.fn()} onUpdateFolder={onUpdateFolder}
      />,
    );
    return onUpdateFolder;
  };

  it('can be ticked for the main session and for a folder, also before it ever ran', () => {
    const update = show();
    fireEvent.click(screen.getByLabelText('Reset the main session after each card'));
    expect(update).toHaveBeenCalledWith(MAIN_SESSION, { freshSession: true });
    fireEvent.click(screen.getByLabelText(NAME));
    expect(update).toHaveBeenCalledWith('d_a', { freshSession: true });
  });

  it('shows a session between two cards as idle and fresh, not as never started', async () => {
    const f = folder({ freshSession: true });
    expect(folderRows([done], [f], [idle('d_a')])[0]).toMatchObject({ state: 'idle', model: 'Haiku 5.5' });
    show(f);
    const panel = within(screen.getByRole('region', { name: 'Session of Recipes' }));
    expect(panel.getByText('Starts fresh for each card')).toBeTruthy();
    expect(panel.getByText('idle')).toBeTruthy();
    expect(panel.getByText(/starts by itself, in a new session/)).toBeTruthy();
    expect(await panel.findByText(/reset after each card, so nothing is remembered/)).toBeTruthy();
    expect(screen.queryByText(/Own session is on, it starts with the first card/)).toBeNull();
  });
});

describe('and in its memory', () => {
  const show = (extra: object) =>
    render(<FolderMemory api={{ folderMemory: vi.fn(async () => memory(extra)) } as any} folder={folder({ freshSession: true })} onClose={vi.fn()} onOpenCard={vi.fn()} onOpenContext={vi.fn()} />);

  it('explains why it is empty, and while a card is worked that it will be', async () => {
    show({});
    expect(await screen.findByText(/reset after each card, so nothing is remembered between cards/)).toBeTruthy();
    cleanup();
    show({ status: 'ready' });
    expect(await screen.findByText(/Save what you want to keep as a context file/)).toBeTruthy();
  });
});
