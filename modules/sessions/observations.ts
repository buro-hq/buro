import { createHash } from 'node:crypto';

import type { SessionMessage } from '#shared/contracts';

export const observationHash = (value: unknown): string => createHash('sha256').update(JSON.stringify(value) ?? 'null').digest('hex');

interface Capture {
  controller: AbortController;
  promise: Promise<string | undefined>;
  waiters: number;
  settled: boolean;
}

interface WorkspaceEntry {
  version: number;
  writers: number;
  snapshot?: Capture;
}

/** Shares abortable captures; only the final departing waiter cancels work still in use. */
export class WorkspaceEvidence {
  private entries = new Map<string, WorkspaceEntry>();
  private pending = new Set<Capture>();
  private capture: (workspace: string, signal: AbortSignal) => Promise<string | undefined>;

  constructor(capture: (workspace: string, signal: AbortSignal) => Promise<string | undefined>) {
    this.capture = capture;
  }

  private entry(workspace: string): WorkspaceEntry {
    let entry = this.entries.get(workspace);
    if (!entry) {
      entry = { version: 0, writers: 0 };
      this.entries.set(workspace, entry);
    }

    return entry;
  }

  private invalidate(entry: WorkspaceEntry): void {
    entry.version++;
    entry.snapshot?.controller.abort();
    entry.snapshot = undefined;
  }

  /** Source mutations invalidate cached and in-flight evidence from the older tree. */
  begin(workspace: string): () => void {
    const entry = this.entry(workspace);
    entry.writers++;
    this.invalidate(entry);
    return () => {
      entry.writers--;
      this.invalidate(entry);
    };
  }

  private start(workspace: string, entry: WorkspaceEntry): Capture {
    const controller = new AbortController();
    const capture: Capture = { controller, waiters: 0, settled: false, promise: Promise.resolve(undefined) };
    capture.promise = (async () => {
      await Promise.resolve();
      try {
        return await this.capture(workspace, controller.signal);
      } catch {
        // Evidence is optional, but a failed capture must never become a cached success.
        if (entry.snapshot === capture)
          entry.snapshot = undefined;

        return undefined;
      } finally {
        capture.settled = true;
        this.pending.delete(capture);
      }
    })();
    entry.snapshot = capture;
    this.pending.add(capture);
    return capture;
  }

  /** Aborting one reader preserves other readers; canceling the last reader joins owned capture work. */
  async snapshot(workspace: string, refresh = false, signal?: AbortSignal): Promise<string | undefined> {
    signal?.throwIfAborted();
    const entry = this.entry(workspace);
    if (entry.writers)
      return undefined;

    if (refresh)
      this.invalidate(entry);

    const version = entry.version;
    const capture = entry.snapshot ?? this.start(workspace, entry);
    capture.waiters++;
    let abort!: () => void;
    const canceled = new Promise<undefined>((resolve) => {
      abort = () => resolve(undefined);
      signal?.addEventListener('abort', abort, {
        once: true,
      });
    });
    try {
      const tree = await Promise.race([capture.promise, canceled]);
      signal?.throwIfAborted();
      return !entry.writers && entry.version === version ? tree : undefined;
    } finally {
      signal?.removeEventListener('abort', abort);
      capture.waiters--;
      if (!capture.waiters && !capture.settled) {
        if (entry.snapshot === capture)
          entry.snapshot = undefined;

        capture.controller.abort();
        await capture.promise;
      }
    }
  }

  /** Cancels and joins captures before the service releases its other resources. */
  async close(): Promise<void> {
    const pending = [...this.pending];
    for (const capture of pending)
      capture.controller.abort();
    await Promise.all(pending.map((capture) => capture.promise));
    this.entries.clear();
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
