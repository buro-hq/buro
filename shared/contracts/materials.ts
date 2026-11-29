/** User-supplied context, owned by a project and optionally associated with a task. */
export interface Material {
  id: string;
  projectId: string;
  taskId?: string;
  name: string;
  mimeType: string;
  bytes: number;
  textAvailable: boolean;
  note?: string;
  createdAt: string;
}

/** Missing material or unsupported extraction is ordinary feedback. */
export interface MaterialOutcome {
  ok: boolean;
  material?: Material;
  text?: string;
  totalLines?: number;
  contentBase64?: string;
  error?: string;
}
