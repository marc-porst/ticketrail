import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ContextModal } from '../web/src/components/ContextModal.tsx';
import { FoldersModal } from '../web/src/components/FoldersModal.tsx';
import { editMarkdown, type MarkdownAction } from '../web/src/lib/markdownEdit.ts';
import { normalizeFolders } from '../src/core/folder.ts';
import type { ContextDoc } from '../src/core/context-rules.ts';

afterEach(cleanup);

/** Apply an edit to text whose selection is marked with [ and ]. */
function edit(action: MarkdownAction, marked: string): string {
  const start = marked.indexOf('[');
  const end = marked.indexOf(']') - 1;
  const value = marked.replace('[', '').replace(']', '');
  const e = editMarkdown(action, value, start, end);
  const after = value.slice(0, e.from) + e.insert + value.slice(e.to);
  return `${after.slice(0, e.start)}<${after.slice(e.start, e.end)}>${after.slice(e.end)}`;
}

describe('the formatting buttons', () => {
  it('wraps and unwraps bold and code', () => {
    expect(edit('bold', 'a [b] c')).toBe('a **<b>** c');
    expect(edit('bold', 'a **[b]** c')).toBe('a <b> c');
    expect(edit('bold', 'a [**b**] c')).toBe('a <b> c');
    expect(edit('bold', '[]')).toBe('**<bold text>**');
    expect(edit('code', 'run [npm test]')).toBe('run `<npm test>`');
    expect(edit('code', 'x\n[a\nb]\ny')).toBe('x\n```\n<a\nb>\n```\ny');
  });

  it('works on whole lines for headings and lists', () => {
    expect(edit('heading', 'x\nTi[]tle')).toBe('x\n# Title<>');
    expect(edit('heading', '# Ti[]tle')).toBe('## Title<>');
    expect(edit('heading', '### Ti[]tle')).toBe('Title<>');
    expect(edit('list', 'o[ne\n\ntw]o')).toBe('<- one\n\n- two>');
    expect(edit('list', '[- one\n- two]')).toBe('<one\ntwo>');
    expect(edit('list', '[]')).toBe('- <>');
  });

  it('selects the part of a link that is missing', () => {
    expect(edit('link', 'see [docs]')).toBe('see [docs](<https://>)');
    const url = editMarkdown('link', 'https://a.b', 0, 11);
    expect(url.insert).toBe('[text](https://a.b)');
    expect(url.insert.slice(url.start, url.end)).toBe('text');
  });
});

const [folderA] = normalizeFolders([{ id: 'd_a', name: 'A' }]);

function fakeApi(files: ContextDoc[]) {
  const find = (scope: string, name: string) => files.find((f) => f.scope === scope && f.name === name)!;
  const api = {
    context: vi.fn(async () => ({
      project: files.filter((f) => f.scope === 'project'),
      folders: { d_a: files.filter((f) => f.scope === 'd_a') },
    })),
    contextFile: vi.fn(async (scope: string, name: string) => ({ ...find(scope, name) })),
    createContext: vi.fn(async (scope: string, name: string, raw: string) => {
      const made = file(scope, name, raw);
      files.push(made);
      return made;
    }),
    saveContext: vi.fn(async (scope: string, name: string, raw: string) => Object.assign(find(scope, name), { raw, version: `${raw.length}` })),
    changeContext: vi.fn(async (scope: string, name: string, changes: object) => ({ ...Object.assign(find(scope, name), changes) })),
    deleteContext: vi.fn(async (scope: string, name: string) => {
      files.splice(files.indexOf(find(scope, name)), 1);
      return { removed: name };
    }),
  };
  return api;
}

const file = (scope: string, name: string, raw: string): ContextDoc => ({
  scope,
  name,
  path: `x/${scope}/${name}`,
  mode: 'always',
  builtIn: scope === 'project' && name === 'CLAUDE.md',
  readonly: false,
  about: '',
  tokens: 10,
  lines: 1,
  updatedAt: '',
  raw,
  version: 'v1',
});

function show(files: ContextDoc[], scope?: string) {
  const api = fakeApi(files);
  const onClose = vi.fn();
  render(<ContextModal api={api as any} folders={[folderA]} initialScope={scope} onClose={onClose} />);
  return { api, onClose };
}

const editor = (name: string) => screen.findByLabelText(`Contents of ${name}`) as Promise<HTMLTextAreaElement>;

