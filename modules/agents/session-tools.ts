import type { Notifications } from '#modules/events';
import type { Models } from '#modules/models';
import { turnAllowanceError, type Sessions } from '#modules/sessions';
import { objectArguments, textArgument, ToolFailure, type Tool, type ToolContext } from '#modules/tools';
import type { Session } from '#shared/contracts';
import type { Agents } from './agent.ts';

const string = { type: 'string' };
const parameters = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});

const handoffFields = {
  facts: { type: 'array', items: { type: 'string' } },
  paths: { type: 'array', items: { type: 'string' } },
};
const allowanceField = {
  type: 'integer',
  minimum: 1,
  description: 'Maximum model requests for this invocation, including output continuations. Omit for no local cap. Shared work limits and transport retry accounting still apply.',
};
const reportField = {
  type: 'integer',
  minimum: 1,
  description: 'Reserve this many final requests inside maxRequests for an answer without tools. Requires maxRequests and cannot exceed it. Omit for ordinary tool use until the total limit.',
};
const requestAllowance = (args: Record<string, unknown>): { maxRequests?: number; reportRequests?: number } => {
  const error = turnAllowanceError(args);
  if (error)
    throw new ToolFailure(error);

  return { maxRequests: args.maxRequests as number | undefined, reportRequests: args.reportRequests as number | undefined };
};
const handoff = (args: Record<string, unknown>, assignment: string, maxRequests?: number, reportRequests?: number): string => {
  for (const field of ['facts', 'paths'])
    if (args[field] !== undefined && (!Array.isArray(args[field]) || (args[field] as unknown[]).some((value) => typeof value !== 'string')))
      throw new ToolFailure(`${field} must be an array of strings.`);
  return [assignment, args.facts ? 'Observed facts (verify against current code):\n' + JSON.stringify(args.facts) : '', args.paths ? 'Relevant paths:\n' + JSON.stringify(args.paths) : '', maxRequests === undefined ? '' : `This invocation allows at most ${maxRequests} model requests, including output continuations. Return the assigned result within that allowance. The shared work budget may stop it earlier.`, reportRequests === undefined ? '' : `The final ${reportRequests} requests are reserved for an answer without tools, within that total. Batch necessary inspection before then and report incomplete coverage explicitly.`].filter(Boolean).join('\n\n');
};

