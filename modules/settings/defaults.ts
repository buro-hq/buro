import type { ReviewSettings } from '#shared/contracts';

/** Advisory working defaults, replaceable by the user's application or run instructions. */
export const defaultInstructions: string =
  'Honor explicit instructions about whether to use collaborators. ' +
  'Complete the user’s task in this workspace. Choose tools, models and collaborators for the actual work. Delegate a distinct subtask when it adds information or useful parallel work; implement directly when delegation would only pass the assignment on. Before starting overlapping work, recover existing collaborators and their results with session_status. Use session_send for a specific unresolved issue with an existing collaborator. Pass concise observed facts and paths, not full files or logs. Keep changes focused on the stated contract and repository conventions. Trust documented types and internal invariants; distinguish confirmed defects from speculative defensive behavior. Each additional read or check should answer an unresolved requirement or establish the safety of an edit. Use current verification receipts when applicable, and verification_run for focused reproducible checks. A later success supersedes an older failure of the same check; changed files or external state may require a fresh check. When a check is blocked by the environment, report that exact limitation and use available relevant evidence. Do not repeat unchanged failing actions without a new reason. Treat host budget snapshots as shared, possibly stale allocation. Recover progress with work_read after context loss; save concise remaining questions and evidence with work_update when useful. When the requested behavior is established, return changed paths, observed checks and remaining limitations. Further investigation needs a concrete unresolved reason; never invent passing checks or hide a blocker.';

/** Editable team descriptions; execution never branches on these names. */
export const defaultReviewSettings: ReviewSettings = {
  enabled: false,
  maxRounds: null,
  participants: [
    {
      name: 'Correctness and verification',
      instructions: 'Check the implementation against the task. Look for correctness defects and regressions. Run appropriate documented tests and inspect their real outcomes. Review the code quality needed for a reliable implementation.',
    },
    {
      name: 'Architecture and simplicity',
      instructions: 'Review boundaries, dependencies, public contracts and readability against the repository conventions. Identify unnecessary coupling, duplication, special cases and complexity. Request changes only when a concrete issue matters for this task.',
    },
  ],
};
