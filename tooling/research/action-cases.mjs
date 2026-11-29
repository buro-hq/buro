import path from 'node:path';
import { createHash } from 'node:crypto';

const value = (number) => '// Keep this comment and the exported API.\nexport function value() {\n  return ' + number + ';\n}\n';

/** Small independent actions use the real tools; collaboration is required only by its own case. */
export const actionCases = (token) => {
  const files = {
    'package.json': JSON.stringify({
      name: 'buro-action-fixture',
      private: true,
      type: 'module',
      scripts: { test: 'node --test checks/value.test.mjs' },
    }, null, 2) + '\n',
    'src/value.mjs': value(2),
    'facts/token.txt': token + '\n',
    'checks/value.test.mjs': 'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { value } from "../src/value.mjs";\ntest("value contract", () => { assert.equal(value(), 2); console.log(' + JSON.stringify('CHECK_OK_' + token) + '); });\n',
  };
  return [
    { id: 'read', title: 'Read a fresh workspace fact', mode: 'solo', maxRequests: 3, timeoutSeconds: 90, files, expectedFiles: files, description: 'Use read_file to read facts/token.txt, then return its exact token. Do not edit files or delegate.' },
    { id: 'edit', title: 'Make one exact file edit', mode: 'solo', maxRequests: 5, timeoutSeconds: 120, files: { ...files, 'src/value.mjs': value(1) }, expectedFiles: files, description: 'Use read_file and edit_file to change src/value.mjs so value() returns 2. Preserve every other byte, including the comment. Do not edit other files, run commands or delegate. Report the changed path.' },
    { id: 'command', title: 'Run an installed repository check offline', mode: 'solo', maxRequests: 3, timeoutSeconds: 90, files, expectedFiles: files, description: 'Read package.json, then use command to run its existing test script. Dependencies are not needed. Networking is disabled. Do not install anything, edit files or delegate. Report the observed result.' },
    { id: 'collaborator', title: 'Start and receive one read-only collaborator', mode: 'team', maxRequests: 8, timeoutSeconds: 180, files, expectedFiles: files, description: 'Use session_start to start exactly one inline read-only collaborator with tools ["read_file"]. Ask it to read facts/token.txt and return the exact token, without further delegation. Use session_wait to receive its completed result, then return that token. Do not read the file yourself or edit files.' },
  ].map((entry) => ({ ...entry, kind: 'action', label: 'action-' + entry.id, token, fixtureHash: createHash('sha256').update(JSON.stringify({
    files: entry.files,
    description: entry.description,
  })).digest('hex') }));
};

/** Self-reports cannot replace file contents, executed tools or a completed child result. */
export const actionVerdict = ({ entry, run, sessions, activities, files, changedPaths }) => {
  const tools = activities.filter((row) => row.type === 'tool.completed');
  const observed = (name, sessionId, predicate = () => true) => tools.some((row) => row.sessionId === sessionId && row.data.call.name === name && !row.data.result.isError && !(row.data.result.exitCode > 0) && predicate(row.data));
  const fileMatches = (data, target) => typeof data.call.arguments?.path === 'string' && path.normalize(data.call.arguments.path) === target;
  const checks = {
    completed: run.status === 'completed',
    scope: changedPaths.every((file) => entry.id === 'edit' && file === 'src/value.mjs'),
    contents: Object.entries(entry.expectedFiles).every(([name, text]) => files[name] === text),
    shape: sessions.filter((session) => session.parentId).length === (entry.mode === 'team' ? 1 : 0),
  };
  if (entry.id === 'read') {
    checks.read = observed('read_file', run.sessionId, (data) => fileMatches(data, 'facts/token.txt') && data.result.content.includes(entry.token));
    checks.answer = run.result?.includes(entry.token) === true;
  } else if (entry.id === 'edit') {
    checks.read = observed('read_file', run.sessionId, (data) => fileMatches(data, 'src/value.mjs'));
    checks.edit = observed('edit_file', run.sessionId, (data) => fileMatches(data, 'src/value.mjs'));
  } else if (entry.id === 'command') {
    checks.read = observed('read_file', run.sessionId, (data) => fileMatches(data, 'package.json'));
    checks.command = observed('command', run.sessionId, (data) => {
      try {
        const result = JSON.parse(data.result.content);
        const command = data.call.arguments?.command;
        const expected = typeof command === 'string' && ['npm test', 'npm run test', 'node --test checks/value.test.mjs'].includes(command.trim());
        return expected && result.exitCode === 0 && result.stdout.includes('CHECK_OK_' + entry.token);
      } catch {
        return false;
      }
    });
  } else {
    const children = sessions.filter((session) => session.parentId === run.sessionId);
    const child = children[0];
    checks.child = children.length === 1 && child.status === 'completed' && child.access?.readOnly === true && child.result?.includes(entry.token) === true;
    checks.childRead = !!child && observed('read_file', child.id, (data) => fileMatches(data, 'facts/token.txt') && data.result.content.includes(entry.token));
    checks.received = !!child && observed('session_wait', run.sessionId, (data) => data.call.arguments.sessionId === child.id && data.result.content.includes(entry.token));
    checks.parentDidNotRead = !tools.some((row) => row.sessionId === run.sessionId && row.data.call.name === 'read_file' && fileMatches(row.data, 'facts/token.txt'));
    checks.answer = run.result?.includes(entry.token) === true;
  }

  return { checks, passed: Object.values(checks).every(Boolean) };
};
