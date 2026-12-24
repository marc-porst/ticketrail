import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FolderModel } from '../web/src/components/FolderModel.tsx';
import type { Folder } from '../src/core/folder.ts';

afterEach(cleanup);

const folder: Folder = {
  id: 'd_a', name: 'A', color: 'sky', order: 'n', createdAt: '', ownSession: true, sessionId: 's1', freshSession: false, model: null, permissionMode: 'default',
  rules: { allow: [], ask: [], deny: [] },
  sessionRules: [],
};
const select = () => screen.getByLabelText('Model for A') as HTMLSelectElement;

describe('the model in the folder menu', () => {
  it('starts on Default, saves an alias, and says when it counts', async () => {
    const onUpdate = vi.fn(() => Promise.resolve({}));
    render(<FolderModel folder={folder} tasks={[]} running onUpdate={onUpdate} />);
    expect(select().selectedOptions[0].textContent).toBe('Default (as set in Claude Code)');
    fireEvent.change(select(), { target: { value: 'sonnet' } });
    expect(onUpdate).toHaveBeenCalledWith({ model: 'sonnet' });
    const hint = (await screen.findByRole('status')).textContent;
    expect(hint).toContain('counts from the next one');
    expect(hint).toContain('reads the whole conversation once');
  });

  it('goes back to Default as null, and shows a name of its own', () => {
    const onUpdate = vi.fn(() => Promise.resolve({}));
    render(<FolderModel folder={{ ...folder, model: 'claude-opus-5-6' }} tasks={[]} running={false} onUpdate={onUpdate} />);
    expect(select().value).toBe('claude-opus-5-6');
    fireEvent.change(select(), { target: { value: '' } });
    expect(onUpdate).toHaveBeenCalledWith({ model: null });
  });

  it('takes another name, and keeps a refused one to correct', async () => {
    const onUpdate = vi.fn().mockResolvedValueOnce(null).mockResolvedValue({});
    render(<FolderModel folder={folder} tasks={[]} running={false} onUpdate={onUpdate} />);
    fireEvent.change(select(), { target: { value: 'other…' } });
    const field = screen.getByLabelText('Name of the model for A') as HTMLInputElement;
    fireEvent.change(field, { target: { value: 'a b' } });
    fireEvent.click(screen.getByText('Use'));
    expect(await screen.findByText('That is not a model name.')).toBeTruthy();
    expect(field.value).toBe('a b');
    fireEvent.change(field, { target: { value: ' claude-sonnet-5-6 ' } });
    fireEvent.click(screen.getByText('Use'));
    await waitFor(() => expect(screen.queryByLabelText('Name of the model for A')).toBeNull());
    expect(onUpdate).toHaveBeenLastCalledWith({ model: 'claude-sonnet-5-6' });
  });

  it('shows what really worked the latest card of this session', () => {
    const task = (model: string, startedAt: string, id: string) => ({ model, startedAt, session: { id } }) as any;
    const tasks = [task('claude-haiku-5-5', '2026-01-01', 's1'), task('claude-opus-5-6', '2026-01-02', 's1'), task('claude-sonnet-5-6', '2026-01-03', 'old')];
    render(<FolderModel folder={folder} tasks={tasks} running={false} onUpdate={() => Promise.resolve({})} />);
    expect(screen.getByText('Last used: Opus 5.6')).toBeTruthy();
  });
});
