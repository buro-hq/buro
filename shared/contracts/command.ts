/** A host-observed command outcome, independent of the tool that executed or reused it. */
export interface CommandObservation {
  command: string;
  exitCode?: number;
  failed: boolean;
  verificationId?: string;
  reused?: boolean;
  tree?: string;
  unchanged?: boolean;
}
