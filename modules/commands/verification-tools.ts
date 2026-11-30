import type { Projects } from '#modules/projects';
import { captureGitTree } from '#modules/repositories';
import type { RecordStore } from '#modules/storage';
import { objectArguments, textArgument, ToolFailure, type Tool, type ToolContext, type ToolResult } from '#modules/tools';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { commandFailed, commandObservation, type Commands } from './command.ts';

/** A successful local check is reusable only for its captured code and environment. */
export interface Verification {
  id: string;
  workspace: string;
  command: string;
  tree: string;
  environment: string;
  result: ToolResult;
  createdAt: string;
}

const hash = (value: string): string => createHash('sha256').update(value).digest('hex');

/** Local dependency receipts are included even when node_modules is Git-ignored. */
const environment = async (workspace: string): Promise<string> => {
  const receipts = await Promise.all(['node_modules/.package-lock.json', '.pnp.cjs', '.yarn/install-state.gz'].map(async (file) => {
    try {
      return hash(await fs.readFile(path.join(workspace, file), 'utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT')
        return '';

      throw error;
    }
  }));
  return hash(JSON.stringify([process.versions, process.execPath, process.platform, process.arch, process.env.PATH, receipts]));
};

/** Reuse is explicit; external-state checks and checks of undeclared ignored inputs must run fresh. */
export const verificationTools = (input: {
  store: RecordStore<Verification>;
  commands: Commands;
  projects: Projects;
}): Tool[] => {
  const state = async (context: ToolContext) => ({
    workspace: await fs.realpath(context.workspace),
    tree: await captureGitTree({
      workspace: context.workspace,
      base: 'HEAD',
      signal: context.signal,
    }),
    environment: await environment(context.workspace),
  });
  return [
    {
      effect: 'read',
      definition: {
        name: 'verification_list',
        description: 'List successful local checks for the current workspace, with concise command previews. Current code and dependency/runtime fingerprints are checked. Pass a returned id as verificationId to verification_run with reuse=true to reuse a current result or run that saved command fresh if stale. Keep independent review judgment. Network or other external state is not captured.',
        parameters: { type: 'object', properties: {}, additionalProperties: false },
      },
      async execute({ context }) {
        const current = await state(context);
        const records = await input.store.list({
          where: { workspace: current.workspace },
        });
        return { content: JSON.stringify(records.slice(-20).map(({ result, command, ...record }) => ({ ...record, command: command.slice(0, 180), commandBytes: Buffer.byteLength(command), exitCode: result.exitCode, current: record.tree === current.tree && record.environment === current.environment }))) };
      },
    },
    {
      effect: 'command',
      definition: {
        name: 'verification_run',
        description: 'Use for tests, lint, type checks and builds. Run a local check with network disabled and bash pipefail/errexit, so a failed pipeline is not hidden by a successful tail or echo. Read the returned exitCode and output before reporting a check passed. Use $TMPDIR for scratch files, not /tmp. Set reuse=true only for checks determined by workspace code, dependency receipts and the captured runtime. Other ignored files, external tools/state and environment-sensitive checks require a fresh run. Successful unchanged checks can be reused across collaborators; ordinary commands are never cached.',
        parameters: { type: 'object', properties: { command: { type: 'string' }, verificationId: { type: 'string' }, reuse: { type: 'boolean' }, timeoutMs: { type: 'integer', minimum: 1 } }, additionalProperties: false },
      },
      async execute({ arguments: value, context }) {
        const args = objectArguments(value);
        const requestedCommand = textArgument({
          arguments: args,
          name: 'command',
          optional: true,
        });
        const verificationId = textArgument({
          arguments: args,
          name: 'verificationId',
          optional: true,
        });
        if ((!requestedCommand && !verificationId) || (requestedCommand && verificationId))
          throw new ToolFailure('Supply exactly one of command or verificationId.');

        if (verificationId && args.reuse !== true)
          throw new ToolFailure('Using verificationId requires explicit reuse=true.');

        if (args.reuse !== undefined && typeof args.reuse !== 'boolean')
          throw new ToolFailure('reuse must be a boolean.');

        if (args.timeoutMs !== undefined && (!Number.isSafeInteger(args.timeoutMs) || Number(args.timeoutMs) < 1))
          throw new ToolFailure('timeoutMs must be a positive integer.');

        const before = await state(context);
        const prior = verificationId ? await input.store.get(verificationId) : undefined;
        if (verificationId && (!prior || prior.workspace !== before.workspace))
          throw new ToolFailure('No such verification in this workspace.');

        const command = requestedCommand ?? prior!.command;
        const id = hash(JSON.stringify([before, command]));
        const saved = args.reuse === true ? await input.store.get(id) : undefined;
        if (saved)
          return { ...saved.result, command: { ...saved.result.command, command, exitCode: saved.result.exitCode, failed: !!saved.result.isError, verificationId: id, reused: true, tree: saved.tree, unchanged: true }, content: JSON.stringify({
            verification: id,
            reused: true,
            tree: saved.tree,
            output: saved.result.content,
          }) };

        await input.store.delete(id);
        const project = context.projectId
          ? await input.projects.get({
              id: context.projectId,
            })
          : undefined;
        const outcome = await input.commands.run({
          workspace: context.workspace,
          source: project?.root,
          argv: ['/bin/bash', '-o', 'pipefail', '-e', '-c', command],
          readOnly: context.readOnly,
          allowNetwork: false,
          timeoutMs: args.timeoutMs as number | undefined,
          signal: context.signal,
        });
        const result: ToolResult = { content: JSON.stringify(outcome), isError: commandFailed(outcome), exitCode: outcome.exitCode, command: commandObservation({
          command,
          result: outcome,
          readOnly: context.readOnly === true,
        }) };
        let unchanged: boolean | undefined;
        let note: string | undefined;
        try {
          const after = await state(context);
          unchanged = before.tree === after.tree && before.environment === after.environment;
          if (!result.isError && unchanged && !outcome.truncated)
            await input.store.save({
              id,
              ...before,
              command,
              result,
              createdAt: new Date().toISOString(),
            });
        } catch {
          // Cache metadata is optional after the actual command has already completed.
          note = 'The observed check result was preserved, but a reusable verification receipt could not be confirmed.';
        }

        return { ...result, command: { ...result.command!, verificationId: id, reused: false, tree: before.tree, unchanged }, content: JSON.stringify({
          verification: id,
          reused: false,
          unchanged,
          ...(note ? { note } : {}),
          output: result.content,
        }) };
      },
    },
  ];
};
