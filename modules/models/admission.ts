import type { BackendRequest, SessionBackend } from '#modules/engines';
import type { AvailableModel, ModelCompletion } from '../../agent/contracts/model.ts';
import { RequestGate } from '../../agent/providers/index.ts';

import type { ModelConfiguration } from '#shared/contracts';

interface Admission {
  gate: RequestGate;
  resource?: RequestGate;
}

/** Host admission applies equally to built-in and extension backends. */
export class ModelAdmission {
  private connections = new Map<string, RequestGate>();
  private resources = new Map<string, RequestGate>();

  /** Validates without changing active limits; registration activates the prepared binding. */
  bind(input: { configuration: ModelConfiguration; backend: SessionBackend; defaultCapacity: number }): SessionBackend {
    const configuration = structuredClone(input.configuration);
    const capacity = configuration.capacity ?? input.defaultCapacity;
    const fresh = new RequestGate(capacity);
    if (configuration.resourceCapacity !== undefined)
      new RequestGate(configuration.resourceCapacity);

    return new AdmittedBackend({
      backend: input.backend,
      activate: () => {
        const gate = this.connections.get(configuration.id) ?? fresh;
        this.connections.set(configuration.id, gate);
        gate.setCapacity(capacity);
        let resource: RequestGate | undefined;
        if (configuration.resourceGroup) {
          resource = this.resources.get(configuration.resourceGroup) ?? new RequestGate(configuration.resourceCapacity ?? 1);
          this.resources.set(configuration.resourceGroup, resource);
          if (configuration.resourceCapacity !== undefined)
            resource.setCapacity(configuration.resourceCapacity);
        }

        return { gate, resource };
      },
    });
  }
}

class AdmittedBackend implements SessionBackend {
  readonly id: string;
  readonly revision: string;
  readonly usageScope: SessionBackend['usageScope'];
  readonly inputUsageScope: SessionBackend['inputUsageScope'];
  readonly reasoningContinuation: SessionBackend['reasoningContinuation'];
  readonly backend: SessionBackend;
  readonly close?: () => Promise<void>;
  readonly retire?: () => void;
  readonly listModels?: (input: { signal: AbortSignal }) => Promise<AvailableModel[]>;
  private admission?: Admission;
  private prepare: () => Admission;

  constructor(input: { backend: SessionBackend; activate: () => Admission }) {
    this.backend = input.backend;
    this.id = input.backend.id;
    this.revision = input.backend.revision;
    this.usageScope = input.backend.usageScope;
    this.inputUsageScope = input.backend.inputUsageScope;
    this.reasoningContinuation = input.backend.reasoningContinuation;
    this.prepare = input.activate;
    this.close = input.backend.close?.bind(input.backend);
    this.retire = input.backend.retire?.bind(input.backend);
    this.listModels = input.backend.listModels?.bind(input.backend);
  }

  activate(): void {
    if (!this.admission) {
      this.backend.activate?.();
      this.admission = this.prepare();
    }
  }

  async complete(input: BackendRequest): Promise<ModelCompletion> {
    this.activate();
    const { gate, resource } = this.admission!;
    return gate.run(input.signal, () => resource ? resource.run(input.signal, () => this.backend.complete(input)) : this.backend.complete(input));
  }
}

/** Model aliases share the underlying resource owner even when their admission bindings differ. */
export const backendOwner = (backend: SessionBackend): SessionBackend => backend instanceof AdmittedBackend ? backendOwner(backend.backend) : backend;
