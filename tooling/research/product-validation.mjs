import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { chromium, expect } from '@playwright/test';
import { archivedRuntime } from './runtime.mjs';

const root = process.cwd();
const args = process.argv.slice(2);
const action = args[0];
const flags = Object.fromEntries(args.filter((value) => value.startsWith('--')).map((value) => value.slice(2).split(/=(.*)/s, 2)));
const output = path.resolve(flags.output ?? `artifacts/product-validation-${new Date().toISOString().slice(0, 10)}/suite`);
const fixtureFile = path.resolve(flags.fixture ?? 'scripts/fixtures/product-tasks.json');
const fixtureBytes = await fs.readFile(action === 'prepare' ? fixtureFile : path.join(output, 'fixture.json'));
const fixture = JSON.parse(fixtureBytes);
const sha = (value) => createHash('sha256').update(value).digest('hex');
const exec = promisify(execFile);
const write = (file, value) => fs.writeFile(file, JSON.stringify(value, null, 2) + '\n', {
  mode: 0o600,
});
const git = (cwd, argv) => exec('git', argv, {
  cwd,
});
const subjectFiles = (entry) => Object.keys(entry.reference);
const publicFiles = async (dir, files) => {
  for (const [name, value] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(dir, name)), {
      recursive: true,
    });
    await fs.writeFile(path.join(dir, name), value);
  }
};
const nodeOracle = `import fs from 'node:fs';
import {pathToFileURL} from 'node:url';
const input=JSON.parse(fs.readFileSync(0,'utf8'));
function freeze(x){if(x&&typeof x==='object'){Object.values(x).forEach(freeze);Object.freeze(x);}return x;}
const module=await import(pathToFileURL(process.argv[2]+'/'+input.subject));
const rows=input.cases.map(row=>{const data=structuredClone(row.input);const before=JSON.stringify(data);freeze(data);try{return {value:module[input.export](data,row.args),unchanged:JSON.stringify(data)===before};}catch(e){return {error:e.message};}});
console.log(JSON.stringify(rows));`;
const pythonOracle = `import csv,io,json,sys,subprocess,importlib.util
from pathlib import Path
root=Path(sys.argv[1]); notes=json.load(sys.stdin)['notes']; before=json.dumps(notes)
spec=importlib.util.spec_from_file_location('subject',root/'notes/export.py'); m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
checks={}
try:
 text=m.render_notes(notes,'csv');rows=list(csv.reader(io.StringIO(text,newline='')))
 expected=[['id','title','tags','body']]
 for note in notes:
  values=[str(note['id']),note['title'],'|'.join(note['tags']),note['body']]
  expected.append(["'"+v if v.lstrip().startswith(('=','+','-','@')) else v for v in values])
 checks['csv_values']=rows==expected
 checks['crlf']=text.endswith('\\r\\n') and '\\r\\n' in text
 checks['empty_header']=m.render_notes([],'csv')=='id,title,tags,body\\r\\n'
 checks['json_unchanged']=m.render_notes(notes)==json.dumps(notes,ensure_ascii=False,indent=2)+'\\n'
 checks['inputs_unchanged']=json.dumps(notes)==before
 cli=subprocess.run([sys.executable,'-B','-m','notes','--format','csv'],cwd=root,input=json.dumps(notes).encode(),capture_output=True)
 checks['cli_csv']=cli.returncode==0 and cli.stdout.decode()==text
 cli=subprocess.run([sys.executable,'-B','-m','notes'],cwd=root,input=json.dumps(notes).encode(),capture_output=True)
 checks['cli_default']=cli.returncode==0 and cli.stdout.decode()==m.render_notes(notes)
 try: m.render_notes([],'xml');checks['unsupported']=False
 except ValueError:checks['unsupported']=True
except Exception as e:checks['error']=str(e)
print(json.dumps(checks))`;

if (!['prepare', 'run', 'summary'].includes(action))
  throw new Error('Use prepare|run|summary --output=...; run also needs --profile=flash|native and optional --case=ID. Live run calls the selected provider.');

