import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DndContext } from '@dnd-kit/core';
import { FolderMemory } from '../web/src/components/FolderMemory.tsx';
import { FolderGroup } from '../web/src/components/FolderGroup.tsx';
import { FoldersModal } from '../web/src/components/FoldersModal.tsx';
import { normalizeFolders } from '../src/core/folder.ts';

afterEach(cleanup);

const [folder] = normalizeFolders([{ id: 'd_a', name: 'A', ownSession: true }]);
const run = (id: string, title: string, inMemory = true, exists = true) => ({
  id,
  card: { id: `t_${title}`, number: 1, title, exists },
  mode: 'implement',
  at: null,
  inMemory,
});
const base = { status: 'ready', lastActivity: null, tokens: 12_345, compact: null, runs: [], files: [], summary: null, job: { running: false, error: null } };

function show(memory: object, more: object = {}) {
  const api = {
    folderMemory: vi.fn(async () => ({ ...base, ...memory })),
    folderMemoryRun: vi.fn(async (_f: string, _r: string, before: number | null) =>
      before === null
        ? { entries: [{ id: '9:0', at: '', kind: 'text', text: 'the end' }], before: 9 }
        : { entries: [{ id: '1:0', at: '', kind: 'text', text: 'the start' }], before: null },
    ),
    summarizeMemory: vi.fn(async () => ({ running: true, error: null })),
    stopMemorySummary: vi.fn(async () => ({ stopped: true })),
    context: vi.fn(async () => ({ project: [], folders: { d_a: [{ name: 'Memory.md' }] } })),
    createContext: vi.fn(async (_s: string, name: string) => ({ name })),
    ...more,
  };
  const on = { onClose: vi.fn(), onOpenCard: vi.fn(), onOpenContext: vi.fn() };
  render(<FolderMemory api={api as any} folder={folder} {...on} />);
  return { api, ...on };
}

describe('the memory view', () => {
  it.each([
    ['off', /no session of its own/],
    ['none', /begins with the first card/],
    ['gone', /has removed this session/],
    ['foreign', /another project/],
  ])('explains an empty one: %s', async (status, text) => {
    show({ status });
    expect(await screen.findByText(text)).toBeTruthy();
    expect(screen.queryByText('Write a summary')).toBeNull();
  });

  it('sets apart what is known in full and through a summary only', async () => {
    const { onOpenCard } = show({ compact: { at: null, text: 'COMPACTED' }, runs: [run('3', 'New'), run('2', 'Dropped', false, false), run('1', 'New', false)] });
    expect(await screen.findByText(/12,345 tokens/)).toBeTruthy();
    expect(screen.getByLabelText('Cards in memory').textContent).toContain('New');
    const old = screen.getByLabelText("Claude Code's own summary").textContent;
    expect(old).toContain('COMPACTED');
    expect(old).toContain('Dropped (no longer on the board)');
    expect(old).not.toContain('New');
    fireEvent.click(screen.getByText('#1 New'));
    expect(onOpenCard).toHaveBeenCalledWith('t_New');
  });

  it('reads a run only when it is opened, and earlier parts on request', async () => {
    const { api } = show({ runs: [run('5', 'Card')] });
    fireEvent.click(await screen.findByText('History · 1'));
    expect(api.folderMemoryRun).not.toHaveBeenCalled();
    const details = screen.getByText('#1 Card').closest('details')!;
    details.open = true;
    fireEvent(details, new Event('toggle'));
    await screen.findByText('the end');
    fireEvent.click(screen.getByText('Load earlier'));
    const start = await screen.findByText('the start');
    expect(api.folderMemoryRun).toHaveBeenLastCalledWith('d_a', '5', 9);
    expect(start.compareDocumentPosition(screen.getByText('the end')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByText('Load earlier')).toBeNull();
  });

  it('writes a summary only on a click, with the cost next to it', async () => {
    const { api } = show({});
    const button = await screen.findByText('Write a summary');
    expect(screen.getByText(/15,000 tokens/)).toBeTruthy();
    expect(api.summarizeMemory).not.toHaveBeenCalled();
    api.folderMemory.mockResolvedValue({ ...base, job: { running: true, error: null } });
    fireEvent.click(button);
    fireEvent.click(await screen.findByText('Cancel'));
    await waitFor(() => expect(api.stopMemorySummary).toHaveBeenCalledWith('d_a'));
  });

  it('turns a summary into a new context file and opens it', async () => {
    const { api, onOpenContext } = show({ summary: { text: '## Tea', at: new Date().toISOString(), stale: true } });
    expect(await screen.findByText(/Out of date/)).toBeTruthy();
    fireEvent.click(screen.getByText('Save as context file'));
    await waitFor(() => expect(onOpenContext).toHaveBeenCalledWith('memory-2.md'));
    expect(api.createContext).toHaveBeenCalledWith('d_a', 'memory-2.md', '## Tea\n');
  });

  it('shows the project files only when there are some', async () => {
    show({ files: [{ name: 'MEMORY.md', text: 'note', cut: false }] });
    fireEvent.click(await screen.findByText('Project memory · 1'));
    expect(screen.getByText(/count for the whole project/)).toBeTruthy();
  });
});

describe('the ways in', () => {
  it('opens from the folder header without folding it, and from the folder menu', () => {
    const open = vi.fn();
    const toggle = vi.fn();
    render(
      <DndContext>
        <FolderGroup folder={folder} column="backlog" tasks={[]} collapsed={false} onToggle={toggle} onOpenMemory={open}>
          x
        </FolderGroup>
      </DndContext>,
    );
    fireEvent.click(screen.getByLabelText('Memory of A'));
    expect(open).toHaveBeenCalledWith('d_a');
    expect(toggle).not.toHaveBeenCalled();
    cleanup();

    const noop = async () => {};
    render(<FoldersModal folders={[folder]} tasks={[]} onClose={noop} onCreate={noop} onUpdate={noop} onDelete={noop} onOpenMemory={open} />);
    fireEvent.click(screen.getByLabelText('Memory of A'));
    expect(open).toHaveBeenCalledTimes(2);
  });
});
