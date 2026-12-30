import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import test from 'node:test';
import { parseCliArgs } from '../src/cli.mjs';
import { validateConfig } from '../src/config.mjs';
import { checkExtractedText, codeLayout, textChecks } from '../src/proof-text.mjs';
import { layoutChecks } from '../src/proof-layout.mjs';
import { runProof } from '../src/proof.mjs';

test('proof is explicit and rejects conflicting or incomplete arguments', async () => {
  const config = {
    source: ['book.md'], metadata: { title: 'T', author: 'Lee', edition: '1' },
    repository: { url: 'https://example.org' },
  };
  assert.equal(validateConfig(config).config.proof, undefined);
  assert.throws(() => validateConfig({ ...config, proof: true, sourceMap: false }), /require a source map/u);
  const args = ['proof', '--manifest', 'dist/manifest.json'];
  for (const options of [['--checks', 'unknown'], ['--checks', 'layout', '--pdfium'], ['--crops'],
    ['--compare', 'before.json'], ['--quality', 'all'], ['--out', ''], ['--pdfium', '--pdfium']]) {
    assert.throws(() => parseCliArgs([...args, ...options]), (error) => error.exitCode === 2);
  }
  const selected = parseCliArgs([...args, '--pdfium', '--crops', '--out', 'report', '--compare', 'before.json']);
  assert.equal(selected.compare, resolve('before.json'));
  assert.ok(selected.pdfium && selected.crops);
  await assert.rejects(runProof({ manifestPath: 'no-file', crops: true }), /--out/u);
});

test('text checks preserve joiners, mixed numbers and Python indentation', () => {
  function compare(expected, observed, pdfium, kind = 'heading') {
    const findings = [];
    const actual = { poppler: observed, ...(pdfium == null ? {} : { pdfium }) };
    checkExtractedText({ kind }, { text: expected }, actual, (_, __, severity, code) => findings.push([code, severity]));
    return findings[0];
  }
  const phrase = 'می‌خوام ۱۲۰ Token';
  assert.equal(compare(phrase, 'می‌خوام   ۱۲۰ \u202aToken\u202c\n'), undefined);
  assert.deepEqual(compare(phrase, 'میخوام ۱۲۰ Token'), ['TEXT_MISMATCH', 'error']);
  assert.deepEqual(compare(phrase, 'می‌خوام ۰۲۱ Token'), ['TEXT_MISMATCH', 'error']);
  assert.deepEqual(compare('لا', '', 'لا'), ['READER_DIFFERENCE', 'warning']);
  assert.deepEqual(compare('لا', '', ''), ['TEXT_MISSING', 'error']);
  assert.deepEqual(compare('if x:\n    print(x)', 'if x:\n print(x)', null, 'code'), ['CODE_SPACING', 'warning']);
  const mixed = 'الف 1\n\nب 2';
  assert.equal(compare(mixed, mixed, null, 'code'), undefined);
  assert.deepEqual(compare(mixed, 'الف 1', null, 'code'), ['TEXT_MISMATCH', 'error']);
});

test('text extraction leaves the event loop available and propagates a missing PDF', async () => {
  const entries = [{
    block: { kind: 'heading' }, expected: 'Title',
    fragments: [{ page: 1, x: 0, y: 0, width: 100, height: 20, text: 'Title' }],
  }];
  const pending = textChecks(entries, 'missing-proof-input.pdf', false, assert.fail);
  assert.ok(pending instanceof Promise);
  await assert.rejects(pending, /pdftotext/u);
});

test('page boundaries preserve code indentation, blank lines and mid-line splits', () => {
  const source = 'if x:\n    print(x)\n\n    print(3)';
  assert.equal(codeLayout(['if x:', '    print(', 'x)\n', '    print(3)'], source), source);
  assert.equal(codeLayout(['if x:\n', '    print(x)\n\n    print(3)'], source), source);
  assert.notEqual(codeLayout(['if x:', 'print(x)\n\n    print(3)'], source), source);
});

test('layout errors and editorial warnings remain distinct', () => {
  const entry = (line, kind, page, x, y, options) => ({
    block: { id: 'b-' + line, file: 'a.md', kind, line, endLine: line, section: 'start' },
    fragments: [{ page, x, y, width: 100, height: 20, text: kind, ...options }],
  });
  const entries = [
    entry(1, 'heading', 1, 10, 10, { opener: true }),
    entry(2, 'paragraph', 1, 10, 30),
    entry(4, 'image', 2, 10, 10),
    entry(6, 'heading', 2, 10, 120),
    entry(8, 'paragraph', 3, 10, 10),
    entry(10, 'code', 3, 10, 25),
    entry(12, 'heading', 4, 10, 15, { opener: true }),
    entry(13, 'image', 4, 95, 120),
  ];
  const findings = [];
  layoutChecks(entries, Array(4).fill({ width: 170, height: 200 }),
    (block, box, severity, code) => findings.push([box.page, code, severity]));
  assert.deepEqual(findings, [
    [4, 'CLIPPED', 'error'], [2, 'LONE_HEADING', 'warning'], [2, 'SEPARATE_FIGURE', 'warning'],
    [3, 'OVERLAP', 'warning'], [3, 'SHORT_END', 'warning'],
  ]);
});
