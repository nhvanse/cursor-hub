import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { escapeHtml, renderMarkdown } from '../src/public/markdown.js';
import { renderDiffFileHtml } from '../src/public/diff.js';

test('markdown renderer handles alerts, tables, code blocks, Mermaid SVG, and XSS escaping', () => {
  const md = [
    '# Plan Title',
    '',
    '> [!NOTE]',
    '> Safe <script>alert(1)</script> text',
    '',
    '| A | B |',
    '| --- | --- |',
    '| 1 | 2 |',
    '',
    '```mermaid',
    'flowchart LR',
    '  UI["Browser"] --> Auth["Keychain"]',
    '  Auth --> RPC["Connect-RPC"]',
    '```',
  ].join('\n');

  const html = renderMarkdown(md);
  assert.ok(html.includes('<h1>Plan Title</h1>'));
  assert.ok(html.includes('md-alert'));
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(html.includes('<table>'));
  assert.ok(html.includes('<svg'));
  assert.ok(html.includes('Keychain'));
  assert.equal(escapeHtml(`"a"&'b'`), '&quot;a&quot;&amp;&#39;b&#39;');
});

test('diff renderer supports stacked and split modes with search filtering and escaping', () => {
  const file = {
    path: 'src/demo.js',
    status: 'M',
    added: 1,
    deleted: 1,
    hunks: [
      {
        header: '@@ -1,2 +1,2 @@',
        oldStart: 1,
        newStart: 1,
        lines: [
          { type: 'ctx', oldLine: 1, newLine: 1, content: 'const a = 1;' },
          { type: 'del', oldLine: 2, newLine: null, content: 'const b = "<old>";' },
          { type: 'add', oldLine: null, newLine: 2, content: 'const b = "<new>";' },
        ],
      },
    ],
  };

  const stacked = renderDiffFileHtml(file, { viewMode: 'stacked' });
  assert.ok(stacked.includes('diff-del'));
  assert.ok(stacked.includes('diff-add'));
  assert.ok(stacked.includes('&lt;new&gt;'));
  assert.ok(stacked.includes('diff-cmt-btn'));

  const split = renderDiffFileHtml(file, { viewMode: 'split' });
  assert.ok(split.includes('&lt;old&gt;'));
  assert.ok(split.includes('&lt;new&gt;'));

  const filteredEmpty = renderDiffFileHtml(file, { viewMode: 'stacked', query: 'nonexistent-token-xyz' });
  assert.equal(filteredEmpty, '');
});

test('every static getElementById reference in app.js matches index.html or dynamic template', () => {
  const html = fs.readFileSync(path.resolve('src/public/index.html'), 'utf8');
  const js = fs.readFileSync(path.resolve('src/public/app.js'), 'utf8');
  const tuiJs = fs.readFileSync(path.resolve('src/public/tui.js'), 'utf8');

  const htmlIds = new Set([...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));
  const dynIds = new Set([
    ...[...js.matchAll(/id="([^"]+)"/g)].map((m) => m[1]),
    ...[...tuiJs.matchAll(/id="([^"]+)"/g)].map((m) => m[1]),
  ]);
  const refs = [...new Set([...js.matchAll(/\$\('([^']+)'\)/g)].map((m) => m[1]))];

  const missing = refs.filter((id) => !htmlIds.has(id) && !dynIds.has(id));
  assert.deepEqual(missing, [], `Missing DOM element IDs referenced by app.js: ${missing.join(', ')}`);
});
