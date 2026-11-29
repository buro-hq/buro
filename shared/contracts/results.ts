/** A file changed by an attempt, without assumptions about its purpose or reviewer. */
export interface ChangedFile {
  path: string;
  status: string;
}

/** An inspectable snapshot and an expected outcome of combining it with the source tree. */
export interface ResultOutcome {
  ok: boolean;
  files?: ChangedFile[];
  patch?: string;
  revision?: string;
  error?: string;
}
