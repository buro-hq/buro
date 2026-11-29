import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { ExperimentBudget } from '../../tooling/research/experiment-budget.mjs';
import { efficiencyFixtures, completedHistory, verifyFixture } from '../../tooling/research/efficiency-fixtures.mjs';
import { SandboxedCommands } from '../../modules/commands/sandboxed-commands.ts';

test('experiment allowance reserves concurrent and unknown calls and only releases reported unused spend', () => {
  const budget = new ExperimentBudget({
    usd: 0.004,
    maxRequests: 3,
    rates: { inputPerMillion: 0.3, cachedInputPerMillion: 0.006, outputPerMillion: 1.2 },
  });
  const input = { bytes: 100, outputTokens: 100, contextTokens: 100 };
  const first = budget.reserve(input);
  assert.throws(() => budget.reserve(input), /allowance/);
  assert.equal(budget.requests.length, 1, 'A blocked request was never dispatched.');
  budget.settle(first, {
    inputTokens: 100,
    cachedInputTokens: 0,
    outputTokens: 20,
  });
  const second = budget.reserve(input);
  const allocated = budget.allocatedUsd;
  budget.settle(second, undefined);
  assert.equal(budget.allocatedUsd, allocated, 'Missing usage cannot release a reservation.');
  assert.throws(() => budget.reserve(input), /allowance/);
  assert.equal(budget.report().unknownUsageRequests, 1);
  assert.ok(budget.allocatedUsd <= budget.usd);
  const physical = new ExperimentBudget({
    usd: 1,
    maxRequests: 1,
    rates: { inputPerMillion: 0, outputPerMillion: 0 },
  });
  physical.settle(physical.reserve(input), {
    inputTokens: 0,
    outputTokens: 0,
  });
  assert.throws(() => physical.reserve(input), /allowance/);
  assert.throws(() => new ExperimentBudget({
    usd: 1,
    maxRequests: 1,
    rates: {},
  }), /rates/);
});

test('matrix plan covers paired modes, tasks and histories without opening a saved connection', async () => {
  const script = fileURLToPath(new URL('../../tooling/research/matrix-efficiency.mjs', import.meta.url));
  const result = await promisify(execFile)(process.execPath, [script], {
    cwd: os.tmpdir(),
  });
  const plan = JSON.parse(result.stdout);
  assert.equal(plan.paid, false);
  assert.equal(plan.cases.length, 16);
  for (const fixture of efficiencyFixtures)
    for (const history of ['short', 'long'])
      for (const mode of ['solo', 'team'])
        assert.equal(plan.cases.filter((entry: { fixtureId: string; history: string; mode: string }) => entry.fixtureId === fixture.id && entry.history === history && entry.mode === mode).length, 2);
  assert.ok(Buffer.byteLength(JSON.stringify(completedHistory())) > 65536);
});

test('repository study plans repeated solo/team cases and refuses live inference without explicit inputs', async () => {
  const script = fileURLToPath(new URL('../../tooling/research/repository-efficiency.mjs', import.meta.url));
  const exec = promisify(execFile);
  const { stdout } = await exec(process.execPath, [script], {
    cwd: os.tmpdir(),
  });
  const result = JSON.parse(stdout);
  assert.equal(result.paid, false);
  assert.equal(result.plan.length, 12);
  for (const fixture of ['connection-admission', 'native-lifecycle', 'verification-fail-fast'])
    for (const mode of ['solo', 'team'])
      assert.equal(result.plan.filter((row: { fixtureId: string; mode: string }) => row.fixtureId === fixture && row.mode === mode).length, 2);
  await assert.rejects(exec(process.execPath, [script, '--live'], {
    cwd: os.tmpdir(),
  }), /immutable revision is required/);
});

