import type { RecordStore } from '#modules/storage';
import type { Delivery, DeliveryInput, DeliveryOutcome, PublisherInfo } from '#shared/contracts';
export interface DeliveryStore extends RecordStore<Delivery> {}

/** Publication adapters own remote mechanics, without deciding whether agent work is finished. */
export interface ResultPublisher {
  id: string;
  name: string;
  /** Publishes the captured patch against an explicit or remote default base. */
  publish(input: {
    id: string;
    root: string;
    patch: string;
    title: string;
    description: string;
    remote: string;
    branch: string;
    base?: string;
    signal: AbortSignal;
  }): Promise<{ ok: boolean; commit?: string; workspace?: string; url?: string; error?: string }>;
}

/** Publication is requested explicitly; restarting the application never replays it. */
export interface Deliveries {
  /** Lists registered publication implementations. */
  publishers(): PublisherInfo[];
  /** Reads recorded publications. */
  list(input?: { runId?: string }): Promise<Delivery[]>;
  /** Publishes one captured result. PR descriptions are empty unless explicitly supplied. */
  publish(input: DeliveryInput): Promise<DeliveryOutcome>;
  /** Records interrupted publications without assuming whether a remote operation succeeded. */
  recover(): Promise<void>;
  /** Cancels and joins publications owned by this process. */
  close(): Promise<void>;
}
