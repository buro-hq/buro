import { z } from 'zod';
import type { WorkStates } from '#shared/contracts';
import type { Tool } from '../tools/tool.ts';

const text = (max: number) => z.string().trim().min(1).max(max);
const update = z.strictObject({
  expectedRevision: z.number().int().nonnegative(),
  summary: text(2000),
  openQuestions: z.array(text(300)).max(8),
  evidence: z.array(text(300)).max(8),
  nextCheck: z.strictObject({
    reason: text(500),
    command: text(1000).optional(),
  }).optional(),
});
const read = z.strictObject({
  offset: z.number().int().nonnegative().optional(),
});

/** Checkpoints are conversation metadata; read-only reviewers can save notes without changing files. */
export const workStateTools = (work: WorkStates): Tool[] => [
  {
    effect: 'read',
    definition: {
      name: 'work_read',
      description: 'Recover saved progress, open questions, evidence references, next-check reasons and the current shared budget allocation, including collaborators and earlier attempts. Budget requests are admitted host attempts, including retries; native internal generations are not separately counted. Subtract requests from limits.maxRequests to plan remaining work; allocatedCost includes held active/unknown cost, not just reported spend. This is a snapshot and concurrent work can consume it. Read again before more investigation if needed. Notes are claims, not proof. Use nextOffset for another page.',
      parameters: z.toJSONSchema(read),
    },
    async execute({ arguments: value, context }) {
      const parsed = read.safeParse(value);
      if (!parsed.success)
        return { content: 'Expected an optional nonnegative integer offset.', isError: true };

      const result = await work.read({
        sessionId: context.sessionId,
        ...parsed.data,
      });
      return { content: JSON.stringify(result), isError: !result.ok };
    },
  },
  {
    effect: 'read',
    definition: {
      name: 'work_update',
      description: 'Save your complete current checkpoint: summary, remaining questions, evidence references and optionally the next check with its reason. Use expectedRevision 0 initially, otherwise read your current revision. This replaces only your own note; omission clears nextCheck. Explain what new evidence a check should resolve. Do not copy full logs or secrets. Saving a note does not run a command or complete the task.',
      parameters: z.toJSONSchema(update),
    },
    async execute({ arguments: value, context }) {
      const parsed = update.safeParse(value);
      if (!parsed.success)
        return { content: 'Invalid checkpoint. Provide expectedRevision, a summary (1–2000 characters), openQuestions and evidence (up to 8 entries of 1–300 characters), and an optional nextCheck with a nonempty reason (up to 500 characters) and command (up to 1000 characters).', isError: true };

      context.signal.throwIfAborted();
      const result = await work.update({
        sessionId: context.sessionId,
        ...parsed.data,
      });
      return { content: JSON.stringify(result), isError: !result.ok };
    },
  },
];
