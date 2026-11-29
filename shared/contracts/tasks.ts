/** Describes the user's intent independently of attempts and model conversations. */
export interface Task {
  id: string;
  projectId: string;
  title: string;
  description: string;
  createdAt: string;
  updatedAt: string;
}

/** Fields supplied when a task is created or edited. */
export interface TaskInput {
  projectId: string;
  title: string;
  description: string;
}
