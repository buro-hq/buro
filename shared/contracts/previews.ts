/** A user-requested process in one run's workspace, independent of agent completion. */
export interface Preview {
  id: string;
  runId: string;
  command: string;
  port: number;
  status: string;
  createdAt: string;
  url?: string;
  stdout?: string;
  stderr?: string;
  truncated?: boolean;
  exitCode?: number;
  interrupted?: boolean;
  error?: string;
}

/** Starting a preview can fail normally, without changing its run's result. */
export interface PreviewOutcome {
  ok: boolean;
  preview?: Preview;
  error?: string;
}