test('independent matrix oracles reject original defects and accept immutable contract implementations', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'buro-matrix-oracles-'));
  const commands = new SandboxedCommands();
  t.after(async () => {
    await commands.close();
    await fs.rm(directory, {
      recursive: true,
      force: true,
    });
  });
  const solutions = [
    {
      'src/priority.mjs': 'export const priorityOf = task => task.priority ?? 2;',
      'src/queue.mjs': 'import {priorityOf} from "./priority.mjs"; export const selectReady = (tasks, completedIds=[]) => { const done=new Set(completedIds); return tasks.filter(task=>!done.has(task.id)&&(task.dependsOn??[]).every(id=>done.has(id))).sort((a,b)=>priorityOf(b)-priorityOf(a)); };',
    },
    {
      'src/normalize.mjs': 'export const normalizeId=id=>id.trim().toLowerCase();',
      'src/lines.mjs': 'import {normalizeId} from "./normalize.mjs"; export function mergeLines(lines){const result=new Map(); for(const line of lines){const id=normalizeId(line.id); result.set(id,(result.get(id)??0)+line.quantity);} return [...result].map(([id,quantity])=>({id,quantity}));}',
      'src/quote.mjs': 'import {mergeLines} from "./lines.mjs"; export function quote(lines,catalog,discountPercent=0){const subtotalCents=mergeLines(lines).reduce((sum,line)=>sum+(Object.hasOwn(catalog,line.id)?catalog[line.id]*line.quantity:0),0); const discountCents=Math.floor(subtotalCents*discountPercent/100); const net=subtotalCents-discountCents; const shippingCents=net===0||net>=5000?0:499; return {subtotalCents,discountCents,shippingCents,totalCents:net+shippingCents};}',
    },
  ];
  for (const [index, fixture] of efficiencyFixtures.entries()) {
    const workspace = path.join(directory, String(index));
    for (const [file, content] of Object.entries(fixture.files)) {
      await fs.mkdir(path.dirname(path.join(workspace, file)), {
        recursive: true,
      });
      await fs.writeFile(path.join(workspace, file), content);
    }
    const broken = await verifyFixture({
      workspace,
      commands,
      fixture,
    });
    assert.ok(broken.passed < broken.total, fixture.id);
    for (const [file, content] of Object.entries(solutions[index]))
      await fs.writeFile(path.join(workspace, file), content);
    const corrected = await verifyFixture({
      workspace,
      commands,
      fixture,
    });
    assert.equal(corrected.passed, corrected.total, JSON.stringify(corrected));
  }
});

test('completion comparison is paired and stays free until immutable arms and live inputs are explicit', async () => {
  const script = fileURLToPath(new URL('../../tooling/research/completion-efficiency.mjs', import.meta.url));
  const exec = promisify(execFile);
  const { stdout } = await exec(process.execPath, [script], {
    cwd: os.tmpdir(),
  });
  const result = JSON.parse(stdout);
  assert.equal(result.paid, false);
  assert.equal(result.plan.length, 8);
  for (const fixture of ['connection-admission', 'verification-fail-fast'])
    for (const mode of ['solo', 'team']) {
      const pair = result.plan.filter((row: { fixtureId: string; mode: string }) => row.fixtureId === fixture && row.mode === mode);
      assert.deepEqual(new Set(pair.map((row: { arm: string }) => row.arm)), new Set(['baseline', 'candidate']));
    }
  await assert.rejects(exec(process.execPath, [script, '--live'], {
    cwd: os.tmpdir(),
  }), /Immutable source, baseline and candidate/);
});

test('local RTX validation plans bounded solo/team work and refuses incomplete or public live targets', async () => {
  const script = fileURLToPath(new URL('../../tooling/research/rtx-validation.mjs', import.meta.url));
  const exec = promisify(execFile);
  const { stdout } = await exec(process.execPath, [script], {
    cwd: os.tmpdir(),
  });
  const result = JSON.parse(stdout);
  assert.equal(result.live, false);
  assert.deepEqual(result.plan.map((entry: { mode: string }) => entry.mode), ['solo', 'team']);
  assert.equal(result.protocol.physicalRequestLimit, result.protocol.sharedRequestLimit * 2 + 3);
  assert.equal(result.protocol.retries, 0);
  assert.equal(result.protocol.capacity, 1);
  const solo = JSON.parse((await exec(process.execPath, [script, '--mode=solo'], {
    cwd: os.tmpdir(),
  })).stdout);
  assert.equal(solo.plan.length, 1);
  assert.equal(solo.protocol.physicalRequestLimit, 23);
  const actions = JSON.parse((await exec(process.execPath, [script, '--suite=actions'], {
    cwd: os.tmpdir(),
  })).stdout);
  assert.deepEqual(actions.plan.map((entry: { id: string }) => entry.id), ['read', 'edit', 'command', 'collaborator']);
  assert.equal(actions.protocol.physicalRequestLimit, 22);
  assert.equal(actions.protocol.outputTokens, 2048);
  const workflow = JSON.parse((await exec(process.execPath, [script, '--suite=workflow'], {
    cwd: os.tmpdir(),
  })).stdout);
  assert.equal(workflow.plan.length, 4);
  assert.equal(workflow.protocol.physicalRequestLimit, 47);
  await assert.rejects(exec(process.execPath, [script, '--live', '--transport=llama-cpp', '--source=HEAD', '--revision=HEAD', '--endpoint=http://192.168.1.2:18081/v1/', '--model=fixture'], {
    cwd: os.tmpdir(),
  }), /explicit private credential and observed GPU profile/);
  await assert.rejects(exec(process.execPath, [script, '--live'], {
    cwd: os.tmpdir(),
  }), /Immutable source and runtime/);
  await assert.rejects(exec(process.execPath, [script, '--live', '--source=HEAD', '--revision=HEAD', '--endpoint=https://example.invalid', '--model=fixture'], {
    cwd: os.tmpdir(),
  }), /explicit private IPv4 HTTP root endpoint/);
});
