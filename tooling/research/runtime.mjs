import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);

/** Reads an immutable local Git revision into an owned research directory, without checkout or install. */
export const archivedRuntime = async ({ repo, revision, directory }) => {
  const runtime = path.join(directory, 'runtime');
  await fs.mkdir(runtime, {
    recursive: true,
  });
  const archive = path.join(directory, 'runtime.tar');
  await exec('git', ['archive', '--format=tar', '--output', archive, revision, 'modules', 'agent', 'shared', 'package.json'], {
    cwd: repo,
  });
  await exec('tar', ['-xf', archive, '-C', runtime]);
  await fs.symlink(path.join(repo, 'node_modules'), path.join(runtime, 'node_modules'), 'dir');
  return runtime;
};
