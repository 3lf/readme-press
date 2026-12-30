import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PDFDocument, PDFName } from 'pdf-lib';
import sharp from 'sharp';
import { runBuild } from '../src/build.mjs';
import { runQa } from '../src/qa.mjs';
import { inspectSourceMap } from '../src/source-map.mjs';
import { checkPdfLinks } from '../src/pdf-links.mjs';

test('PDF links preserve chapter footnotes, a nested file, an image and a public URL', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'press-links-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const folder = join(root, 'manual');
  mkdirSync(folder);
  writeFileSync(join(root, '.git'), 'gitdir: worktree\n');
  const configFile = join(folder, 'book.mjs');
  const settings = {
    source: ['index.md', 'a.md', 'b.md'],
    structure: {
      introHeading: 'Hello', githubTocHeading: 'Contents',
      parts: [{ title: 'Part one', startHeading: 'One' }, { title: 'Part two', startHeading: 'Two' }],
    },
    metadata: { title: 'Reader links', author: 'Lee', edition: '1', language: 'en' },
    repository: { url: 'https://example.org/project' },
    security: { rawHtml: 'trusted' },
  };
  writeFileSync(configFile, `export default ${JSON.stringify(settings)};`);
  await sharp({ create: { width: 120, height: 60, channels: 3, background: '#ff8000' } })
    .png().toFile(join(folder, 'chart.png'));
  writeFileSync(join(folder, 'book.yml'), 'name: Manual');
  writeFileSync(join(folder, 'index.md'), '# Hello\n\n# Contents');
  writeFileSync(join(folder, 'a.md'), [
    '# One', '', 'First[^x] and again[^x]. Another[^x-2].', '', '[![Chart](chart.png)](b.md#intro-1)', '',
    '[Web](//example.org/x) and [file](book.yml).', '', '[See topic](#user-content-fn-1)', '',
    '## User content fn 1', '', '[^x]: First note.', '', '[^x-2]: Another note.',
    '', '<ol><li id="user-content-fn-1">Manual list</li></ol>',
  ].join('\n'));
  writeFileSync(join(folder, 'b.md'), [
    '# Two', '', '<!-- web-only:start -->', '', '## Intro', '', '<!-- web-only:end -->', '',
    '## Intro 1', '', '[Next](#intro-2)', '', '## Intro', '', 'Second[^x] and again[^x].', '', '[^x]: Second note.',
  ].join('\n'));
  const options = { configFile, quality: 'all', releaseVersion: 'v0.4.0' };
  const manifest = await runBuild(options);
  await runQa(options);
  for (const output of [manifest.outputs.normal, manifest.outputs.high]) {
    const { links, blocks } = JSON.parse(readFileSync(join(folder, 'dist', output.sourceMap.file), 'utf8'));
    assert.ok(links.some((link) => link.uri === 'https://example.org/x'));
    assert.ok(links.some((link) => link.uri === 'https://example.org/project/blob/v0.4.0/manual/book.yml'));
    const html = readFileSync(join(folder, 'dist', output.html), 'utf8');
    const refs = [...html.matchAll(/<a [^>]*id="([^"]+)"[^>]*data-footnote-ref/gu)].map((m) => m[1]);
    const definitions = [...html.matchAll(/<li id="([^"]+)">\s*<p data-rp-block="([^"]+)"/gu)];
    const expected = new Map(definitions.map(([, id, blockId]) => {
      const block = blocks.find((entry) => entry.id === blockId);
      return [block.file + ':' + block.line, id];
    }));
    const intro = blocks.find((block) => block.file === 'b.md' && block.line === 9);
    const next = blocks.find((block) => block.file === 'b.md' && block.line === 13);
    assert.notEqual(intro.section, next.section);
    assert.ok(links.some((link) => link.file === 'b.md' && link.line === 11 && link.target === '#' + next.section));
    const topic = blocks.find((block) => block.file === 'a.md' && block.line === 11);
    assert.ok(links.some((link) => link.file === 'a.md' && link.line === 9 && link.target === '#' + topic.section));
    const images = links.filter((link) => link.file === 'a.md' && link.line === 5);
    assert.equal(new Set(images.map((image) => image.anchor)).size, 1);
    for (const image of images) {
      assert.ok(image.width > 0 && image.height > 0);
      assert.equal(image.target, '#' + intro.section);
      assert.equal(image.destinationPage, intro.pages[0]);
    }
    const allTargets = new Set();
    for (const file of ['a.md', 'b.md']) {
      const notes = links.filter((link) => link.file === file && link.target.startsWith('#rp-footnotes-'));
      const targets = new Set(notes.map((link) => link.destination));
      const references = file === 'a.md' ? 3 : 2;
      const byAnchor = new Map(notes.map((link) => [link.anchor, link]));
      assert.equal(byAnchor.size, 2 * references);
      const ordered = [...byAnchor.values()].sort((a, b) => a.anchor - b.anchor);
      const first = expected.get('a.md:13'), second = expected.get('a.md:15'), other = expected.get('b.md:17');
      const ids = file === 'a.md' ? [first, first, second, ...refs.slice(0, 3)] : [other, other, ...refs.slice(3)];
      assert.deepEqual(ordered.map((link) => link.target.slice(1)), ids);
      assert.equal(ordered[0].destination, ordered[1].destination);
      assert.equal(new Set(ordered.slice(references).map((link) => link.destination)).size, references);
      assert.equal(targets.size, file === 'a.md' ? 5 : 3);
      // The notes can overflow onto the next page. Check each round trip.
      for (let i = 0; i < references; i++) {
        const forward = ordered[i], back = ordered[references + i];
        assert.equal(forward.destinationPage, back.page);
        assert.equal(back.destinationPage, forward.page);
      }
      for (const dest of targets) {
        assert.ok(!allTargets.has(dest));
        allTargets.add(dest);
      }
    }
  }
});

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
