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

function show(memory: object, more: object = {}, props: object = {}) {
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
    updateFolder: vi.fn(async () => folder),
    appendContext: vi.fn(async (_s: string, name: string) => ({ name })),
    ...more,
  };
  const on = { onClose: vi.fn(), onOpenCard: vi.fn(), onOpenContext: vi.fn() };
  render(<FolderMemory api={api as any} folder={folder} {...on} {...props} />);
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
    fireEvent.click(await screen.findByLabelText('Save the summary as context file'));
    expect(api.createContext).not.toHaveBeenCalled();
    await create();
    await waitFor(() => expect(onOpenContext).toHaveBeenCalledWith('memory-2.md', 'd_a'));
    expect(api.createContext).toHaveBeenCalledWith('d_a', 'memory-2.md', '## Tea\n');
  });

  it('says above and below the text that a summary is out of date, and only then', async () => {
    show({ summary: { text: 'Tea', at: new Date().toISOString(), stale: true } });
    const [above, below, ...more] = await screen.findAllByText(/Out of date/);
    const text = screen.getByText('Tea');
    expect(above.compareDocumentPosition(text) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(text.compareDocumentPosition(below) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(more).toEqual([]);
    cleanup();
    show({ summary: { text: 'Tea', at: new Date().toISOString(), stale: false } });
    await screen.findByText('Tea');
    expect(screen.queryByText(/Out of date/)).toBeNull();
  });

  it('shows the project files only when there are some', async () => {
    show({ files: [{ name: 'MEMORY.md', text: 'note', cut: false }] });
    fireEvent.click(await screen.findByText('Project memory · 1'));
    expect(screen.getByText(/count for the whole project/)).toBeTruthy();
  });
});

const enabled = async (name: string) => {
  const button = await screen.findByRole('button', { name });
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
  return button;
};
const create = async () => fireEvent.click(await enabled('Create file'));
const textarea = () => screen.getByLabelText('Text to save') as HTMLTextAreaElement;
const file = (name: string, more: object = {}) => ({ name, mode: 'always', tokens: 100, readonly: false, ...more });
const summary = { text: '## Tea', at: new Date().toISOString(), stale: false };

