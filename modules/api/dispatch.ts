import type { Application } from '#modules/application';
import type { ApiHandlers } from '#shared/contracts';
import { z } from 'zod';

const id = z.object({
  id: z.string(),
});
const empty = z.object({});
const task = z.object({
  projectId: z.string(),
  title: z.string(),
  description: z.string(),
});
const review = z.strictObject({
  enabled: z.boolean().optional(),
  maxRounds: z.number().int().positive().nullable().optional(),
  maxInspectionTurns: z.number().int().positive().nullable().optional(),
  maxReportTurns: z.number().int().positive().nullable().optional(),
  participants: z.array(z.strictObject({
    name: z.string(),
    instructions: z.string(),
    modelId: z.string().nullable().optional(),
    tools: z.array(z.string()).optional(),
  })).optional(),
});
const launchOptions = z.strictObject({
  modelId: z.string().optional(),
  instructions: z.string().optional(),
  review: review.optional(),
  budget: z.strictObject({
    maxRequests: z.number().int().positive().optional(),
    maxCostUsd: z.number().finite().positive().optional(),
  }).optional(),
});
const runOptions = launchOptions.extend({
  tools: z.array(z.string()).optional(),
  readOnly: z.boolean().optional(),
  base: z.string().optional(),
});
const presetId = z.strictObject({
  id: z.string().trim().min(1),
});
const configuration = z.strictObject({
  id: z.string().optional(),
  name: z.string(),
  transport: z.string(),
  endpoint: z.string().optional(),
  model: z.string(),
  contextTokens: z.number().int().positive().optional(),
  outputTokens: z.number().int().positive().optional(),
  local: z.boolean().optional(),
  thinking: z.boolean().optional(),
  reasoningEffort: z.string().nullable().optional(),
  reasoningBudgetTokens: z.number().int().min(-1).nullable().optional(),
  capacity: z.number().int().positive().nullable().optional(),
  resourceGroup: z.string().trim().min(1).nullable().optional(),
  resourceCapacity: z.number().int().positive().nullable().optional(),
  contextHeadroom: z.number().min(0).max(0.75).nullable().optional(),
  options: z.record(z.string(), z.unknown()).nullable().optional(),
  retries: z.number().int().nonnegative().nullable().optional(),
  sampling: z
    .object({
      temperature: z.number().nonnegative().optional(),
      topP: z.number().min(0).max(1).optional(),
      presencePenalty: z.number().optional(),
    })
    .nullable()
    .optional(),
  pricing: z
    .object({
      cachedInputPerMillion: z.number().nonnegative().optional(),
      cacheWriteInputPerMillion: z.number().nonnegative().optional(),
      inputPerMillion: z.number().nonnegative().optional(),
      outputPerMillion: z.number().nonnegative().optional(),
    })
    .nullable()
    .optional(),
});

const method = <P, R>(
  schema: z.ZodType<P>,
  execute: (params: P) => R | Promise<R>,
): (input: unknown) => Promise<R> => async (input) => await execute(schema.parse(input));

