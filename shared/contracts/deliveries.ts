/** An explicit publication, separate from a run's completion and its local result. */
export interface Delivery {
  id: string;
  runId: string;
  publisherId: string;
  title: string;
  status: string;
  createdAt: string;
  revision?: string;
  branch?: string;
  commit?: string;
  workspace?: string;
  url?: string;
  error?: string;
}

export interface DeliveryOutcome {
  ok: boolean;
  delivery?: Delivery;
  error?: string;
}

/** Explicit publication settings shared by API clients and the publication owner. */
export interface DeliveryInput {
  runId: string;
  publisherId?: string;
  title?: string;
  description?: string;
  remote?: string;
  base?: string;
  branch?: string;
  revision?: string;
}

/** Safe publication adapter metadata. */
export interface PublisherInfo {
  id: string;
  name: string;
}
