import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runBuild } from '../src/build.mjs';
import { runQa } from '../src/qa.mjs';

test('PDF text keeps notes after the code and QA checks original recording bytes', { timeout: 120_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'press-recordings-'));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  mkdirSync(join(root, 'examples'));
  const configFile = join(root, 'config.mjs');
  const book = {
    source: ['guide.md'], cover: { enabled: false },
    metadata: { title: 'Area', author: 'Lee', edition: '1', language: 'en' },
    repository: { url: 'https://example.org/guide' },
    examples: {
      root: 'examples', ref: 'v1.0.0', recordings: 'results.json',
      notes: { 'area.py': [['return w * h', 'Area', 'Multiply the two values.']] },
    },
    qa: { minPages: 1, maxPages: 10, minimumDestinations: 0, fontFamilies: [], extractablePhrases: ['Multiply the two values.'] },
  };
  writeFileSync(configFile, `export default ${JSON.stringify(book)};`);
  const code = 'def area(w, h):\n    return w * h';
  writeFileSync(join(root, 'examples/area.py'), code);
  const json = join(root, 'examples/results.json');
  writeFileSync(json, '{"area":["size = 6"]}');
  writeFileSync(join(root, 'guide.md'), [
    '# Calculation', '', '<!-- src: area.py -->', '```python', code, '```', '',
    '<!-- out: area -->', '```text', 'size = 6', '```', '',
  ].join('\n'));
  const options = { configFile, quality: 'normal' };
  const manifest = await runBuild(options);
  await runQa(options);
  const output = manifest.outputs.normal;
  const map = JSON.parse(readFileSync(join(root, 'dist', output.sourceMap.file)));
  const block = map.blocks.find((item) => item.recording === 'area');
  assert.equal(block.line, 10);
  assert.ok(block.pages.length);
  assert.deepEqual(map.blocks.find((item) => item.noteLines).noteLines, [2]);
  const text = execFileSync('pdftotext', ['-layout', join(root, 'dist', output.pdf), '-'], { encoding: 'utf8' });
  assert.match(text.replace(/\s+/gu, ' '), /def area\(w, h\): return w \* h .*Line 2.*Multiply the two values\..*size = 6/u);
  appendFileSync(json, '\n');
  await assert.rejects(runQa(options), /stale build: render inputs changed/u);
});
