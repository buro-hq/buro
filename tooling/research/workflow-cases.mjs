import { createHash } from 'node:crypto';
import path from 'node:path';
import { actionCases } from './action-cases.mjs';

/** A complete small repair exposes its real package scripts and has independent final checks. */
export const workflowCases = (token) => {
  const base = actionCases(token).find((entry) => entry.id === 'edit');
  const files = {
    ...base.files,
    'README.md': '# Value fixture\n\nThe source module exports value(). It must return 2.\nUse package.json for the installed test and lint commands. No dependencies are required.\n',
    'package.json': JSON.stringify({
      name: 'buro-workflow-fixture',
      private: true,
      type: 'module',
      scripts: { test: 'node --test checks/value.test.mjs', lint: 'node checks/style.mjs' },
    }, null, 2) + '\n',
    'checks/style.mjs': 'import fs from "node:fs";\nimport assert from "node:assert/strict";\nconst source = fs.readFileSync("src/value.mjs", "utf8");\nassert.doesNotMatch(source, /[ \\t]+$/m);\nassert.match(source, /return \\d+;/);\nconsole.log(' + JSON.stringify('STYLE_OK_' + token) + ');\n',
  };
  return [1, 2].flatMap((repeat) => ['solo', 'team'].map((mode) => {
    const description = 'Fix value() in src/value.mjs so it returns 2. Change only the returned number from 1 to 2 and preserve every other byte, including the comment and unrelated files. Read the project documentation and use its existing package scripts to verify both behavior and style. Do not edit check files, add dependencies, use the network or commit. Finish with the changed path and observed check results. ' + (mode === 'solo' ? 'Implement directly without collaborators.' : 'Use exactly one read-only collaborator to inspect the implementation and identify the cause independently, without nested delegation. You implement the correction, receive the collaborator’s completed findings, and verify the final code.');
    return { id: mode + '-' + repeat, label: 'workflow-' + mode + '-' + repeat, kind: 'workflow', mode, repeat, token, title: 'Repair and verify a small project', description, files, expectedFiles: { ...files, 'src/value.mjs': base.expectedFiles['src/value.mjs'] }, maxRequests: mode === 'solo' ? 10 : 12, timeoutSeconds: mode === 'solo' ? 180 : 240, fixtureHash: createHash('sha256').update(JSON.stringify({
      files,
      description,
    })).digest('hex') };
  }));
};

/** A successful flow needs real checks and actual collaboration when that mode was requested. */
export const workflowVerdict = ({ entry, run, sessions, activities, files, changedPaths }) => {
  const tools = activities.filter((row) => row.type === 'tool.completed');
  const checks = {
    completed: run.status === 'completed',
    scope: changedPaths.every((name) => name === 'src/value.mjs'),
    contents: Object.entries(entry.expectedFiles).every(([name, text]) => files[name] === text),
    shape: sessions.filter((session) => session.parentId).length === (entry.mode === 'team' ? 1 : 0),
  };
  const observed = (marker) => tools.some((row) => {
    const { call, result } = row.data;
    const command = result.command?.command ?? call.arguments?.command;
    if (typeof command !== 'string' || result.isError || result.exitCode !== 0)
      return false;

    const parts = command.trim().split(/\s*&&\s*/);
    const allowed = ['npm test', 'npm run test', 'npm run lint', 'node --test checks/value.test.mjs', 'node checks/style.mjs'];
    if (run.workspace)
      allowed.push(`node --test ${path.join(run.workspace, 'checks/value.test.mjs')}`, `node ${path.join(run.workspace, 'checks/style.mjs')}`);

    return parts.length > 0 && parts.every((part) => allowed.includes(part)) && result.content.includes(marker + entry.token);
  });
  checks.test = observed('CHECK_OK_');
  checks.lint = observed('STYLE_OK_');
  if (entry.mode === 'team') {
    const child = sessions.find((session) => session.parentId === run.sessionId);
    checks.childCompleted = child?.status === 'completed' && child.access?.readOnly === true;
    checks.childRead = !!child && tools.some((row) => row.sessionId === child.id && row.data.call.name === 'read_file' && ['src/value.mjs', './src/value.mjs'].includes(row.data.call.arguments?.path) && !row.data.result.isError);
    checks.received = !!child && tools.some((row) => row.sessionId === run.sessionId && row.data.call.name === 'session_wait' && row.data.call.arguments.sessionId === child.id && !row.data.result.isError && row.data.result.content.includes('completed'));
  }

  return { checks, passed: Object.values(checks).every(Boolean) };
};