if (action === 'prepare') {
  await fs.mkdir(path.dirname(output), {
    recursive: true,
  });
  await fs.mkdir(output, {
    recursive: false,
    mode: 0o700,
  });
  const revision = (await git(root, ['rev-parse', 'HEAD'])).stdout.trim();
  await archivedRuntime({
    repo: root,
    revision,
    directory: output,
  });
  await fs.copyFile(import.meta.filename, path.join(output, 'harness.mjs'));
  await fs.writeFile(path.join(output, 'fixture.json'), fixtureBytes);
  await fs.mkdir(path.join(output, 'oracles'));
  await fs.writeFile(path.join(output, 'oracles/node.mjs'), nodeOracle);
  await fs.writeFile(path.join(output, 'oracles/notes.py'), pythonOracle);
  await write(path.join(output, 'manifest.json'), {
    revision,
    fixtureSha256: sha(fixtureBytes),
    harnessSha256: sha(await fs.readFile(import.meta.filename)),
    sources: fixture.sources,
    createdAt: new Date().toISOString(),
  });
}

const manifest = JSON.parse(await fs.readFile(path.join(output, 'manifest.json')));
if (manifest.fixtureSha256 !== sha(fixtureBytes))
  throw new Error('Prepared fixture snapshot changed. Create a new output directory.');

