import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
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
  const next = await runProof({ manifestPath: revised, checks: 'layout', out: join(root, 'next'), compare: first });
  assert.equal(next.ok, true, JSON.stringify(next));
  assert.ok(next.comparison.sameSource && next.comparison.sameLinks);
  assert.equal(next.comparison.reducedFonts, 0);
  assert.ok(existsSync(join(root, 'next', next.comparison.report)));
  assert.equal(readFileSync(source, 'utf8'), text);
  const reduced = await build('small', css + '\n.codeblock pre { font-size: 5pt !important; }');
  const smaller = await runProof({ manifestPath: reduced, checks: 'layout', out: join(root, 'small-report'), compare: revised });
  assert.equal(smaller.ok, false);
  assert.ok(smaller.comparison.reducedFonts > 0);
  appendFileSync(join(root, 'revised/book.pdf'), ' ');
  await assert.rejects(runProof({ manifestPath: revised }), /does not match/u);
});