/** Validates untrusted command input once, at the application transport boundary. */
export const apiMethods = (app: Application): ApiHandlers => ({
  'work-state.read': method(z.strictObject({
    sessionId: z.string().min(1),
    offset: z.number().int().nonnegative().optional(),
  }), (input) => app.workState.read(input)),
  'usage.summary': method(z.object({
    runId: z.string(),
    includePrevious: z.boolean().optional(),
  }), (input) => app.usage.summary(input)),
  'usage.list': method(z.object({
    runId: z.string(),
  }), (input) => app.usage.list(input)),
  'presets.list': method(z.strictObject({}), (input) => app.presets.list(input)),
  'presets.get': method(presetId, (input) => app.presets.get(input)),
  'presets.save': method(z.strictObject({
    id: presetId.shape.id.optional(),
    name: z.string().trim().min(1),
    options: launchOptions,
  }), (input) => app.presets.save(input)),
  'presets.delete': method(presetId, (input) => app.presets.delete(input)),
  'projects.list': method(empty, () => app.projects.list()),
  'projects.get': method(id, (input) => app.projects.get(input)),
  'projects.connect': method(
    z.object({
      root: z.string(),
      name: z.string().optional(),
    }),
    (input) => app.projects.connect(input),
  ),
  'projects.disconnect': method(id, (input) => app.projects.disconnect(input)),
  'previews.list': method(z.object({
    runId: z.string().optional(),
  }), (input) =>
    app.previews.list(input)),
  'previews.get': method(id, (input) => app.previews.get(input)),
  'previews.start': method(
    z.object({
      runId: z.string(),
      command: z.string(),
      port: z.number().int().min(1).max(65535).optional(),
      env: z.record(z.string(), z.string()).optional(),
    }),
    (input) => app.previews.start(input),
  ),
  'previews.stop': method(id, (input) => app.previews.stop(input)),
  'deliveries.list': method(z.object({
    runId: z.string().optional(),
  }), (input) =>
    app.deliveries.list(input)),
  'deliveries.publishers': method(empty, () => app.deliveries.publishers()),
  'deliveries.publish': method(
    z.object({
      runId: z.string(),
      publisherId: z.string().optional(),
      title: z.string().optional(),
      description: z.string().optional(),
      remote: z.string().optional(),
      branch: z.string().optional(),
      base: z.string().optional(),
      revision: z.string().optional(),
    }),
    (input) => app.deliveries.publish(input),
  ),
  'tasks.list': method(z.object({
    projectId: z.string().optional(),
  }), (input) =>
    app.tasks.list(input)),
  'tasks.get': method(id, (input) => app.tasks.get(input)),
  'tasks.create': method(task, (input) => app.tasks.create(input)),
  'tasks.update': method(task.extend({
    id: z.string(),
  }), (input) => app.tasks.update(input)),
  'tasks.delete': method(id, (input) => app.tasks.delete(input)),
  'runs.list': method(
    z.object({
      projectId: z.string().optional(),
      taskId: z.string().optional(),
    }),
    (input) => app.runs.list(input),
  ),
  'runs.get': method(id, (input) => app.runs.get(input)),
  'runs.start': method(
    z.object({
      taskId: z.string(),
      options: runOptions.optional(),
    }),
    (input) => app.runs.start(input),
  ),
  'runs.retry': method(z.object({
    id: z.string(),
    options: runOptions.optional(),
  }), (input) =>
    app.runs.retry(input)),
  'runs.cancel': method(id, (input) => app.runs.cancel(input)),
  'results.inspect': method(z.object({
    runId: z.string(),
  }), (input) =>
    app.results.inspect(input)),
  'results.apply': method(
    z.object({
      runId: z.string(),
      revision: z.string().optional(),
    }),
    (input) => app.results.apply(input),
  ),
  'materials.list': method(
    z.object({
      projectId: z.string(),
      taskId: z.string().optional(),
    }),
    (input) => app.materials.list(input),
  ),
  'materials.upload': method(
    z.object({
      projectId: z.string(),
      taskId: z.string().optional(),
      name: z.string(),
      contentBase64: z.string(),
    }),
    (input) => app.materials.upload(input),
  ),
  'materials.read': method(
    id.extend({
      line: z.number().int().positive().optional(),
      count: z.number().int().positive().optional(),
    }),
    (input) => app.materials.read(input),
  ),
  'materials.download': method(id, (input) => app.materials.download(input)),
  'materials.delete': method(id, (input) => app.materials.delete(input)),
  'sessions.list': method(z.object({
    runId: z.string().optional(),
  }), (input) =>
    app.sessions.list(input)),
  'sessions.get': method(id, (input) => app.sessions.get(input)),
  'sessions.messages': method(
    z
      .object({
        sessionId: z.string(),
        before: z.number().int().nonnegative().optional(),
        after: z.number().int().min(-1).optional(),
        limit: z.number().int().min(1).max(250).optional(),
      })
      .refine((input) => input.before === undefined || input.after === undefined, {
        message: 'Use either the before or after cursor.',
      }),
    (input) => app.sessions.history(input),
  ),
  'sessions.model': method(z.object({
    sessionId: z.string(),
    modelId: z.string(),
  }), (input) =>
    app.sessions.switchModel(input)),
  'activity.list': method(
    z.object({
      sessionId: z.string().optional(),
      runId: z.string().optional(),
    }),
    (input) => app.activity.list(input),
  ),
  'agents.list': method(empty, () => app.agents.list()),
  'agents.save': method(
    z.object({
      id: z.string().optional(),
      name: z.string(),
      description: z.string(),
      instructions: z.string(),
      tools: z.array(z.string()).optional(),
    }),
    (input) => app.agents.save(input),
  ),
  'agents.delete': method(id, (input) => app.agents.delete(input)),
  'models.list': method(empty, () => app.modelConfigurations.list()),
  'models.transports': method(empty, () => app.modelConfigurations.transports()),
  'models.discover': method(
    z.object({
      configuration: configuration.partial().extend({
        transport: z.string(),
      }),
      apiKey: z.string().nullable().optional(),
    }),
    (input) => app.modelConfigurations.discover(input),
  ),
  'models.save': method(
    z.object({
      configuration,
      apiKey: z.string().nullable().optional(),
      default: z.boolean().optional(),
    }),
    (input) => app.modelConfigurations.save(input),
  ),
  'models.default': method(id, (input) => app.modelConfigurations.select(input)),
  'models.delete': method(id, (input) => app.modelConfigurations.delete(input)),
  'settings.get': method(empty, () => app.settings.get()),
  'settings.update': method(z.object({
    instructions: z.string().optional(),
    review: review.optional(),
  }), (input) =>
    app.settings.update(input)),
});
