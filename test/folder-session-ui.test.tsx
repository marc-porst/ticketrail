import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CardDetail } from '../web/src/components/CardDetail.tsx';
import { FoldersModal } from '../web/src/components/FoldersModal.tsx';
import { describeIndicator } from '../web/src/lib/workers.ts';
import type { Folder } from '../src/core/folder.ts';
import { normalizeTask } from '../src/core/task.ts';

afterEach(cleanup);

const folder = (over: Partial<Folder> = {}): Folder => ({
  id: 'd_a',
  name: 'A',
  color: 'sky',
  order: 'n',
  createdAt: '',
  ownSession: false,
  sessionId: null,
  freshSession: false,
  model: null,
  permissionMode: 'default',
  rules: { allow: [], ask: [], deny: [] },
  sessionRules: [],
  ...over,
});

const noop = () => Promise.resolve();

describe('FoldersModal: own session', () => {
  it('creates a folder with its own session when the box is ticked', async () => {
    const onCreate = vi.fn(() => Promise.resolve());
    render(<FoldersModal folders={[]} tasks={[]} onClose={() => {}} onCreate={onCreate} onUpdate={noop} onDelete={noop} />);
    fireEvent.change(screen.getByLabelText('New folder name'), { target: { value: 'Backend' } });
    fireEvent.click(screen.getByLabelText('Run folder with own session'));
    fireEvent.click(screen.getByText('Add folder'));
    expect(onCreate).toHaveBeenCalledWith('Backend', { ownSession: true });
  });

  it('switches the flag on an existing folder and shows what its session is doing', () => {
    const onUpdate = vi.fn(() => Promise.resolve());
    const { rerender } = render(
      <FoldersModal folders={[folder()]} tasks={[]} onClose={() => {}} onCreate={noop} onUpdate={onUpdate} onDelete={noop} />,
    );
    fireEvent.click(screen.getByLabelText('Run A with own session'));
    expect(onUpdate).toHaveBeenCalledWith('d_a', { ownSession: true });

    const onStop = vi.fn(() => Promise.resolve());
    rerender(
      <FoldersModal
        folders={[folder({ ownSession: true, sessionId: '0f8fad5b-d9cb-469f-a165-70867728950e' })]}
        tasks={[{ id: 't', number: 7, folder: 'd_a', column: 'in-progress' } as any]}
        sessions={[{ folder: 'd_a', status: 'running', pid: 1, since: null, lastError: null }]}
        onClose={() => {}}
        onCreate={noop}
        onUpdate={onUpdate}
        onDelete={noop}
        onStopSession={onStop}
      />,
    );
    expect(screen.getByText('working on #7')).toBeTruthy();
    fireEvent.click(screen.getByText('Stop'));
    expect(onStop).toHaveBeenCalledWith('d_a');
    fireEvent.click(screen.getByText('Reset session'));
    fireEvent.click(screen.getByText('Reset'));
    expect(onUpdate).toHaveBeenCalledWith('d_a', { resetSession: true });
  });

  it('shows the error a session stopped with', () => {
    render(
      <FoldersModal
        folders={[folder({ ownSession: true })]}
        tasks={[]}
        sessions={[{ folder: 'd_a', status: 'error', pid: null, since: null, lastError: 'Claude Code was not found.' }]}
        onClose={() => {}}
        onCreate={noop}
        onUpdate={noop}
        onDelete={noop}
      />,
    );
    expect(screen.getByText('Claude Code was not found.')).toBeTruthy();
  });
});

