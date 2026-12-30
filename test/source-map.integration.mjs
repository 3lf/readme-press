import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PDFDocument, PDFName } from 'pdf-lib';
import { runBuild } from '../src/build.mjs';
import { runQa } from '../src/qa.mjs';
import { inspectSourceMap } from '../src/source-map.mjs';
import { checkPdfLinks } from '../src/pdf-links.mjs';

test('real PDF maps a long table and detects two swapped destinations with equal link counts', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'press-pages-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const configFile = join(root, 'book.mjs');
  const settings = {
    source: ['a/README.md', 'b/README.md'],
    metadata: { title: 'A source map', author: 'A', edition: '1', language: 'en' },
    repository: { url: 'https://example.org/manual' },
    math: true,
    examples: { root: 'examples', ref: 'v1.0.0' },
  };
  for (const dir of ['a', 'b']) mkdirSync(join(root, dir));
  mkdirSync(join(root, 'examples'));
  writeFileSync(join(root, 'examples/sum.py'), '# region add\nprint(3 + 4)\n# endregion\n');
  writeFileSync(configFile, `export default ${JSON.stringify(settings)};`);
  writeFileSync(join(root, settings.source[0]), [
    '# Chapter one', '', '[Local](#quiz) or [remote](../b/README.md#quiz).', '', '## Quiz', '',
    '| Number | Topic |', '| --- | --- |',
    ...Array.from({ length: 100 }, (_, i) => `| ${i} | Question ${i} |`), '',
  ].join('\n'));
  writeFileSync(join(root, settings.source[1]), [
    '# Chapter two', '', '## Quiz', '', '[Back](../a/README.md#quiz)', '',
    'Inline $x + 2$.', '', '```math', '3 + 4 = 7', '```', '',
    '<!-- src: sum.py#add -->', '```python', 'print(3 + 4)', '```',
  ].join('\n'));
  const config = { configFile, quality: 'high' };
  const manifest = await runBuild(config);
  const manifestPath = join(root, 'dist', 'manifest.json');
  const output = manifest.outputs.high;
  await runQa(config);
  const mapPath = join(root, 'dist', output.sourceMap.file);
  const map = JSON.parse(readFileSync(mapPath, 'utf8'));
  assert.ok(!JSON.stringify(map).includes(root));
  assert.ok(map.links.some((link) => link.target === 'https://example.org/manual/blob/v1.0.0/examples/sum.py#L2-L2'));
  for (const line of [9, 14]) assert.ok(map.blocks.some((b) => b.file === settings.source[1] && b.line === line && b.pages.length));
  const source = await inspectSourceMap({ manifestPath, source: 'a/README.md' });
  const table = source.blocks.find((b) => b.kind === 'table');
  assert.ok(table.pages.length >= 2, JSON.stringify(table));
  for (const page of table.pages) {
    const hit = await inspectSourceMap({ manifestPath, page });
    assert.ok(hit.blocks.some((b) => b.id === table.id));
    assert.ok(hit.blocks.some((b) => b.kind === 'tableRow' && b.boxes.some((box) => box.page === page)));
  }
  const [local, remote] = source.links;
  assert.notEqual(local.destination, remote.destination);
  assert.equal(local.page, remote.page);
  assert.equal(local.line, 3);
  assert.equal(remote.line, 3);
  const doc = await PDFDocument.load(readFileSync(join(root, 'dist', output.pdf)));
  const dest = PDFName.of('Dest');
  const annotations = doc.getPage(local.page - 1).node.Annots().asArray().map((ref) => doc.context.lookup(ref));
  const a = annotations.find((x) => x.get(dest)?.decodeText() === local.destination);
  const b = annotations.find((x) => x.get(dest)?.decodeText() === remote.destination);
  const first = a.get(dest);
  a.set(dest, b.get(dest));
  b.set(dest, first);
  const swapped = await PDFDocument.load(await doc.save());
  assert.throws(() => checkPdfLinks(swapped, map.links), (error) =>
    error.message.includes(local.target) && error.message.includes(remote.target) && error.message.includes('a/README.md:3'));
  await assert.rejects(inspectSourceMap({ manifestPath, page: 0 }), /integer/u);
  await assert.rejects(inspectSourceMap({ manifestPath, source: 'missing.md' }), /Unknown source/u);
  appendFileSync(join(root, settings.source[1]), '\nRevision.\n');
  await assert.rejects(runQa(config), /stale build/u);
  appendFileSync(mapPath, ' ');
  await assert.rejects(inspectSourceMap({ manifestPath, page: 1 }), /does not match/u);
});
