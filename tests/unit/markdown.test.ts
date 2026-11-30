import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import ts from 'typescript';
import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const source = await fs.readFile('src/shared/ui/molecules/markdown.tsx', 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const load = createRequire(import.meta.url);
const scope = {
  exports: {} as { Markdown: ComponentType<{ children: string }> },
  require: (name: string) => load(name === '@/shared/i18n' ? '../../src/shared/i18n/index.ts' : name),
};
vm.runInNewContext(compiled, scope);
const render = (text: string): string => renderToStaticMarkup(createElement(scope.exports.Markdown, {
  children: text,
}));

test('Markdown renders headings, lists, GFM tables and literal fenced code', () => {
  const html = render('## Result\n\n**Ready** with `inline` code.\n\n1. Read\n2. Apply\n\n| Check | Result |\n| --- | --- |\n| Types | Passed |\n\n- [x] Verified\n\n```ts\nconst html = "<script>alert(1)</script>";\n```');
  assert.match(html, /<h2>Result<\/h2>/);
  assert.match(html, /<strong>Ready<\/strong>/);
  assert.match(html, /<ol>/);
  assert.match(html, /<table>/);
  assert.match(html, /<th>Check<\/th>/);
  assert.match(html, /type="checkbox" disabled="" checked=""/);
  assert.match(html, /<pre[^>]*><code class="language-ts">/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script\b/);
});

test('Markdown keeps raw HTML and executable URLs inert', () => {
  const html = render('<script>alert(1)</script>\n\n<img src="https://example.com/pixel" onerror="alert(1)">\n\n[bad](javascript:alert%281%29) [data](data:text/html,evil) [ok](https://example.com/report)');
  assert.doesNotMatch(html, /<script\b|<img\b|onerror=|href="(?:javascript|data):/i);
  assert.match(html, /href="https:\/\/example.com\/report" target="_blank" rel="noopener noreferrer"/);
  assert.match(html, /<span>bad<\/span>/);
});

test('Markdown images are explicit links and do not initiate remote image loads', () => {
  const html = render('![Screenshot](https://example.com/shot.png)\n\n![unsafe](javascript:alert%281%29)');
  assert.doesNotMatch(html, /<img\b/);
  assert.match(html, /href="https:\/\/example.com\/shot.png"/);
  assert.match(html, />Screenshot<\/a>/);
  assert.match(html, /<span>unsafe<\/span>/);
});
