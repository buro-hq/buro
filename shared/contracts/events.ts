/** A detached observation, never a workflow command. */
export interface Notification<T = unknown> {
  type: string;
  data: T;
}
