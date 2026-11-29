import { createHash } from 'node:crypto';
import type { SessionMessage } from './session.ts';

export const observationHash = (value: unknown): string => createHash('sha256').update(JSON.stringify(value) ?? 'null').digest('hex');

/** Snapshot sharing avoids re-indexing a repository for every read; mutations invalidate it. */
export class WorkspaceEvidence {
  private entries = new Map<string, { version: number; writers: number; snapshot?: Promise<string | undefined> }>();
  private capture: (workspace: string) => Promise<string | undefined>;
  constructor(capture: (workspace: string) => Promise<string | undefined>) { this.capture = capture; }

  private entry(workspace: string) {
    let entry = this.entries.get(workspace);
    if (!entry) {
      entry = { version: 0, writers: 0 };
      this.entries.set(workspace, entry);
    }

    return entry;
  }

  begin(workspace: string): () => void {
    const entry = this.entry(workspace);
    entry.writers++;
    entry.version++;
    entry.snapshot = undefined;
    return () => {
      entry.writers--;
      entry.version++;
      entry.snapshot = undefined;
    };
  }

  async snapshot(workspace: string, refresh = false): Promise<string | undefined> {
    const entry = this.entry(workspace);
    if (entry.writers)
      return undefined;

    const version = entry.version;
    if (refresh)
      entry.snapshot = undefined;

    entry.snapshot ??= this.capture(workspace).catch(() => undefined);
    const tree = await entry.snapshot;
    return !entry.writers && entry.version === version ? tree : undefined;
  }
}

/** Counts recurrence after the most recent actual user assignment; new evidence resets it. */
export const repeatedObservation = (messages: SessionMessage[], current: NonNullable<SessionMessage['observation']>): number => {
  if (!current.tree)
    return 1;

  let start = messages.length - 1;
  while (start >= 0 && messages[start].role !== 'user')
    start--;
  let information = 0;
  const seen = new Map<string, { information: number; count: number }>();
  let tree: string | undefined;
  let count = 1;
  for (const observation of [...messages.slice(start + 1).flatMap((message) => message.observation ? [message.observation] : []), current]) {
    if (!observation.tree || observation.tree !== tree) {
      seen.clear();
      information++;
      tree = observation.tree;
    }

    const key = `${observation.inputHash}:${observation.resultHash}`;
    const previous = seen.get(key);
    if (!previous)
      information++;

    count = previous?.information === information ? previous.count + 1 : 1;
    seen.set(key, {
      information,
      count,
    });
  }
  return count;
};
