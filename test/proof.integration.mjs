import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import { runBuild } from '../src/build.mjs';
import { runProof } from '../src/proof.mjs';
import { inspectSourceMap } from '../src/source-map.mjs';
import persian from './fixtures/persian/readme-press.config.mjs';

function folder(t) {
  const root = mkdtempSync(join(tmpdir(), 'press-proof-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('the Persian contents cannot mask a broken title on its own PDF page', async (t) => {
  const root = folder(t);
  const configFile = join(root, 'book.mjs');
  for (const file of ['README.md', 'figure.png']) {
    copyFileSync(join(import.meta.dirname, 'fixtures/persian', file), join(root, file));
  }
  const book = { ...persian, outputDir: 'dist', proof: true };
  writeFileSync(configFile, 'export default ' + JSON.stringify(book));
  const build = await runBuild({ configFile, quality: 'normal' });
  const pdf = join(root, 'dist', build.outputs.normal.pdf);
  const manifestPath = join(root, 'dist/manifest.json');
  const result = await runProof({ manifestPath, checks: 'text' });
  const physical = await inspectSourceMap({ manifestPath, source: 'README.md' });
  assert.ok(!('proof' in physical));
  const page = physical.blocks.find((b) => b.line === 32).pages[0];
  const pages = execFileSync('pdftotext', ['-layout', pdf, '-'], { encoding: 'utf8' })
    .replace(/\p{Cf}/gu, '').split('\f');
  const phrase = 'خود فایل نهایی رو آزمایش کن';
  assert.ok(pages.slice(0, page - 1).some((part) => part.includes(phrase)));
  // If Poppler or the font changes, check the page that actually contains the heading.
  if (!pages[page - 1].includes(phrase)) {
    assert.ok(result.findings.some((f) => f.expected === phrase && f.page === page && f.line === 32));
  }
  assert.ok(result.textRegions >= 10);
  assert.equal(result.layoutRegions, 0);
});

test('proof tracks mixed lines, code spacing, list text and prose with equations across layout edits', async (t) => {
  const root = folder(t);
  const configFile = join(root, 'book.mjs');
  const source = [
    '# Guide', '', '~~~text', 'الف 1', '', 'ب 2', '~~~', '',
    '~~~python', 'if x:', '    print(x)', '~~~', '',
    '- Tight **item**', '  - Child', '- Remove me', '',
    '## More', '', '1. Loose item', '', '   More detail.', '',
    'Check $x_1$ here.', '', 'Remove $y$ here.', '', 'Plain paragraph.', '',
    '~~~text', 'Old token', '~~~',
  ];
  writeFileSync(join(root, 'source.md'), source.join('\n'));
  writeFileSync(configFile, `export default {
    source: ['source.md'], proof: true, math: true,
    metadata: { title: 'Guide', author: 'Lee', edition: '1', language: 'en' },
    repository: { url: 'https://example.org/project' },
    hooks: { beforeLayout: ({ page }) => page.evaluate(() => {
      document.querySelector('li + li').remove();
      document.querySelectorAll('.rp-equation')[1].closest('p').remove();
      const code = document.querySelector('[data-lang=python] pre');
      code.textContent = code.textContent.replace('    print', 'print');
      document.querySelectorAll('pre')[2].textContent = 'Old';
    }) },
  };`);
  const build = await runBuild({ configFile, quality: 'normal' });
  const map = JSON.parse(readFileSync(join(root, 'dist', build.outputs.normal.sourceMap.file), 'utf8'));
  const expected = (line, kind) => {
    const block = map.blocks.find((b) => b.line === line && b.kind === kind);
    return map.proof.expectations[block.id];
  };
  assert.equal(expected(3, 'code'), 'الف 1\n\nب 2');
  const mixed = map.blocks.find((b) => b.line === 3);
  assert.equal(map.proof.fragments.find((f) => f.id === mixed.id).text, expected(3, 'code'));
  assert.equal(expected(14, 'listItem'), 'Tight item');
  assert.equal(expected(15, 'listItem'), 'Child');
  assert.equal(expected(20, 'listItem'), undefined);
  assert.equal(expected(20, 'paragraph'), 'Loose item');
  assert.equal(expected(28, 'paragraph'), 'Plain paragraph.');
  const manifestPath = join(root, 'dist/manifest.json');
  const result = await runProof({ manifestPath, checks: 'text' });
  const issues = (line, code) => result.findings.filter((f) => f.line === line && f.code === code);
  assert.equal(issues(3, 'TEXT_MISMATCH').length, 0);
  assert.equal(issues(9, 'CODE_SPACING').find((f) => f.actual.layout)?.severity, 'warning');
  assert.equal(issues(16, 'NOT_PRINTED').length, 1);
  assert.equal(issues(24, 'MANUAL_TEXT')[0].file, 'source.md');
  assert.equal(issues(26, 'NOT_PRINTED').length, 1);
  assert.equal(issues(30, 'LAYOUT_TEXT').length, 1);
  assert.equal(result.errors, 3, JSON.stringify(result.findings));
});

test('proof checks both sides of a code block in a tight list and requires a current map for text', async (t) => {
  const root = folder(t);
  writeFileSync(join(root, 'source.md'), '# Guide\n\n- Before\n  ~~~text\n  Sample\n  ~~~\n  After\n');
  const book = {
    source: ['source.md'], proof: true,
    metadata: { title: 'Guide', author: 'Lee', edition: '1', language: 'en' },
    repository: { url: 'https://example.org/project' },
  };
  async function build(name, hook = '') {
    const configFile = join(root, name + '.mjs');
    writeFileSync(configFile, `export default { ...${JSON.stringify({ ...book, outputDir: name })}, ${hook} };`);
    await runBuild({ configFile, quality: 'normal' });
    return join(root, name, 'manifest.json');
  }
  const manifestPath = await build('original');
  const result = await runProof({ manifestPath, checks: 'text' });
  assert.ok(result.ok, JSON.stringify(result.findings));
  assert.equal(result.textRegions, 4);
  const edited = await build('edited', "hooks: { beforeLayout: ({ html }) => html.replace('After', '') }");
  const changed = await runProof({ manifestPath: edited, checks: 'text' });
  assert.ok(changed.findings.some((f) => f.code === 'LAYOUT_TEXT' && f.line === 3 && f.actual.layout === 'Before'));

  const manifest = JSON.parse(readFileSync(manifestPath));
  const info = manifest.outputs.normal.sourceMap;
  const file = join(root, 'original', info.file);
  const map = JSON.parse(readFileSync(file));
  assert.deepEqual(map.proof.formulas, []);
  delete map.proof.formulas;
  writeFileSync(file, JSON.stringify(map));
  info.sha256 = createHash('sha256').update(readFileSync(file)).digest('hex');
  writeFileSync(manifestPath, JSON.stringify(manifest));
  await assert.rejects(runProof({ manifestPath }), /build the book again/u);
  await assert.rejects(runProof({ manifestPath, checks: 'text' }), /build the book again/u);
  assert.equal((await runProof({ manifestPath, checks: 'layout' })).errors, 0);
});

test('proof catches clipped code and compares a bounded style repair without a smaller font', async (t) => {
  const root = folder(t);
  const book = {
    source: ['source.md'], proof: true,
    metadata: { title: 'Local proof', author: 'Lee', edition: '1', language: 'en' },
    repository: { url: 'https://example.org/project' },
  };
  const text = ['# Guide', '', '## Same heading', '', 'Body.', '', '## Same heading', '',
    '~~~python', 'if x:', '    print(x)', '    print(3)', '~~~'].join('\n');
  const source = join(root, 'source.md');
  writeFileSync(source, text);
  async function build(name, extra = '') {
    const configFile = join(root, name + '.mjs');
    const css = '.codeblock pre { height: 12px; overflow: hidden; }\n' + extra;
    writeFileSync(configFile, 'export default { ...' + JSON.stringify({ ...book, outputDir: name })
      + ', hooks: { beforeLayout({ html }) { return html.replace("</head>", '
      + JSON.stringify('<style>' + css + '</style></head>') + ') } } }');
    await runBuild({ configFile, quality: 'normal' });
    return join(root, name, 'manifest.json');
  }
  const first = await build('original');
  const out = join(root, 'review');
  const report = await runProof({ manifestPath: first, out, crops: true });
  assert.equal(report.pdfSha256, JSON.parse(readFileSync(first)).outputs.normal.sha256);
  assert.equal(JSON.parse(readFileSync(join(out, 'report.json'))).pdfSha256, report.pdfSha256);
  assert.ok(readFileSync(join(out, 'README.md'), 'utf8').includes(report.pdfSha256));
  const issue = report.findings.find((f) => f.code === 'CLIPPED' && f.kind === 'code');
  assert.ok(issue, JSON.stringify(report));
  assert.equal(issue.line, 9);
  assert.equal(report.ok, false);
  const crop = await sharp(join(out, issue.crop)).metadata();
  assert.ok(crop.width > 0 && crop.height > 0);
  await assert.rejects(runProof({ manifestPath: first, out }), /new report directory/u);
  const css = readFileSync(join(out, 'suggestions.css'), 'utf8');
  assert.match(css, /\[data-rp-block=/u);
  assert.doesNotMatch(css, /font/u);
  const revised = await build('revised', css);
  const cli = JSON.parse(execFileSync(process.execPath, [
    join(import.meta.dirname, '../bin/readme-press.mjs'), 'proof', '--manifest', revised, '--checks', 'layout',
  ]));
  assert.equal(cli.pdfSha256, JSON.parse(readFileSync(revised)).outputs.normal.sha256);
  assert.notEqual(cli.pdfSha256, report.pdfSha256);
  const next = await runProof({ manifestPath: revised, checks: 'layout', out: join(root, 'next'), compare: first });
  assert.equal(next.ok, true, JSON.stringify(next));
  assert.ok(next.comparison.sameSource && next.comparison.sameLinks);
  assert.equal(next.comparison.reducedFonts, 0);
  assert.ok(existsSync(join(root, 'next', next.comparison.report)));
  assert.equal(readFileSync(source, 'utf8'), text);
  // Move the code to a different line without changing its source text.
  writeFileSync(source, text.replace('~~~python', '\n~~~python'));
  const reduced = await build('small', css + '\n.codeblock pre { font-size: 5pt !important; }');
  const smaller = await runProof({ manifestPath: reduced, checks: 'layout', out: join(root, 'small-report'), compare: revised });
  assert.equal(smaller.ok, false);
  assert.equal(smaller.comparison.sameSource, true);
  assert.equal(smaller.comparison.reducedFonts, 1);
  appendFileSync(join(root, 'revised/book.pdf'), ' ');
  await assert.rejects(runProof({ manifestPath: revised }), /does not match/u);
});