describe('own session in the card', () => {
  function card(inFolder: string | null, over: Partial<Parameters<typeof CardDetail>[0]> = {}) {
    const task = normalizeTask({ id: 't_a', number: 1, title: 'card', folder: inFolder }, 't_a');
    const props = {
      onPatch: vi.fn(),
      onClose: vi.fn(),
      onUpdateFolder: vi.fn(),
      onCreateFolder: vi.fn(async (name: string) => folder({ id: 'd_new', name }) as Folder | null),
      ...over,
    };
    render(
      <CardDetail
        task={task}
        projectId="p"
        onReply={() => {}}
        onDelete={() => {}}
        onUpload={async () => {}}
        onRemoveAttachment={() => {}}
        onDerive={() => {}}
        labelSuggestions={[]}
        allTasks={[task]}
        onOpenCard={() => {}}
        folders={[folder()]}
        {...props}
      />,
    );
    return props;
  }
  const startNaming = (name: string) => {
    fireEvent.change(screen.getByLabelText('Folder'), { target: { value: '__new' } });
    const input = screen.getByLabelText('New folder name');
    fireEvent.change(input, { target: { value: name } });
    return input;
  };

  it('creates the folder with the box ticked, once, and files the card in it', async () => {
    const { onCreateFolder, onPatch } = card(null);
    const input = startNaming('Backend');
    const box = screen.getByLabelText('Own session');
    // the click must not take the focus from the name (false: default prevented)
    expect(fireEvent.mouseDown(box)).toBe(false);
    fireEvent.blur(input, { relatedTarget: box });
    fireEvent.click(box);
    expect(onCreateFolder).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Add'));
    fireEvent.blur(input);
    await waitFor(() => expect(onPatch).toHaveBeenCalledWith({ folder: 'd_new' }));
    expect(onCreateFolder).toHaveBeenCalledTimes(1);
    expect(onCreateFolder).toHaveBeenCalledWith('Backend', { ownSession: true });
  });

  it('creates an ordinary folder on Enter or on leaving the box, and nothing on Escape', async () => {
    const { onCreateFolder, onPatch, onClose } = card(null);
    fireEvent.keyDown(startNaming('X'), { key: 'Escape' });
    expect(screen.queryByLabelText('New folder name')).toBeNull();
    expect(onCreateFolder).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(startNaming('Y'), { key: 'Enter' });
    await waitFor(() => expect(onPatch).toHaveBeenCalledTimes(1));
    expect(onCreateFolder).toHaveBeenLastCalledWith('Y', { ownSession: false });
    fireEvent.blur(startNaming('Z'));
    await waitFor(() => expect(onPatch).toHaveBeenCalledTimes(2));
    expect(onCreateFolder).toHaveBeenLastCalledWith('Z', { ownSession: false });
  });

  it('keeps the name and the tick when the folder is refused', async () => {
    const onCreateFolder = vi.fn(async () => null);
    const { onPatch } = card(null, { onCreateFolder });
    startNaming('A');
    fireEvent.click(screen.getByLabelText('Own session'));
    fireEvent.click(screen.getByText('Add'));
    await waitFor(() => expect(onCreateFolder).toHaveBeenCalledTimes(1));
    expect((screen.getByLabelText('New folder name') as HTMLInputElement).value).toBe('A');
    expect((screen.getByLabelText('Own session') as HTMLInputElement).checked).toBe(true);
    expect(onPatch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Add'));
    await waitFor(() => expect(onCreateFolder).toHaveBeenCalledTimes(2));
  });

  it("switches the card's folder, and has no box for a card without one", () => {
    card(null);
    expect(screen.queryByLabelText('Own session')).toBeNull();
    cleanup();
    const { onUpdateFolder } = card('d_a');
    fireEvent.click(screen.getByLabelText('Own session'));
    expect(onUpdateFolder).toHaveBeenCalledWith('d_a', { ownSession: true });
    cleanup();
    card('d_a', { folders: [folder({ ownSession: true })] });
    expect((screen.getByLabelText('Own session') as HTMLInputElement).checked).toBe(true);
  });
});

describe('header indicator with folder sessions', () => {
  it('counts a running folder session as working, and idle ones as on duty', () => {
    const task = { id: 't', number: 3, column: 'in-progress', claimedBy: 'folder-a' } as any;
    const running = { waiting: 0, lastSeen: null, folderSessions: [{ folder: 'd', status: 'running' as const, pid: 1, since: null, lastError: null }] };
    expect(describeIndicator('live' as any, running, [task]).label).toBe('working');
    const idle = { waiting: 0, lastSeen: null, folderSessions: [{ folder: 'd', status: 'idle' as const, pid: null, since: null, lastError: null }] };
    expect(describeIndicator('live' as any, idle, []).label).toBe('folder sessions');
    expect(describeIndicator('live' as any, { waiting: 0, lastSeen: null }, []).label).toBe('no worker');
  });
});
