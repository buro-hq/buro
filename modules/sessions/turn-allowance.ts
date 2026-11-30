/** Validates optional per-invocation limits without adding a budget or choosing an agent role. */
export const turnAllowanceError = (input: { maxRequests?: unknown; reportRequests?: unknown }): string | undefined => {
  const { maxRequests, reportRequests } = input;
  if (maxRequests !== undefined && (!Number.isSafeInteger(maxRequests) || Number(maxRequests) < 1))
    return 'maxRequests must be a positive safe integer.';

  if (reportRequests !== undefined && (!Number.isSafeInteger(reportRequests) || Number(reportRequests) < 1))
    return 'reportRequests must be a positive safe integer.';

  if (reportRequests !== undefined && (maxRequests === undefined || Number(reportRequests) > Number(maxRequests)))
    return 'reportRequests requires maxRequests and cannot exceed it.';
};
