import type { Agents } from '#modules/agents';
import type { Commands } from '#modules/commands';
import type { Deliveries, ResultPublisher } from '#modules/deliveries';
import type { Notifications } from '#modules/events';
import type { MaterialLoader, Materials } from '#modules/materials';
import type { ModelConfigurations, Models, ModelTransport } from '#modules/models';
import type { Previews } from '#modules/previews';
import type { Projects } from '#modules/projects';
import type { Results } from '#modules/results';
import type { Runs } from '#modules/runs';
import type { ActivityHistory, Sessions } from '#modules/sessions';
import type { Settings } from '#modules/settings';
import type { StorageEngine } from '#modules/storage';
import type { Tasks } from '#modules/tasks';
import type { Tools } from '#modules/tools';
import type { Workspaces } from '#modules/workspaces';
import type { Presets, Usage, WorkStates } from '#shared/contracts';

/** Replaceable process boundaries with working defaults. */
export interface ApplicationOptions {
  directory: string;
  storage?: StorageEngine;
  commands?: Commands;
  workspaces?: Workspaces;
  transports?: ModelTransport[];
  publishers?: ResultPublisher[];
  materialLoaders?: MaterialLoader[];
  fetch?: typeof fetch;
  report?: (error: unknown) => void;
}

/** The process composes independent feature APIs; it owns no mutable domain snapshot. */
export interface Application {
  agents: Agents;
  presets: Presets;
  events: Notifications;
  models: Models;
  materials: Materials;
  modelConfigurations: ModelConfigurations;
  projects: Projects;
  previews: Previews;
  deliveries: Deliveries;
  runs: Runs;
  results: Results;
  sessions: Sessions;
  activity: ActivityHistory;
  usage: Usage;
  workState: WorkStates;
  settings: Settings;
  tasks: Tasks;
  tools: Tools;
  /** Stops execution while transport owners drain outstanding API operations. */
  stopWork(): Promise<void>;
  /** Stops work before releasing environment and storage resources. */
  close(): Promise<void>;
}
