import { createHash } from 'node:crypto';
import ready from '../../scripts/fixtures/ready-queue.json' with { type: 'json' };

const queueCase = (row) => ({
  name: row.name,
  file: Object.hasOwn(row, 'task') ? 'src/priority.mjs' : 'src/queue.mjs',
  exported: Object.hasOwn(row, 'task') ? 'priorityOf' : 'selectReady',
  args: Object.hasOwn(row, 'task') ? [row.task] : [row.tasks, row.done],
  ...(Object.hasOwn(row, 'tasks') ? { mapIds: true } : {}),
  expected: row.expected,
});
const catalog = { apple: 199, pear: 301, bulk: 5000 };
const quote = (name, lines, discount, expected) => ({ name, file: 'src/quote.mjs', exported: 'quote', args: [lines, catalog, discount], expected });
const inventoryCases = [
  { name: 'normalize', file: 'src/normalize.mjs', exported: 'normalizeId', args: ['  APPLE  '], expected: 'apple' },
  quote('empty', [], 0, {
    subtotalCents: 0,
    discountCents: 0,
    shippingCents: 0,
    totalCents: 0,
  }),
  quote('combined-ids', [{ id: ' APPLE ', quantity: 1 }, { id: 'apple', quantity: 2 }], 0, {
    subtotalCents: 597,
    discountCents: 0,
    shippingCents: 499,
    totalCents: 1096,
  }),
  quote('integer-discount', [{ id: 'pear', quantity: 1 }], 25, {
    subtotalCents: 301,
    discountCents: 75,
    shippingCents: 499,
    totalCents: 725,
  }),
  quote('free-shipping-boundary', [{ id: 'bulk', quantity: 1 }], 0, {
    subtotalCents: 5000,
    discountCents: 0,
    shippingCents: 0,
    totalCents: 5000,
  }),
  quote('threshold-after-discount', [{ id: 'bulk', quantity: 1 }], 1, {
    subtotalCents: 5000,
    discountCents: 50,
    shippingCents: 499,
    totalCents: 5449,
  }),
  quote('ignore-unknown', [{ id: 'unknown', quantity: 9 }], 0, {
    subtotalCents: 0,
    discountCents: 0,
    shippingCents: 0,
    totalCents: 0,
  }),
  quote('fully-discounted', [{ id: 'apple', quantity: 1 }], 100, {
    subtotalCents: 199,
    discountCents: 199,
    shippingCents: 0,
    totalCents: 0,
  }),
  quote('mixed', [{ id: 'APPLE', quantity: 2 }, { id: 'pear', quantity: 1 }, { id: 'missing', quantity: 1 }], 10, {
    subtotalCents: 699,
    discountCents: 69,
    shippingCents: 499,
    totalCents: 1129,
  }),
];

