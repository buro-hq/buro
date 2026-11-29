import type { Usage, WorkState, WorkStatePage, WorkStateResult, WorkStateUpdate, WorkStates } from '#shared/contracts';
import type { Notifications } from '../events/notifications.ts';
import type { Runs } from '../runs/run.ts';
import type { Sessions } from '../sessions/session.ts';
import type { RecordStore } from '../storage/record-store.ts';

/** Owns explicit progress separately from transcripts, with one independently revised record per session. */
export class WorkStateService implements WorkStates {
  private store: RecordStore<WorkState>;
  private sessions: Pick<Sessions, 'get'>;
  private runs: Pick<Runs, 'get'>;
  private events: Notifications;
  private usage?: Pick<Usage, 'summary'>;
  private mutations: Promise<unknown> = Promise.resolve();

  /** Uses existing session and run ownership; no role name grants access to another work. */
  constructor(input: { store: RecordStore<WorkState>; sessions: Pick<Sessions, 'get'>; runs: Pick<Runs, 'get'>; events: Notifications; usage?: Pick<Usage, 'summary'> }) {
    this.store = input.store;
    this.sessions = input.sessions;
    this.runs = input.runs;
    this.events = input.events;
    this.usage = input.usage;
  }

  /** Reads twenty checkpoints at a time, including the caller's record independently of the page. */
  async read(input: { sessionId: string; offset?: number }): Promise<WorkStatePage> {
    await this.mutations;
    const workId = await this.workId(input.sessionId);
    if (!workId)
      return { ok: false, states: [], error: 'Conversation ownership is unavailable.' };

    const states = await this.store.list({
      where: { workId },
      orderBy: 'updatedAt',
      descending: true,
      offset: input.offset ?? 0,
      limit: 21,
    });
    const session = await this.sessions.get({
      id: input.sessionId,
    });
    const budget = session?.runId
      ? (await this.usage?.summary({
          runId: session.runId,
        }))?.budget
      : undefined;
    return {
      ok: true,
      ...(budget ? { budget } : {}),
      own: await this.store.get(input.sessionId),
      states: states.slice(0, 20),
      ...(states.length > 20 ? { nextOffset: (input.offset ?? 0) + 20 } : {}),
    };
  }

  /** Serializes revision admission so concurrent updates cannot silently overwrite each other. */
  update(input: WorkStateUpdate): Promise<WorkStateResult> {
    const pending = this.mutations.then(async (): Promise<WorkStateResult> => {
      const workId = await this.workId(input.sessionId);
      if (!workId)
        return { ok: false, error: 'Conversation ownership is unavailable.' };

      const previous = await this.store.get(input.sessionId);
      if (input.expectedRevision !== (previous?.revision ?? 0))
        return { ok: false, state: previous, error: 'Checkpoint changed. Read the saved state and reconsider before updating.' };

      const state: WorkState = {
        id: input.sessionId,
        workId,
        revision: (previous?.revision ?? 0) + 1,
        summary: input.summary,
        openQuestions: [...input.openQuestions],
        evidence: [...input.evidence],
        ...(input.nextCheck ? { nextCheck: { ...input.nextCheck } } : {}),
        updatedAt: new Date().toISOString(),
      };
      await this.store.save(state);
      this.events.publish({
        type: 'work-state.changed',
        data: { sessionId: input.sessionId, workId },
      });
      return { ok: true, state };
    });
    this.mutations = pending.catch(() => {});
    return pending;
  }

  private async workId(sessionId: string): Promise<string | undefined> {
    const visited = new Set<string>();
    let id = sessionId;
    while (!visited.has(id)) {
      visited.add(id);
      const session = await this.sessions.get({
        id,
      });
      if (!session)
        return undefined;

      if (session.runId) {
        const run = await this.runs.get({
          id: session.runId,
        });
        return run ? 'run:' + (run.budgetRootId ?? run.id) : undefined;
      }

      if (!session.parentId)
        return 'session:' + session.id;

      id = session.parentId;
    }
    return undefined;
  }
}