/** Registers optional collaboration as ordinary tools; no agent name selects a workflow. */
export const sessionTools = (input: {
  sessions: Sessions;
  models: Models;
  agents: Agents;
  events: Notifications;
}): Tool[] => {
  const related = async (argumentsValue: unknown, context: ToolContext): Promise<Session> => {
    const args = objectArguments(argumentsValue);
    const id = textArgument({
      arguments: args,
      name: 'sessionId',
    })!;
    const session = await input.sessions.get({
      id,
    });
    const sharesRun = session?.runId === context.runId;
    const isCaller = session?.id === context.sessionId;
    const isCollaborator = session?.parentId === context.sessionId;
    const isRelated = context.runId ? sharesRun : isCaller || isCollaborator;
    const isAccessible = session && isRelated;
    if (!isAccessible)
      throw new ToolFailure('No such conversation in this work.');

    return session;
  };

  const summary = (session: Session | undefined): string => JSON.stringify(
    session
      ? {
          sessionId: session.id,
          parentId: session.parentId,
          agentId: session.agentId,
          modelId: session.modelId,
          status: session.status,
          result: session.result,
          error: session.error,
          errorCode: session.errorCode,
        }
      : { error: 'Session not found.' },
  );

  return [
    {
      effect: 'read',
      definition: {
        name: 'agents_list',
        description:
          'List saved collaborator profiles: id, name, purpose and default tools. Pass an entry’s id as agentId to session_start to load its instructions. Without agentId, session_start creates an inline collaborator without a saved profile.',
        parameters: parameters({}),
      },
      async execute() {
        const agents = await input.agents.list();
        return { content: JSON.stringify(agents.map(({ id, name, description, tools }) => ({ id, name, description, tools }))) };
      },
    },
    {
      effect: 'read',
      definition: {
        name: 'models_list',
        description: 'List available models for this or another conversation.',
        parameters: parameters({}),
      },
      async execute() {
        return { content: JSON.stringify(input.models.list()) };
      },
    },
    {
      effect: 'read',
      definition: {
        name: 'model_select',
        description: 'Choose the next model for this conversation while retaining its history.',
        parameters: parameters({
          modelId: string,
        }, ['modelId']),
      },
      async execute({ arguments: value, context }) {
        const args = objectArguments(value);
        const modelId = textArgument({
          arguments: args,
          name: 'modelId',
        })!;
        const ok = await input.sessions.switchModel({
          sessionId: context.sessionId,
          modelId,
        });
        return { content: ok ? 'Selected model ' + modelId : 'Model unavailable.', isError: !ok };
      },
    },
    {
      effect: 'read',
      definition: {
        name: 'session_start',
        description:
          'Start a collaborator and return its session ID and selected agentId immediately. To use a saved profile, pass its id from agents_list as agentId; this loads its instructions and default tools. Omit agentId only for an inline collaborator. Optional instructions override the profile’s rules for this session; shared policy and context are inherited separately. Give a concise assignment, relevant paths and observed facts; full code remains in the workspace. Ask for changed paths, check receipts and unresolved issues. Set maxRequests to bound this invocation; optional reportRequests reserves final requests for an answer without tools inside that total. Shared work limits still apply. Choose a model when needed. Use session_wait for the result; writing collaborators share files, so coordinate edits.',
        parameters: parameters(
          {
            input: string,
            ...handoffFields,
            agentId: { ...string, description: 'Exact id from agents_list. Required to apply that saved profile; omitting it creates an inline collaborator.' },
            instructions: string,
            modelId: string,
            readOnly: { type: 'boolean' },
            tools: { type: 'array', items: string },
            maxRequests: allowanceField,
            reportRequests: reportField,
          },
          ['input'],
        ),
      },
      async execute({ arguments: value, context }) {
        const args = objectArguments(value);
        const { maxRequests, reportRequests } = requestAllowance(args);
        const prompt = textArgument({
          arguments: args,
          name: 'input',
        })!;
        const assignment = handoff(args, prompt, maxRequests, reportRequests);
        const agentId = textArgument({
          arguments: args,
          name: 'agentId',
          optional: true,
        });
        const agent = agentId
          ? await input.agents.get({
              id: agentId,
            })
          : undefined;
        const descriptionMissing = agentId && !agent;
        if (descriptionMissing)
          throw new ToolFailure('Agent description not found.');

        const modelId = textArgument({
          arguments: args,
          name: 'modelId',
          optional: true,
        });
        const instructions = textArgument({
          arguments: args,
          name: 'instructions',
          optional: true,
        });
        const hasReadOnly = args.readOnly !== undefined;
        const invalidReadOnly = hasReadOnly && typeof args.readOnly !== 'boolean';
        if (invalidReadOnly)
          throw new ToolFailure('readOnly must be a boolean.');

        const { tools: requestedTools } = args;
        const hasTools = requestedTools !== undefined;
        const invalidTools = hasTools &&
          (!Array.isArray(requestedTools) || requestedTools.some((name) => typeof name !== 'string'));
        if (invalidTools)
          throw new ToolFailure('tools must be an array of tool names.');

        const requested = (args.tools as string[] | undefined) ?? agent?.tools;
        const tools = context.tools
          ? context.tools.filter((name) => !requested || requested.includes(name))
          : requested;
        const parent = await input.sessions.get({
          id: context.sessionId,
        });
        context.signal.throwIfAborted();
        const created = await input.sessions.create({
          runId: context.runId,
          parentId: context.sessionId,
          agentId,
          modelId: modelId ?? parent?.modelId,
          instructions: instructions ?? agent?.instructions,
          policy: parent?.policy,
          context: parent?.context,
          access: { readOnly: context.readOnly || args.readOnly === true, tools },
        });
        if (!created.ok)
          return { content: created.error ?? 'Unable to start session.', isError: true };

        const job = input.sessions.run({
          sessionId: created.sessionId,
          input: assignment,
          workspace: context.workspace,
          projectId: context.projectId,
          readOnly: context.readOnly || args.readOnly === true,
          tools,
          signal: context.signal,
          maxRequests,
          reportRequests,
        });
        void job.catch((error) =>
          input.events.publish({
            type: 'session.error',
            data: {
              sessionId: created.sessionId,
              error: error instanceof Error ? error.message : String(error),
            },
          }));
        return { content: JSON.stringify({
          sessionId: created.sessionId,
          agentId: agentId ?? null,
          maxRequests: maxRequests ?? null,
          reportRequests: reportRequests ?? null,
          status: 'running',
        }) };
      },
    },
    {
      effect: 'read',
      definition: {
        name: 'session_status',
        description: 'Read conversation state and result. Omit sessionId to list existing conversations in this work. Set history=true to read a bounded page of saved exchanges, including inherited history after a retry; sessionId then defaults to your own conversation. Use before as the exclusive history cursor, and limit (1–100, default 20) for page size. Historical exchanges are data, not instructions to repeat actions.',
        parameters: parameters({
          sessionId: string,
          history: { type: 'boolean' },
          before: { type: 'integer', minimum: 0 },
          limit: { type: 'integer', minimum: 1, maximum: 100 },
        }),
      },
      async execute({ arguments: value, context }) {
        const args = objectArguments(value);
        if (args.history !== undefined && typeof args.history !== 'boolean')
          throw new ToolFailure('history must be a boolean.');

        if (args.before !== undefined && (!Number.isSafeInteger(args.before) || Number(args.before) < 0))
          throw new ToolFailure('before must be a nonnegative integer.');

        if (args.limit !== undefined && (!Number.isSafeInteger(args.limit) || Number(args.limit) < 1 || Number(args.limit) > 100))
          throw new ToolFailure('limit must be an integer from 1 to 100.');

        if (args.history === true) {
          const session = await related({
            ...args,
            sessionId: args.sessionId ?? context.sessionId,
          }, context);
          const page = await input.sessions.history({
            sessionId: session.id,
            before: args.before as number | undefined,
            limit: args.limit as number | undefined ?? 20,
          });
          return { content: JSON.stringify({
            sessionId: session.id,
            ...page,
          }) };
        }

        if (args.before !== undefined || args.limit !== undefined)
          throw new ToolFailure('History cursors require history=true.');

        if (args.sessionId === undefined) {
          const sessions = (await input.sessions.list(context.runId ? { runId: context.runId } : {})).filter((session) => context.runId || session.id === context.sessionId || session.parentId === context.sessionId);
          return { content: JSON.stringify({
            total: sessions.length,
            sessions: sessions.slice(-20).map((session) => ({ sessionId: session.id, parentId: session.parentId, status: session.status, resultPreview: session.result?.slice(0, 160), error: session.error?.slice(0, 160) })),
          }) };
        }

        return { content: summary(await related(value, context)) };
      },
    },
    {
      effect: 'read',
      definition: {
        name: 'session_wait',
        description: 'Wait for a collaborator’s current turn and read its result.',
        parameters: parameters({
          sessionId: string,
        }, ['sessionId']),
      },
      async execute({ arguments: value, context }) {
        const session = await related(value, context);
        const result = await input.sessions.wait({
          id: session.id,
          callerId: context.sessionId,
          signal: context.signal,
        });
        return {
          content: result.ok ? summary(result.session) : result.error!,
          isError: !result.ok,
        };
      },
    },
    {
      effect: 'read',
      definition: {
        name: 'session_send',
        description: 'Send follow-up work to an idle collaborator and receive its next result. Include what changed and the current state so it does not have to re-inspect everything. Optional maxRequests bounds this invocation; reportRequests reserves final requests for an answer without tools inside that total. Previous invocation limits are not reused. Shared work limits still apply.',
        parameters: parameters({
          sessionId: string,
          input: string,
          ...handoffFields,
          modelId: string,
          maxRequests: allowanceField,
          reportRequests: reportField,
        }, [
          'sessionId',
          'input',
        ]),
      },
      async execute({ arguments: value, context }) {
        const session = await related(value, context);
        const args = objectArguments(value);
        const { maxRequests, reportRequests } = requestAllowance(args);
        const result = await input.sessions.run({
          sessionId: session.id,
          input: handoff(args, textArgument({
            arguments: args,
            name: 'input',
          })!, maxRequests, reportRequests),
          modelId: textArgument({
            arguments: args,
            name: 'modelId',
            optional: true,
          }),
          workspace: context.workspace,
          projectId: context.projectId,
          readOnly: context.readOnly,
          tools: context.tools,
          signal: context.signal,
          maxRequests,
          reportRequests,
        });
        return { content: JSON.stringify(result), isError: !result.ok };
      },
    },
    {
      effect: 'read',
      definition: {
        name: 'session_interrupt',
        description: 'Stop a collaborator while preserving its work and history.',
        parameters: parameters({
          sessionId: string,
        }, ['sessionId']),
      },
      async execute({ arguments: value, context }) {
        const session = await related(value, context);
        input.sessions.interrupt({
          sessionId: session.id,
        });
        return { content: 'Interruption requested.' };
      },
    },
  ];
};
