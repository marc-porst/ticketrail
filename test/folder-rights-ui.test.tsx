import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FolderRights } from '../web/src/components/FolderRights.tsx';
import { QuestionOptions } from '../web/src/components/QuestionOptions.tsx';
import type { Folder } from '../src/core/folder.ts';

afterEach(cleanup);

const folder: Folder = {
  id: 'd_a', name: 'A', color: 'sky', order: 'n', createdAt: '', ownSession: true, sessionId: null, freshSession: false, model: null, permissionMode: 'default',
  rules: { allow: ['Bash(npm test *)'], ask: ['Bash(git push *)'], deny: [] },
  sessionRules: ['Bash(ls *)'],
};

describe('folder rights', () => {
  it('has switches for the common things', async () => {
    const onUpdate = vi.fn(() => Promise.resolve());
    render(<FolderRights folder={folder} running={false} onUpdate={onUpdate} />);
    fireEvent.click(screen.getByLabelText('Change files'));
    fireEvent.click(screen.getByLabelText('All Bash commands'));
    fireEvent.click(screen.getByLabelText('Web access'));
    await waitFor(() => expect(onUpdate).toHaveBeenCalledTimes(4));
    expect(onUpdate.mock.calls.map((c: any[]) => c[0])).toEqual([
      { permissionMode: 'acceptEdits' },
      { addRule: { list: 'allow', rule: 'Bash' } },
      { addRule: { list: 'allow', rule: 'WebFetch' } },
      { addRule: { list: 'allow', rule: 'WebSearch' } },
    ]);
  });

  it('lists, removes and adds rules', async () => {
    const onUpdate = vi.fn(() => Promise.resolve());
    render(<FolderRights folder={folder} running onUpdate={onUpdate} />);
    fireEvent.click(screen.getByText('Rules (3)'));
    expect(screen.getByText(/count from its next card/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Remove git push * from Always asks'));
    expect(onUpdate).toHaveBeenLastCalledWith({ removeRule: { list: 'ask', rule: 'Bash(git push *)' } });
    fireEvent.click(screen.getByLabelText('Remove ls * from Allowed for this session'));
    expect(onUpdate).toHaveBeenLastCalledWith({ removeRule: { list: 'session', rule: 'Bash(ls *)' } });
    fireEvent.change(screen.getByLabelText('What the new rule does'), { target: { value: 'deny' } });
    fireEvent.change(screen.getByLabelText('New rule'), { target: { value: 'curl' } });
    fireEvent.click(screen.getByText('Add'));
    expect(onUpdate).toHaveBeenLastCalledWith({ addRule: { list: 'deny', rule: 'curl' } });
  });
});

describe('a refused rule', () => {
  it('says so at the field and keeps what was typed', async () => {
    render(<FolderRights folder={folder} running={false} onUpdate={() => Promise.resolve(null)} />);
    fireEvent.click(screen.getByText('Rules (3)'));
    fireEvent.change(screen.getByLabelText('New rule'), { target: { value: 'a && b' } });
    fireEvent.click(screen.getByText('Add'));
    expect((await screen.findByRole('alert')).textContent).toContain('Not added');
    expect((screen.getByLabelText('New rule') as HTMLInputElement).value).toBe('a && b');
  });
});

describe('lasting permissions as buttons', () => {
  const question: any = {
    id: 'q', role: 'claude', text: '?', at: '', needsAnswer: true,
    options: [{ label: 'Allow' }, { label: 'Always allow X', description: 'Exactly: X', grant: 'folder' }, { label: 'Deny' }],
  };
  it('are in the open card with their full text, not on the card face', () => {
    const { rerender } = render(<QuestionOptions question={question} compact onAnswer={() => {}} />);
    expect(screen.queryByText('Always allow X')).toBeNull();
    expect(screen.getByText(/Open the card/)).toBeTruthy();
    rerender(<QuestionOptions question={question} onAnswer={() => {}} />);
    expect(screen.getByText('Exactly: X')).toBeTruthy();
  });
});
