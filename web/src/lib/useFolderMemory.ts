import { useCallback, useEffect, useRef, useState } from 'react';
import type { Api } from './api.ts';
import type { Folder, FolderMemory } from './types.ts';

const POLL_MS = 2_000;

/**
 * What a folder's own session remembers, read again after a reset, whenever
 * `when` changes, and every two seconds while its summary is being written.
 * Without an `api` nothing is read.
 */
export function useFolderMemory(api: Api | null, folder: Folder, when?: unknown) {
  const [memory, setMemory] = useState<FolderMemory | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const alive = useRef(true);
  /** An answer that was overtaken by a later request is dropped. */
  const latest = useRef(0);
  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);

  const load = useCallback(async () => {
    if (!api) return;
    const mine = ++latest.current;
    const current = () => alive.current && mine === latest.current;
    setLoading(true);
    try {
      const found = await api.folderMemory(folder.id);
      if (!current()) return;
      setMemory(found);
      setError(null);
    } catch (err) {
      if (current()) setError((err as Error).message);
    } finally {
      if (current()) setLoading(false);
    }
  }, [api, folder.id]);

  // a reset gives the folder another session, or none
  useEffect(() => void load(), [load, folder.sessionId, folder.ownSession, when]);

  const writing = memory?.job.running ?? false;
  useEffect(() => {
    if (!writing) return;
    const timer = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(timer);
  }, [writing, load]);

  const attempt = useCallback(async (work: () => Promise<unknown>) => {
    try {
      setError(null);
      await work();
    } catch (err) {
      if (alive.current) setError((err as Error).message);
    }
  }, []);

  return { memory, error, loading, load, attempt, alive };
}
