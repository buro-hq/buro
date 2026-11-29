import type { Projects } from '../projects/project.ts';
import { objectArguments, textArgument } from '../tools/arguments.ts';
import { ToolFailure, type Tool } from '../tools/tool.ts';
import type { Commands } from './command.ts';

/** Exposes shell work through the same isolated process interface used by file tools. */
export const commandTools = (input: { commands: Commands; projects: Projects }): Tool[] => [false, true].map(
  (readOnly) =>
    ({
      effect: readOnly ? 'read' : 'command',
      definition: {
        name: readOnly ? 'command_read' : 'command',
        description: readOnly
          ? 'Run a read-only SHELL command. Supply command, not path/line/count. For reading a file use read_file. Workspace writes are blocked by the OS sandbox. Use $TMPDIR for scratch files; do not assume /tmp is writable.'
          : 'Run a shell command in the current workspace. For verification prefer verification_run: this ordinary shell command does not stop on earlier failures or detect failures hidden by a successful pipeline tail. Use $TMPDIR for scratch files; do not assume /tmp or guessed absolute paths are writable. A nonzero exit returns output without ending the task.',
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
        const result = await input.commands.run({
          workspace: context.workspace,
          source: project?.root,
          argv: ['/bin/sh', '-c', command],
          readOnly: readOnly || context.readOnly,
          allowNetwork: args.allowNetwork === undefined ? !readOnly : args.allowNetwork === true,
          timeoutMs: args.timeoutMs as number | undefined,
          signal: context.signal,
        });
        return {
          content: JSON.stringify(result),
          isError: !!result.error || result.exitCode !== 0,
          exitCode: result.exitCode,
          command: { command, exitCode: result.exitCode, failed: !!result.error || result.exitCode !== 0 },
        };
      },
    }) as Tool,
);