describe('saving what it remembers to a file', () => {
  it('shows the text first, to be edited, and saves it for the whole project', async () => {
    const { api, onOpenContext } = show({ summary });
    fireEvent.click(await screen.findByLabelText('Save the summary as context file'));
    expect(textarea().value).toBe('## Tea');
    expect(screen.getByText('About 2 tokens')).toBeTruthy();
    expect(screen.getByText(/every card in A/)).toBeTruthy();
    fireEvent.change(textarea(), { target: { value: 'x'.repeat(24_000) } });
    expect(screen.getByText(/About 6,000 tokens.*a lot to send along/)).toBeTruthy();
    fireEvent.change(textarea(), { target: { value: 'Green tea' } });
    fireEvent.click(screen.getByText('Whole project'));
    expect(screen.getByText(/every card of the project/)).toBeTruthy();
    await create();
    await waitFor(() => expect(onOpenContext).toHaveBeenCalledWith('memory.md', 'project'));
    expect(api.createContext).toHaveBeenCalledWith('project', 'memory.md', 'Green tea\n');
    expect(api.summarizeMemory).not.toHaveBeenCalled();
  });

  it('appends to a file that is there, but not to a linked one', async () => {
    const context = vi.fn(async () => ({ project: [], folders: { d_a: [file('notes.md'), file('link.md', { readonly: true })] } }));
    const { api, onOpenContext } = show({ summary }, { context });
    fireEvent.click(await screen.findByLabelText('Save the summary as context file'));
    await screen.findByText('Append to notes.md');
    expect(screen.queryByText('Append to link.md')).toBeNull();
    fireEvent.change(screen.getByLabelText('Save to'), { target: { value: 'notes.md' } });
    expect(screen.getByText(/about 102 tokens with this text/)).toBeTruthy();
    fireEvent.click(await enabled('Append'));
    await waitFor(() => expect(onOpenContext).toHaveBeenCalledWith('notes.md', 'd_a'));
    expect(api.appendContext).toHaveBeenCalledWith('d_a', 'notes.md', '## Tea\n');
    expect(api.createContext).not.toHaveBeenCalled();
  });

  it('never writes over a file, and keeps the text when saving fails', async () => {
    const createContext = vi.fn(async () => Promise.reject(new Error('There is already a file')));
    const { onOpenContext } = show({ summary }, { createContext });
    fireEvent.click(await screen.findByLabelText('Save the summary as context file'));
    await enabled('Create file');
    fireEvent.change(screen.getByLabelText(/^File name/), { target: { value: 'MEMORY' } });
    expect(screen.getByText(/already there/)).toBeTruthy();
    expect((screen.getByText('Create file') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/^File name/), { target: { value: '../x' } });
    expect((screen.getByText('Create file') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/^File name/), { target: { value: 'tea' } });
    fireEvent.change(textarea(), { target: { value: 'edited' } });
    await create();
    expect((await screen.findByRole('alert')).textContent).toContain('already a file');
    expect(textarea().value).toBe('edited');
    expect(onOpenContext).not.toHaveBeenCalled();
  });

  it('reads one run to its start, with or without its steps', async () => {
    const folderMemoryRun = vi.fn(async (_f: string, _r: string, before: number | null) =>
      before === null
        ? { entries: [{ id: '9:0', at: '', kind: 'tool', tool: 'Bash', summary: 'npm test' }, { id: '9:1', at: '', kind: 'result', output: 'LOUD' }, { id: '9:2', at: '', kind: 'text', text: 'the end' }], before: 9 }
        : { entries: [{ id: '1:0', at: '', kind: 'text', text: 'the start' }], before: null },
    );
    show({ runs: [run('5', 'Card'), run('4', 'Other')] }, { folderMemoryRun });
    fireEvent.click(await screen.findByText('History · 2'));
    fireEvent.click(screen.getByLabelText('Save #1 Card as context file'));
    await screen.findByLabelText('Text to save');
    expect(textarea().value).toBe('## #1 Card\n\nImplement\n\nthe start\n\nthe end');
    fireEvent.click(screen.getByText('Messages and steps'));
    expect(textarea().value).toBe('## #1 Card\n\nImplement\n\nthe start\n\n- Bash: npm test\n\nthe end');
    expect(folderMemoryRun.mock.calls.every((c) => c[1] === '5')).toBe(true);
    await waitFor(() => expect((screen.getByLabelText(/^File name/) as HTMLInputElement).value).toBe('card-1.md'));
  });

  it('takes the whole history, or only its cards', async () => {
    show({ runs: [run('5', 'Card'), run('4', 'Other')] });
    fireEvent.click(await screen.findByText('History · 2'));
    fireEvent.click(screen.getByLabelText('Save the whole history as context file'));
    await screen.findByLabelText('Text to save');
    expect(textarea().value).toMatch(/#1 Card[\s\S]*the start[\s\S]*the end[\s\S]*#1 Other[\s\S]*the end$/);
    fireEvent.click(screen.getByText('List of cards'));
    expect(textarea().value).toBe('- #1 Card (Implement)\n- #1 Other (Implement)');
  });

  it('takes the other sections, and a single project file', async () => {
    show({
      runs: [run('3', 'New'), run('2', 'Old', false)],
      compact: { at: null, text: 'COMPACTED' },
      files: [{ name: 'a.md', text: 'AAA', cut: false }, { name: 'b.md', text: 'BBB', cut: true }],
    });
    const take = (label: string) => {
      fireEvent.click(screen.getByLabelText(label));
      const { value } = textarea();
      fireEvent.click(screen.getByText('Cancel'));
      expect(screen.queryByLabelText('Text to save')).toBeNull();
      return value;
    };
    await screen.findByText('Project memory · 2');
    expect(take('Save the list of cards as context file')).toBe('## Cards\n\n- #1 New (Implement)');
    expect(take("Save Claude Code's summary as context file")).toBe('COMPACTED');
    fireEvent.click(screen.getByText('Project memory · 2'));
    expect(take('Save the whole project memory as context file')).toBe('## a.md\n\nAAA\n\n## b.md\n\nBBB');
    expect(take('Save a.md as context file')).toBe('AAA');
    fireEvent.click(screen.getByLabelText('Save b.md as context file'));
    expect(screen.getByText(/Only the part shown here/)).toBeTruthy();
  });

  it('takes selected text from any section', async () => {
    show({ files: [{ name: 'a.md', text: 'only this', cut: false }] });
    fireEvent.click(await screen.findByText('Project memory · 1'));
    expect(screen.queryByText('Save selection as context file')).toBeNull();
    document.getSelection()!.selectAllChildren(screen.getByText('only this'));
    fireEvent(document, new Event('selectionchange'));
    fireEvent.click(await screen.findByText('Save selection as context file'));
    expect(textarea().value).toBe('only this');
  });

  const held = { folder: { ...folder, sessionId: 's1' } };

  it('offers the reset only where there is a session, and not ticked', async () => {
    const first = show({ summary });
    fireEvent.click(await screen.findByLabelText('Save the summary as context file'));
    expect(screen.queryByRole('checkbox')).toBeNull();
    cleanup();
    const { api, onOpenContext } = { ...first, ...show({ summary }, {}, held) };
    fireEvent.click(await screen.findByLabelText('Save the summary as context file'));
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false);
    await create();
    await waitFor(() => expect(onOpenContext).toHaveBeenCalled());
    expect(api.updateFolder).not.toHaveBeenCalled();
  });

  it('resets the session once the text is saved, and says what goes', async () => {
    const { api, onOpenContext } = show({ summary }, {}, { ...held, session: { folder: 'd_a', status: 'running' } });
    fireEvent.click(await screen.findByLabelText('Save the summary as context file'));
    fireEvent.click(screen.getByRole('checkbox'));
    expect(screen.getByText(/forgets everything.*first card.*working right now/)).toBeTruthy();
    fireEvent.click(await enabled('Create file and reset'));
    await waitFor(() => expect(onOpenContext).toHaveBeenCalledWith('memory-2.md', 'd_a'));
    expect(api.updateFolder).toHaveBeenCalledWith('d_a', { resetSession: true });
    expect(api.createContext.mock.invocationCallOrder[0]).toBeLessThan(api.updateFolder.mock.invocationCallOrder[0]);
  });

  it('does not reset when saving fails', async () => {
    const { api } = show({ summary }, { createContext: vi.fn(async () => Promise.reject(new Error('disk full'))) }, held);
    fireEvent.click(await screen.findByLabelText('Save the summary as context file'));
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(await enabled('Create file and reset'));
    expect((await screen.findByRole('alert')).textContent).toBe('disk full');
    expect(api.updateFolder).not.toHaveBeenCalled();
  });

  it('does not save twice when only the reset failed', async () => {
    const updateFolder = vi.fn(async () => folder).mockRejectedValueOnce(new Error('offline'));
    const { api, onOpenContext } = show({ summary }, { updateFolder }, held);
    fireEvent.click(await screen.findByLabelText('Save the summary as context file'));
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(await enabled('Create file and reset'));
    expect((await screen.findByRole('alert')).textContent).toMatch(/Saved in memory-2.md.*offline/);
    expect(onOpenContext).not.toHaveBeenCalled();
    fireEvent.click(await enabled('Try the reset again'));
    await waitFor(() => expect(onOpenContext).toHaveBeenCalledWith('memory-2.md', 'd_a'));
    expect(updateFolder).toHaveBeenCalledTimes(2);
    expect(api.createContext).toHaveBeenCalledTimes(1);
  });

  it('closes on Escape by itself, and asks before edits are lost', async () => {
    const { onClose } = show({ summary });
    fireEvent.click(await screen.findByLabelText('Save the summary as context file'));
    fireEvent.change(textarea(), { target: { value: 'edited' } });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(textarea().value).toBe('edited');
    fireEvent.click(screen.getByText('Discard'));
    expect(screen.queryByLabelText('Text to save')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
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