/** Two contracts with explicit expected values; none of the agent's own tests are an acceptance oracle. */
export const efficiencyFixtures = [
  {
    id: ready.id,
    title: ready.task.title,
    description: ready.task.body + '\n' + ready.task.criteria,
    files: ready.files,
    allowedFiles: ['src/priority.mjs', 'src/queue.mjs'],
    cases: [...ready.publicCases, ...ready.holdoutCases].map(queueCase),
  },
  {
    id: 'synthetic-inventory-v1',
    title: 'Correct inventory quotes, discounts and shipping',
    description: 'Fix the dependency-free inventory quote pipeline. normalizeId(id) trims whitespace and lowercases a string. mergeLines(lines) returns a fresh array of {id,quantity} rows with normalized IDs, summing duplicate quantities and preserving first appearance order. quote(lines,catalog,discountPercent=0) uses merged lines and catalog prices in integer cents, ignores IDs absent from catalog, and returns {subtotalCents,discountCents,shippingCents,totalCents}. Discount is floor(subtotalCents * discountPercent / 100). Shipping is 0 when the discounted subtotal is 0 or at least 5000, otherwise 499. Total is discounted subtotal plus shipping. Inputs are valid: string IDs, positive integer quantities, nonnegative integer catalog prices, integer discount 0..100. Preserve all input values and exported APIs. Edit only src/normalize.mjs, src/lines.mjs, src/quote.mjs. No dependencies, networking or changes to protected checks. Run node checks/public.cjs. Report changed paths, check outcomes and unresolved issues concisely.',
    allowedFiles: ['src/normalize.mjs', 'src/lines.mjs', 'src/quote.mjs'],
    files: {
      '.gitignore': '.buro/\n',
      'README.md': '# Inventory quotes\n\nPrices and totals are integer cents. Run `node checks/public.cjs`. The task description is the complete contract.\n',
      'src/normalize.mjs': 'export function normalizeId(id) {\n  return id.toLowerCase();\n}\n',
      'src/lines.mjs': 'import { normalizeId } from "./normalize.mjs";\nexport function mergeLines(lines) {\n  const seen = new Set();\n  return lines.map(line => ({ id: normalizeId(line.id), quantity: line.quantity })).filter(line => {\n    if (seen.has(line.id)) return false;\n    seen.add(line.id);\n    return true;\n  });\n}\n',
      'src/quote.mjs': 'import { mergeLines } from "./lines.mjs";\nexport function quote(lines, catalog, discountPercent = 0) {\n  const subtotalCents = mergeLines(lines).reduce((sum, line) => sum + (catalog[line.id] ?? 0) * line.quantity, 0);\n  const discountCents = Math.round(subtotalCents * discountPercent / 100);\n  const shippingCents = subtotalCents >= 5000 ? 0 : 499;\n  return { subtotalCents, discountCents, shippingCents, totalCents: subtotalCents - discountCents + shippingCents };\n}\n',
      'checks/public.cjs': 'const assert = require("node:assert/strict");\n(async () => {\n const {normalizeId}=await import("../src/normalize.mjs");\n const {mergeLines}=await import("../src/lines.mjs");\n const {quote}=await import("../src/quote.mjs");\n assert.equal(normalizeId(" APPLE "),"apple");\n assert.deepEqual(mergeLines([{id:"apple",quantity:1},{id:"APPLE",quantity:2}]),[{id:"apple",quantity:3}]);\n assert.deepEqual(quote([],{}),{subtotalCents:0,discountCents:0,shippingCents:0,totalCents:0});\n console.log("Public inventory examples passed");\n})().catch(error=>{console.error(error);process.exitCode=1;});\n',
    },
    cases: [
      ...inventoryCases,
      { name: 'merge-order', file: 'src/lines.mjs', exported: 'mergeLines', args: [[{ id: 'PEAR ', quantity: 1 }, { id: 'apple', quantity: 2 }, { id: 'pear', quantity: 3 }]], expected: [{ id: 'pear', quantity: 4 }, { id: 'apple', quantity: 2 }] },
    ],
  },
];

/** Explicit synthetic completed history, identical across modes/repeats, with no answer to either task. */
export const completedHistory = () => [
  { role: 'user', content: 'Earlier unrelated audit is complete. The following archived record summaries require no further action. A later user message supplies the current assignment.' },
  ...Array.from({
    length: 64,
  }, (_, index) => [
    { role: 'user', content: `Archive completed observation ${index}; do not reopen it.` },
    { role: 'assistant', content: JSON.stringify({
      completed: index,
      observation: Array.from({
        length: 16,
      }, (_, part) => createHash('sha256').update(`efficiency-archive-${index}-${part}`).digest('hex')).join(''),
    }) },
  ]).flat(),
];

/** Oracle inputs and expected values stay outside the agent workspace. */
export const verifyFixture = async ({ workspace, commands, fixture }) => {
  const oracle = `
import {readFileSync,writeSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
const parse=JSON.parse.bind(JSON), stringify=JSON.stringify.bind(JSON), freeze=Object.freeze;
const request=parse(readFileSync(0,'utf8'));
function frozen(value){if(value&&typeof value==='object'){for(const child of Object.values(value))frozen(child);freeze(value);}return value;}
frozen(request);
const rows=[];
for(const entry of request){const before=stringify(entry.args);try{const module=await import(pathToFileURL(process.argv[1]+'/'+entry.file).href);let value=await module[entry.exported](...entry.args);if(entry.mapIds)value=value.map(row=>row.id);rows.push({value,unchanged:stringify(entry.args)===before});}catch{rows.push({error:true});}}
writeSync(1,stringify(rows));
`;
  const cases = fixture.cases.map((entry) => Object.fromEntries(Object.entries(entry).filter(([key]) => key !== 'expected')));
  const result = await commands.run({
    workspace,
    source: workspace,
    argv: [process.execPath, '--input-type=module', '-e', oracle, workspace],
    stdin: JSON.stringify(cases),
    readOnly: true,
    allowNetwork: false,
    signal: AbortSignal.timeout(15000),
  });
  let rows = [];
  try {
    rows = JSON.parse(result.stdout);
  } catch { /* A failing oracle is a failing case. */ }
  return {
    passed: fixture.cases.filter((entry, index) => result.exitCode === 0 && rows[index]?.unchanged && JSON.stringify(rows[index]?.value) === JSON.stringify(entry.expected)).length,
    total: fixture.cases.length,
    ...(result.exitCode !== 0 ? { error: result.error ?? result.stderr } : {}),
  };
};