describe('the context view', () => {
  it('opens the first file of the folder it came from, with a preview', async () => {
    show([file('project', 'CLAUDE.md', 'root'), file('d_a', 'a.md', '# Hello')], 'd_a');
    expect((await editor('a.md')).value).toBe('# Hello');
    expect(within(screen.getByLabelText('Preview')).getByRole('heading', { name: 'Hello' })).toBeTruthy();
    expect(screen.getByText(/give the folder its own session/)).toBeTruthy();
  });

  it('formats with a button and saves with Cmd+S', async () => {
    const { api } = show([file('project', 'a.md', 'word')]);
    const area = await editor('a.md');
    area.setSelectionRange(0, 4);
    fireEvent.click(screen.getByLabelText('Bold'));
    expect(area.value).toBe('**word**');
    expect(screen.getByText(/Unsaved changes/)).toBeTruthy();
    fireEvent.keyDown(window, { key: 's', metaKey: true });
    await waitFor(() => expect(api.saveContext).toHaveBeenCalledWith('project', 'a.md', '**word**', 'v1', false));
    await waitFor(() => expect(screen.queryByText(/Unsaved changes/)).toBeNull());
  });

  it('warns before unsaved text is lost', async () => {
    const { onClose, api } = show([file('project', 'a.md', 'one'), file('project', 'b.md', 'two')]);
    fireEvent.change(await editor('a.md'), { target: { value: 'changed' } });

    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);

    fireEvent.click(screen.getByLabelText('Close'));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Keep editing'));
    fireEvent.click(screen.getByText('b.md'));
    expect(api.contextFile).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText('Discard changes'));
    expect((await editor('b.md')).value).toBe('two');
  });

  it('offers reload or overwrite when the file changed on disk', async () => {
    const { api } = show([file('project', 'a.md', 'one')]);
    fireEvent.change(await editor('a.md'), { target: { value: 'mine' } });
    api.saveContext.mockRejectedValueOnce(Object.assign(new Error('changed'), { status: 409 }));
    fireEvent.click(screen.getByText('Save'));
    fireEvent.click(await screen.findByText('Overwrite'));
    await waitFor(() => expect(api.saveContext).toHaveBeenLastCalledWith('project', 'a.md', 'mine', 'v1', true));
  });

  it('creates, switches, renames and deletes, asking first', async () => {
    const { api } = show([], 'd_a');
    fireEvent.click(await screen.findByLabelText('New file for A').then((b) => waitFor(() => (expect((b as HTMLButtonElement).disabled).toBe(false), b))));
    fireEvent.change(screen.getByLabelText('File name'), { target: { value: '../x' } });
    expect((screen.getByText('Create file') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('File name'), { target: { value: 'a.md' } });
    fireEvent.click(screen.getByText('Create file'));
    await editor('a.md');
    expect(api.createContext).toHaveBeenCalledWith('d_a', 'a.md', '');

    fireEvent.change(screen.getByLabelText('When Claude gets this file'), { target: { value: 'off' } });
    await waitFor(() => expect(api.changeContext).toHaveBeenCalledWith('d_a', 'a.md', { mode: 'off' }));

    fireEvent.click(screen.getByText('Rename'));
    fireEvent.change(screen.getByLabelText('New file name'), { target: { value: 'b.md' } });
    fireEvent.click(screen.getByText('Rename file'));
    await editor('b.md');

    fireEvent.click(screen.getByText('Delete'));
    expect(api.deleteContext).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Delete file'));
    await waitFor(() => expect(api.deleteContext).toHaveBeenCalledWith('d_a', 'b.md'));
  });

  it('starts a file from a template, with a fitting name', async () => {
    const { api } = show([file('d_a', 'CLAUDE.md', 'there')], 'd_a');
    await editor('CLAUDE.md');
    fireEvent.click(screen.getByLabelText('New file for A'));
    const name = screen.getByLabelText('File name') as HTMLInputElement;
    expect(name.value).toBe('');
    expect(screen.queryByLabelText('Project guide')).toBeNull();
    fireEvent.click(screen.getByLabelText('Folder guide'));
    expect(name.value).toBe('folder-guide.md');
    fireEvent.click(screen.getByLabelText('Terms'));
    expect(name.value).toBe('terms.md');
    fireEvent.change(name, { target: { value: 'words.md' } });
    fireEvent.click(screen.getByLabelText('Decisions'));
    expect(name.value).toBe('words.md');
    fireEvent.click(screen.getByText('Create file'));

    const area = await editor('words.md');
    expect(api.createContext).toHaveBeenCalledWith('d_a', 'words.md', area.value);
    expect(area.value).toMatch(/^# Decisions\n<!-- Hint: /);
    const preview = screen.getByLabelText('Preview');
    expect(within(preview).getByRole('heading', { name: 'Ruled out' })).toBeTruthy();
    expect(preview.textContent).not.toContain('Hint');
    expect(screen.getByText(/Nothing is filled in yet/)).toBeTruthy();
    fireEvent.change(area, { target: { value: `${area.value}\n- languages` } });
    expect(screen.getByText(/headings left empty are not passed on/)).toBeTruthy();
  });

  it("does not rename or switch the project's CLAUDE.md", async () => {
    show([file('project', 'CLAUDE.md', 'root')]);
    await editor('CLAUDE.md');
    expect(screen.queryByText('Rename')).toBeNull();
    expect(screen.queryByLabelText('When Claude gets this file')).toBeNull();
  });
});

describe('the folder menu', () => {
  it('opens a folder\'s context, and says what deleting takes along', () => {
    const onOpenContext = vi.fn();
    const noop = () => Promise.resolve();
    render(
      <FoldersModal
        folders={[folderA]}
        tasks={[]}
        onClose={() => {}}
        onCreate={noop}
        onUpdate={noop}
        onDelete={noop}
        contextFiles={{ d_a: 2 }}
        onOpenContext={onOpenContext}
      />,
    );
    const button = screen.getByLabelText('Context of A');
    expect(button.textContent).toBe('Context · 2');
    fireEvent.click(button);
    expect(onOpenContext).toHaveBeenCalledWith('d_a');
    fireEvent.click(screen.getByText('Delete'));
    expect(screen.getByText(/Its 2 context files are deleted with it/)).toBeTruthy();
  });
});
