/** A source directory; model choices belong to application defaults or a run's options. */
export interface Project {
  id: string;
  name: string;
  root: string;
}

/** Missing or inaccessible source directories are ordinary connection outcomes. */
export interface ProjectResult {
  ok: boolean;
  project?: Project;
  error?: string;
}
