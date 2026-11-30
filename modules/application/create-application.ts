import { AgentService, sessionTools } from '#modules/agents';
import { commandTools, SandboxedCommands, verificationTools, type Verification } from '#modules/commands';
import { DeliveryService, GitHubPublisher } from '#modules/deliveries';
import { EventBus } from '#modules/events';
import { fileTools } from '#modules/files';
import { MaterialService, materialTools } from '#modules/materials';
import { ModelCatalog, ModelRegistry, modelTransports } from '#modules/models';
import { PresetService } from '#modules/presets';
import { PreviewService, previewTools } from '#modules/previews';
import { ProjectService } from '#modules/projects';
import { captureGitTree } from '#modules/repositories';
import { GitChanges, ResultService } from '#modules/results';
import { RunService } from '#modules/runs';
import { ActivityLog, ConversationStore, receiptTools, SessionService, type ToolReceipt } from '#modules/sessions';
import { SettingsService } from '#modules/settings';
import { type StorageEngine, SqliteStorage } from '#modules/storage';

import { TaskService } from '#modules/tasks';
import { ToolRegistry } from '#modules/tools';
import { UsageService } from '#modules/usage';
import { WorkStateService, workStateTools } from '#modules/work-state';
import { GitWorkspaces } from '#modules/workspaces';
import path from 'node:path';
import type { Application, ApplicationOptions } from './application.ts';
import { closeResources } from './close-resources.ts';
import { ownApplication, type ApplicationOwnership } from './ownership.ts';

/** Composes one server process with usable defaults and replaceable boundary adapters. */
export const createApplication = async (input: ApplicationOptions): Promise<Application> => {
  const ownership = ownApplication({
    directory: input.directory,
  });
  let storage: StorageEngine | undefined;
  try {
    storage =
      input.storage ??
      new SqliteStorage({
        filename: path.resolve(input.directory, 'private/state.sqlite'),
      });
    return await composeApplication({
      options: input,
      storage,
      ownership,
    });
  } catch (error) {
    try {
      await closeResources({
        steps: [() => storage?.close(), () => ownership.close()],
      });
    } catch (cleanup) {
      throw new AggregateError([error, cleanup], 'Application initialization failed.');
    }
    throw error;
  }
};

const composeApplication = async (scope: {
  options: ApplicationOptions;
  storage: StorageEngine;
  ownership: ApplicationOwnership;
}): Promise<Application> => {
  const { options: input, storage, ownership } = scope;
  const privateDirectory = path.resolve(input.directory, 'private');
  const events = new EventBus({
    report: input.report,
  });
  const settings = new SettingsService({
    store: storage.records('settings'),
    events,
  });
  const models = new ModelRegistry({
    adapterState: storage.records('model-continuations'),
  });
  const modelConfigurations = new ModelCatalog({
    store: storage.records('model-connections'),
    models,
    settings,
    events,
    transports:
      input.transports ?? modelTransports({
        fetch: input.fetch,
        privatePaths: [privateDirectory],
      }),
  });
  const projects = new ProjectService({
    store: storage.records('projects'),
    events,
  });
  const tasks = new TaskService({
    store: storage.records('tasks'),
    events,
  });
  const agents = new AgentService({
    store: storage.records('agents'),
    events,
  });
  const presets = new PresetService({
    store: storage.records('presets'),
    events,
  });
  const materials = new MaterialService({
    store: storage.records('materials'),
    events,
    loaders: input.materialLoaders,
  });
  const activity = new ActivityLog({
    store: storage.records('activity', {
      indexes: [['sessionId'], ['runId']],
    }),
  });
  const tools = new ToolRegistry();
  const conversations = new ConversationStore({
    storage,
  });
  const receipts = storage.records<ToolReceipt>('receipts', {
    indexes: [['sessionId']],
  });
  const usage: UsageService = new UsageService({
    store: storage.records('usage', {
      indexes: [['runId'], ['sessionId']],
    }),
    runs: { get: (input) => runs.get(input), list: (input) => runs.list(input) },
    sessions: { list: (input) => sessions.list(input) },
    events,
  });
  const sessions: SessionService = new SessionService({
    store: conversations,
    models,
    tools,
    activity,
    events,
    receipts,
    usage,
    projections: storage.records('context-projections'),
    workspaceState: (workspace, signal) => captureGitTree({
      signal,
      workspace,
      base: 'HEAD',
    }),
  });
  const workspaces = input.workspaces ?? new GitWorkspaces({
    directory: path.join(input.directory, 'workspaces'),
  });
  const commands = input.commands ?? new SandboxedCommands({
    privatePaths: [privateDirectory],
  });
  const workState = new WorkStateService({
    store: storage.records('work-state', {
      indexes: [['workId']],
    }),
    sessions,
    usage,
    runs: { get: (input) => runs.get(input) },
    events,
  });
  for (const tool of [
    ...workStateTools(workState),
    ...fileTools({
      commands,
      projects,
    }),
    ...verificationTools({
      store: storage.records<Verification>('verifications', {
        indexes: [['workspace']],
      }),
      commands,
      projects,
    }),
    ...commandTools({
      commands,
      projects,
    }),
    ...sessionTools({
      sessions,
      models,
      agents,
      events,
    }),
    ...receiptTools({
      store: receipts,
      sessions,
    }),
  ])
    tools.register(tool);
  const changes = new GitChanges();
  const runs: RunService = new RunService({
    store: storage.records('runs', {
      indexes: [['budgetRootId'], ['taskId'], ['projectId']],
    }),
    tasks,
    projects,
    sessions,
    workspaces,
    settings,
    materials,
    activity,
    events,
    inspectChanges: (input) => changes.inspect({
      ...input,
      includePatch: false,
    }),
    readWorkState: (input) => workState.read(input),
  });
  const results = new ResultService({
    runs,
    projects,
    changes,
    events,
  });
  const previews = new PreviewService({
    store: storage.records('previews'),
    runs,
    projects,
    commands,
    events,
  });
  for (const tool of previewTools({
    previews,
  }))
    tools.register(tool);
  const deliveries = new DeliveryService({
    store: storage.records('deliveries'),
    runs,
    projects,
    tasks,
    results,
    events,
    publishers: input.publishers ?? [
      new GitHubPublisher({
        directory: path.join(input.directory, 'publications'),
      }),
    ],
  });
  for (const tool of materialTools({
    materials,
    runs,
  }))
    tools.register(tool);
  try {
    await modelConfigurations.initialize();
    await conversations.migrate();
    await sessions.recover();
    await runs.recover();
    await previews.recover();
    await deliveries.recover();
  } catch (error) {
    await commands.close();
    throw error;
  }
  let closing: Promise<void> | undefined;
  let stopping: Promise<void> | undefined;
  const stopWork = () =>
    (stopping ??= closeResources({
      steps: [
        () => runs.close(),
        () => sessions.close(),
        () => modelConfigurations.close(),
        () => models.close(),
        () => deliveries.close(),
        () => previews.close(),
      ],
    }));
  return {
    agents,
    presets,
    events,
    models,
    materials,
    modelConfigurations,
    projects,
    previews,
    deliveries,
    tasks,
    runs,
    results,
    sessions,
    activity,
    usage,
    settings,
    workState,
    tools,
    stopWork,
    close() {
      return (closing ??= closeResources({
        steps: [stopWork, () => commands.close(), () => storage.close(), () => ownership.close()],
      }));
    },
  };
};
