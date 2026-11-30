import type { Projects } from '#modules/projects';
import { objectArguments, textArgument, ToolFailure, type Tool } from '#modules/tools';
import { commandFailed, commandObservation, type Commands } from './command.ts';

/** Exposes shell work through the same isolated process interface used by file tools. */
export const commandTools = (input: { commands: Commands; projects: Projects }): Tool[] => [false, true].map(
  (readOnly) =>
    ({
      effect: readOnly ? 'read' : 'command',
      definition: {
        name: readOnly ? 'command_read' : 'command',
        description: readOnly
          ? 'Run a read-only SHELL command. All filesystem writes are blocked, including workspace caches and $TMPDIR scratch files. Use read_file for file contents. Tests, linters, type checks and builds may write caches: use verification_run when available. A read-only invocation cannot grant write access. Supply command, not path/line/count.'
          : 'For tests, lint, type checks and builds prefer verification_run. This tool runs general shell work in the current workspace; its exitCode is the whole shell status, not each checker status. Earlier failures can be hidden by a successful pipeline tail or echo. Use $TMPDIR for scratch files; do not assume /tmp or guessed absolute paths are writable. A nonzero exit returns output without ending the task.',
        parameters: {
          type: 'object',
          properties: {
            command: { type: 'string' },
            timeoutMs: { type: 'integer', minimum: 1 },
            allowNetwork: { type: 'boolean' },
          },
          required: ['command'],
          additionalProperties: false,
        },
      },
      async execute({ arguments: value, context }) {
        const args = objectArguments(value);
        if (args.command === undefined && args.path !== undefined)
          throw new ToolFailure('This tool runs shell commands. Use read_file with path, line and count to read a file.');

        const command = textArgument({
          arguments: args,
          name: 'command',
        })!;
        if (
          args.timeoutMs !== undefined &&
          (!Number.isSafeInteger(args.timeoutMs) || Number(args.timeoutMs) < 1)
        )
          throw new ToolFailure('timeoutMs must be a positive integer.');

        if (args.allowNetwork !== undefined && typeof args.allowNetwork !== 'boolean')
          throw new ToolFailure('allowNetwork must be a boolean.');

        const project = context.projectId
          ? await input.projects.get({
              id: context.projectId,
            })
          : undefined;
        const effectiveReadOnly = readOnly || context.readOnly === true;
        const result = await input.commands.run({
          workspace: context.workspace,
          source: project?.root,
          argv: ['/bin/sh', '-c', command],
          readOnly: effectiveReadOnly,
          allowNetwork: args.allowNetwork === undefined ? !readOnly : args.allowNetwork === true,
          timeoutMs: args.timeoutMs as number | undefined,
          signal: context.signal,
        });
        const failed = commandFailed(result);
        return {
          content: JSON.stringify({
            ...result,
            exitCodeScope: 'shell',
            ...(!effectiveReadOnly ? { hint: 'exitCode describes the whole shell, not each command in it. For tests, lint, type checks and builds prefer verification_run; a successful tail or echo does not prove the checker passed.' } : {}),
            ...(effectiveReadOnly ? { readOnly: true } : {}),
            ...(effectiveReadOnly && failed
              ? { hint: context.readOnly
                  ? 'This invocation forbids writes. Report checks requiring caches or scratch writes as blocked.'
                  : 'Read-only execution blocks all writes. For checks requiring caches or scratch files, use an authorized verification_run or command invocation when available.' }
              : {}),
          }),
          isError: failed,
          exitCode: result.exitCode,
          command: commandObservation({
            command,
            result,
            readOnly: effectiveReadOnly,
          }),
        };
      },
    }) as Tool,
);
