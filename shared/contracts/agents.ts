/** A reusable description, never an execution phase or a privileged role name. */
export interface Agent {
  id: string;
  name: string;
  description: string;
  instructions: string;
  tools?: string[];
}