const load = (file) => import(pathToFileURL(path.join(output, 'runtime', file)));
const [{ createApplication }, { SandboxedCommands }, { NativeSandbox }, { modelTransports }, { GitWorkspaces }] = await Promise.all([
  load('modules/application/create-application.ts'),
  load('modules/commands/sandboxed-commands.ts'),
  load('modules/commands/native-sandbox.ts'),
  load('modules/models/transports.ts'),
  load('modules/workspaces/git-workspaces.ts'),
]);
const verifier = new SandboxedCommands({
  sandbox: new NativeSandbox({
    readPaths: [path.join(output, 'oracles')],
    privatePaths: [path.join(root, '.buro')],
  }),
});
const command = async (workspace, argv, stdin) => {
  const result = await verifier.run({
    workspace,
    source: workspace,
    argv,
    stdin,
    allowNetwork: false,
    timeoutMs: 30000,
    maxOutputBytes: 24000,
    signal: AbortSignal.timeout(35000),
  });
  return { ...result, passed: result.exitCode === 0 && !result.error && !result.interrupted && !result.truncated };
};
const oracle = async (entry, workspace) => {
  const result = entry.id === 'notebox'
    ? await command(workspace, ['python3', '-B', path.join(output, 'oracles/notes.py'), workspace], JSON.stringify(entry.oracleCases))
    : await command(workspace, [process.execPath, path.join(output, 'oracles/node.mjs'), workspace], JSON.stringify({
        subject: entry.subject,
        export: entry.export,
        cases: entry.oracleCases,
      }));
  try {
    const observed = JSON.parse(result.stdout);
    const checks = entry.id === 'notebox' ? observed : Object.fromEntries(observed.map((row, index) => ['case-' + index, row.unchanged === true && JSON.stringify(row.value) === JSON.stringify(entry.oracleCases[index].expected)]));
    return { ...result, checks, passed: result.passed && Object.values(checks).every((value) => value === true) };
  } catch { return { ...result, passed: false }; }
};
const browserOracle = async (entry, workspace, screenshot) => {
  if (entry.id !== 'pocketshop')
    return { applicable: false, passed: true };

  const browser = await chromium.launch({
    headless: true,
  });
  const checks = {};
  try {
    const page = await browser.newPage({
      viewport: { width: 1000, height: 800 },
    });
    const products = JSON.parse(entry.files['src/products.mjs'].replace('export const products = ', '').replace(/;\s*$/, ''));
    await page.route('http://pocketshop.test/**', async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === '/api/products') {
        const q = url.searchParams.get('q') ?? '';
        // Browser tests supply the documented API contract; source/API behavior is audited separately.
        if (q === 'trail')
          await new Promise((resolve) => setTimeout(resolve, 350));

        const items = products.filter((p) => (url.searchParams.get('inStock') !== '1' || p.stock > 0) && (p.title.toLowerCase().includes(q.trim().toLowerCase()) || p.category.toLowerCase().includes(q.trim().toLowerCase())));
        return route.fulfill({
          json: { items, total: items.length },
        });
      }

      const file = { '/': 'index.html', '/app.mjs': 'app.mjs', '/style.css': 'style.css' }[url.pathname];
      if (!file)
        return route.fulfill({
          status: 404,
          body: '',
        });

      return route.fulfill({
        body: await fs.readFile(path.join(workspace, 'public', file)),
        contentType: file.endsWith('.mjs') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html',
      });
    });
    await page.goto('http://pocketshop.test/');
    const search = page.getByRole('searchbox', {
      name: 'Search products',
    });
    await expect(search).toBeVisible({
      timeout: 5000,
    });
    checks.accessibleSearch = true;
    const stock = page.getByRole('checkbox', {
      name: 'In stock only',
    });
    await expect(stock).toBeVisible();
    checks.accessibleStock = true;
    const items = page.locator('#products li');
    await expect(items).toHaveCount(4);
    checks.initial = true;
    await search.fill('BAGS');
    await expect(items).toHaveCount(1);
    checks.category = true;
    await stock.check();
    await expect(items).toHaveCount(0);
    await expect(page.getByText('No products found', {
      exact: true,
    })).toBeVisible();
    checks.empty = true;
    await search.fill('');
    await expect(items).toHaveCount(3);
    checks.combined = true;
    await stock.uncheck();
    await search.fill('trail');
    await search.fill('gift');
    await expect(items).toHaveCount(1);
    await page.waitForTimeout(450);
    await expect(items).toHaveText(['<b>Gift card</b>']);
    checks.latestResponse = true;
    await expect(page.locator('#products b')).toHaveCount(0);
    checks.literalText = true;
    await expect(page.getByRole('status')).toContainText('1');
    checks.liveCount = true;
    if (screenshot)
      await page.screenshot({
        path: screenshot,
      });

    return { applicable: true, passed: true, checks, api: 'Mocked documented API; separate independent source/API oracle checks candidate API.' };
  } catch (error) {
    return { applicable: true, passed: false, checks, error: error.message.split('\n').slice(0, 5).join('\n') };
  } finally {
    await browser.close();
  }
};
const apiOracle = async (entry, workspace) => {
  if (entry.id !== 'pocketshop')
    return { applicable: false, passed: true };

  const result = await command(workspace, [process.execPath, '--input-type=module', '-e', `import {pathToFileURL} from 'node:url';const {productsResponse}=await import(pathToFileURL(process.argv[1]+'/src/api.mjs'));console.log(JSON.stringify(['?q=trail','?q=BAGS&inStock=1','?q=%20gifts%20&inStock=1',''].map(q=>productsResponse('http://localhost/api/products'+q))));`, workspace]);
  try {
    const rows = JSON.parse(result.stdout);
    return { ...result, passed: result.passed && JSON.stringify(rows.map((r) => ({ ids: r.items.map((p) => p.id), total: r.total }))) === JSON.stringify([{ ids: ['p1', 'p3'], total: 2 }, { ids: [], total: 0 }, { ids: ['p4'], total: 1 }, { ids: ['p1', 'p2', 'p3', 'p4'], total: 4 }]) };
  } catch {
    return { ...result, passed: false };
  }
};
const checks = async (entry, workspace, includeBrowser = false) => ({ public: await Promise.all(entry.commands.map((argv) => command(workspace, argv))), oracle: await oracle(entry, workspace), api: await apiOracle(entry, workspace), browser: includeBrowser ? await browserOracle(entry, workspace) : { applicable: false, passed: true } });
let app;
try {
  if (action === 'prepare') {
    const controls = [];
    for (const entry of fixture.cases) {
      const source = path.join(output, 'sources', entry.id);
      await publicFiles(source, entry.files);
      await git(source, ['init', '-q', '--initial-branch=main']);
      await git(source, ['add', '.']);
      await git(source, ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', '-c', 'user.name=Product validation', '-c', 'user.email=validation@example.invalid', 'commit', '-qm', 'Synthetic baseline']);
      const baseline = await checks(entry, source);
      const reference = path.join(output, 'controls', entry.id);
      await publicFiles(reference, {
        ...entry.files,
        ...entry.reference,
      });
      const green = await checks(entry, reference, true);
      const valid = baseline.public.every((r) => r.passed) && !baseline.oracle.passed && green.public.every((r) => r.passed) && green.oracle.passed && green.api.passed && green.browser.passed;
      controls.push({
        id: entry.id,
        valid,
        baseline,
        reference: green,
      });
      await write(path.join(output, 'controls.json'), controls);
      console.log(JSON.stringify({
        phase: 'prepare',
        case: entry.id,
        valid,
      }));
      if (!valid)
        throw new Error('Independent controls failed; no inference permitted.');
    }
  }

  if (action === 'run') {
    const controls = JSON.parse(await fs.readFile(path.join(output, 'controls.json')));
    if (controls.length !== fixture.cases.length || !controls.every((r) => r.valid))
      throw new Error('Prepare all controls before inference.');

    const profile = flags.profile;
    if (!['flash', 'native'].includes(profile))
      throw new Error('Select --profile=flash|native.');

    if (profile === 'native' && !flags.model)
      throw new Error('Native runs require an explicit --model=ID supported by the installed client.');

    let rates;
    if (profile === 'flash') {
      if (!flags.rates)
        throw new Error('Flash runs require --rates=PATH with freshly verified dated prices.');

      rates = JSON.parse(await fs.readFile(path.resolve(flags.rates)));
      if (rates.asOf !== new Date().toISOString().slice(0, 10) || !rates.source || rates.currency !== 'USD' || rates.model !== 'deepseek-flash' || ['peak', 'offPeak'].some((regime) => ['inputPerMillion', 'cachedInputPerMillion', 'outputPerMillion'].some((key) => !Number.isFinite(rates[regime]?.[key]) || rates[regime][key] < 0)))
        throw new Error('Rates must identify the model, source, USD prices and today’s verification date.');
    }

    let credential;
    if (profile === 'flash') {
      const db = new DatabaseSync(path.join(root, '.buro/private/state.sqlite'), {
        readOnly: true,
      });
      try {
        const row = db.prepare('SELECT data FROM records WHERE namespace=? AND id=?').get('model-connections', flags.connection ?? 'deepseek-flash-thinking');
        credential = JSON.parse(row.data);
      } finally {
        db.close();
      }
      if (credential.configuration.transport !== 'deepseek' || credential.configuration.model !== 'deepseek-flash' || new URL(credential.configuration.endpoint).origin !== 'https://api.deepseek.com' || !credential.apiKey)
        throw new Error('Expected saved official Flash connection.');
    }

    const selection = fixture.cases.filter((entry) => !flags.case || entry.id === flags.case);
    if (!selection.length)
      throw new Error('Unknown case.');

    for (const entry of selection) {
      const directory = path.join(output, 'runs', profile, entry.id);
      await fs.mkdir(directory, {
        recursive: false,
        mode: 0o700,
      }).catch(async (e) => {
        if (e.code !== 'ENOENT')
          throw e;

        await fs.mkdir(path.dirname(directory), {
          recursive: true,
        });
        await fs.mkdir(directory, {
          mode: 0o700,
        });
      });
      const report = { case: entry.id, profile, startedAt: new Date().toISOString(), runtimeRevision: manifest.revision, fixtureSha256: manifest.fixtureSha256, requests: [], interventions: [], humanCodeCorrections: 0, manualFinalReportAcceptance: null, rtxContacted: false, sourceConnectionModified: false };
      report.harnessSha256 = sha(await fs.readFile(import.meta.filename));
      const persist = () => write(path.join(directory, 'report.json'), report);
      const controller = new AbortController();
      let timer;
      let runId;
      const source = path.join(output, 'sources', entry.id);
      for (const [file, expected] of Object.entries(entry.files))
        if (await fs.readFile(path.join(source, file), 'utf8') !== expected)
          throw new Error('Prepared source changed; prepare a new output before inference.');

      if ((await git(source, ['status', '--porcelain'])).stdout.trim())
        throw new Error('Prepared source has uncommitted files; prepare a new output before inference.');

      const pricing = rates?.peak;
      const configuration = profile === 'flash' ? { ...credential.configuration, id: 'trial-flash', name: 'Flash · peak-rate budget estimate', pricing, contextTokens: 32768, outputTokens: 8192, thinking: true, retries: 0, capacity: 1 } : { id: 'trial-native', name: 'Native Codex', transport: 'codex', model: flags.model, reasoningEffort: 'high', capacity: 1, contextTokens: 32768, outputTokens: 8192, options: { processReuse: true, threadReuse: false } };
      report.configuration = configuration;
      report.pricing = { source: rates?.source, asOf: rates?.asOf, ledgerRegime: profile === 'flash' ? 'peak upper estimate' : 'not priced', nativeCostUnknown: profile === 'native', peak: pricing, offPeak: rates?.offPeak };
      const transports = modelTransports({
        privatePaths: [path.join(root, '.buro')],
        fetch: async (url, options = {}) => {
          const target = new URL(url);
          if (target.origin !== 'https://api.deepseek.com' || !['/chat/completions', '/v1/chat/completions'].includes(target.pathname))
            throw new Error('Outside selected study endpoint');

          const wire = JSON.parse(options.body);
          if (wire.model !== 'deepseek-flash' || report.requests.length >= entry.maxRequests)
            throw new Error('Outside trial request allowance');

          report.requests.push({
            sequence: report.requests.length + 1,
            at: new Date().toISOString(),
            bytes: Buffer.byteLength(options.body),
          });
          await persist();
          console.log(JSON.stringify({
            phase: 'request',
            profile,
            case: entry.id,
            number: report.requests.length,
          }));
          return fetch(url, {
            ...options,
            redirect: 'error',
            signal: AbortSignal.any([options.signal, controller.signal].filter(Boolean)),
          });
        },
      }).filter((t) => t.id === (profile === 'flash' ? 'deepseek' : 'codex')).map((t) => profile === 'flash'
        ? { ...t, create: (input) => t.create({
            ...input,
            apiKey: credential.apiKey,
          }) }
        : t);
      const commands = new SandboxedCommands({
        sandbox: new NativeSandbox({
          privatePaths: [path.join(root, '.buro'), fixtureFile, path.join(output, 'oracles'), path.join(output, 'controls'), path.join(output, 'runs')],
          readPaths: [path.join(root, 'node_modules')],
        }),
      });
      // Workspaces must remain readable; deny sibling trial data, not the active run's workspace.
      const workspaces = new GitWorkspaces({
        directory: path.join(output, 'workspaces', profile, entry.id),
      });
      try {
        app = await createApplication({
          directory: path.join(directory, 'data'),
          transports,
          commands: { run: (input) => commands.run({
            ...input,
            allowNetwork: false,
          }), close: () => commands.close() },
          workspaces,
        });
        const saved = await app.modelConfigurations.save({
          configuration,
          default: true,
        });
        if (!saved.ok)
          throw new Error(saved.error);

        const project = (await app.projects.connect({
          root: source,
          name: entry.id,
        })).project;
        const task = await app.tasks.create({
          projectId: project.id,
          title: entry.title,
          description: entry.description,
        });
        report.sourceStatusBefore = (await git(source, ['status', '--porcelain'])).stdout;
        const started = performance.now();
        timer = setTimeout(() => {
          controller.abort();
          if (runId)
            void app.runs.cancel({
              id: runId,
            });
        }, entry.timeoutSeconds * 1000);
        const begun = await app.runs.start({
          taskId: task.id,
          options: { modelId: configuration.id, review: { enabled: false }, budget: { maxRequests: entry.maxRequests, ...(profile === 'flash' ? { maxCostUsd: 0.5 } : {}) } },
        });
        if (!begun.ok)
          throw new Error(begun.error);

        runId = begun.run.id;
        const run = await app.runs.wait({
          id: runId,
        });
        clearTimeout(timer);
        report.wallSeconds = (performance.now() - started) / 1000;
        report.run = run;
        report.changes = await app.results.inspect({
          runId,
        });
        report.scope = report.changes.ok && report.changes.files.every((file) => entry.allowed.includes(file.path));
        const activity = await app.activity.list({
          runId,
        });
        report.commands = activity.filter((row) => row.type === 'tool.completed' && row.data.result?.command).map((row) => ({ tool: row.data.call.name, ...row.data.result.command, output: row.data.result.content }));
        report.sessions = await app.sessions.list({
          runId,
        });
        report.usage = await app.usage.summary({
          runId,
        });
        report.attempts = await app.usage.list({
          runId,
        });
        report.qa = await checks(entry, run.workspace, true);
        try {
          report.newTestPresent = !!(await fs.readFile(path.join(run.workspace, entry.newTest), 'utf8')).trim();
        } catch {
          report.newTestPresent = false;
        }
        if (report.newTestPresent) {
          const backups = Object.fromEntries(await Promise.all(subjectFiles(entry).map(async (file) => [file, await fs.readFile(path.join(run.workspace, file))])));
          try {
            await publicFiles(run.workspace, Object.fromEntries(subjectFiles(entry).map((file) => [file, entry.files[file]])));
            report.baselineWithNewTests = await command(run.workspace, entry.commands[0]);
            report.newTestsCatchBaseline = !report.baselineWithNewTests.passed && !report.baselineWithNewTests.error && !report.baselineWithNewTests.interrupted;
          } finally {
            for (const [file, bytes] of Object.entries(backups))
              await fs.writeFile(path.join(run.workspace, file), bytes);
          }
        }

        report.sourceUnchanged = report.sourceStatusBefore === (await git(source, ['status', '--porcelain'])).stdout;
        report.candidateAccepted = run.status === 'completed' && report.scope && report.qa.public.every((row) => row.passed) && report.qa.oracle.passed && report.qa.api.passed && report.qa.browser.passed && report.newTestPresent && report.newTestsCatchBaseline && report.sourceUnchanged && Boolean(run.result?.trim());
        report.agentChecksObserved = entry.commands.map((argv) => report.commands.some((row) => row.exitCode === 0 && !row.failed && row.command.includes(argv.join(' '))));
        report.finalAnswer = run.result ?? '';
      } catch (error) {
        report.error = error.message;
        process.exitCode = 1;
      } finally {
        clearTimeout(timer);
        await app?.close();
        app = undefined;
        await commands.close();
        report.finishedAt = new Date().toISOString();
        await persist();
        console.log(JSON.stringify({
          phase: 'finished',
          case: entry.id,
          profile,
          status: report.run?.status,
          seconds: report.wallSeconds,
          candidateAccepted: report.candidateAccepted,
          usage: report.usage,
          error: report.error,
        }));
      }
    }
  }

  if (action === 'summary') {
    const reports = [];
    for (const profile of ['flash', 'native'])
      for (const entry of fixture.cases)
        try {
          const r = JSON.parse(await fs.readFile(path.join(output, 'runs', profile, entry.id, 'report.json')));
          const audit = await fs.readFile(path.join(output, 'runs', profile, entry.id, 'audit.json'), 'utf8').then(JSON.parse).catch((error) => {
            if (error.code !== 'ENOENT')
              throw error;

            return undefined;
          });
          reports.push({
            profile,
            case: entry.id,
            status: r.run?.status,
            seconds: r.wallSeconds,
            candidateAccepted: r.candidateAccepted,
            reportAccepted: audit?.finalReportAccepted ?? null,
            strictCodeExampleFidelity: audit?.strictCodeExampleFidelity ?? null,
            usage: r.usage,
            humanCodeCorrections: r.humanCodeCorrections,
          });
        } catch (error) {
          if (error.code !== 'ENOENT')
            throw error;
          // This profile/case has not been run.
        }
    await write(path.join(output, 'summary.json'), reports);
    console.log(JSON.stringify(reports, null, 2));
  }
} finally {
  await app?.close();
  await verifier.close();
}
