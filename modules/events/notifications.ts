import type { Notification } from '#shared/contracts';

/** Producers publish changes; observers cannot undo the producer's work. */
export interface Notifications {
  /** Observes changes until unsubscribed. */
  subscribe(listener: (notification: Notification) => void | Promise<void>): () => void;
  /** Delivers detached change data. */
  publish(notification: Notification): void;
}
