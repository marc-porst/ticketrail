import { MAIN_SESSION, type Folder } from '../lib/types.ts';
import type { FolderChanges } from './FoldersModal.tsx';

/** The choice to reset a session after each card, and what that means. */
export function FreshSession({
  folder,
  running,
  onUpdate,
}: {
  folder: Folder;
  running: boolean;
  onUpdate: (changes: FolderChanges) => Promise<unknown>;
}) {
  const on = folder.freshSession === true; // an older server sends none
  const id = `fresh-${folder.id}`;
  return (
    <div className="flex w-full flex-col gap-0.5">
      <label className="flex w-fit items-center gap-2 text-zinc-300">
        <input
          type="checkbox"
          checked={on}
          onChange={(e) => void onUpdate({ freshSession: e.target.checked })}
          aria-label={`Reset ${folder.id === MAIN_SESSION ? 'the main session' : `the session of ${folder.name}`} after each card`}
          aria-describedby={id}
          className="accent-sky-500"
        />
        Reset session after each card
      </label>
      <p id={id} className="max-w-[72ch] pl-5 leading-relaxed text-zinc-500">
        Uses fewer tokens, but Claude does not remember earlier cards. It still gets the context files, the card's plan and chat, and
        linked cards. What you allow “for this session” ends with the card.
      </p>
      {on && running && <p className="pl-5 leading-relaxed text-zinc-400">The card in work is finished first.</p>}
      {on && !running && folder.sessionId && (
        <p className="pl-5 leading-relaxed text-amber-300/90">The next card starts fresh. What this session remembers now is gone then.</p>
      )}
    </div>
  );
}
