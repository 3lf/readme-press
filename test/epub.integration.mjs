import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { unzipSync } from 'fflate';
import { runBuild } from '../src/build.mjs';
import { runEpub } from '../src/epub.mjs';

test('EPUB links to confirmed PDF page starts and rejects a stale reference', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'press-reading-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const configFile = join(dir, 'guide.mjs');
  const manifestPath = join(dir, 'dist/manifest.json');
  const book = {
    metadata: { title: 'Examples', author: 'Lee', edition: '2', language: 'en' },
    source: ['a.md', 'b.md'], math: true, repository: { url: 'https://example.com/guide' },
  };
  writeFileSync(configFile, `export default ${JSON.stringify(book)};`);
  writeFileSync(join(dir, 'a.md'), '# Example\n\nTry $x_2$.[^1] Repeat.[^1]\n\n[^1]: A note.');
  writeFileSync(join(dir, 'b.md'), '# Answer\n\n[Back](a.md#example)');
  const options = { configFile, releaseVersion: 'v2.0.0', quality: 'normal' };
  const manifest = await runBuild(options);
  const out = join(dir, 'reader.epub');
  const receipt = await runEpub({ ...options, out, manifestPath, math: 'image' });
  const archive = unzipSync(readFileSync(out));
  const read = (name) => Buffer.from(archive['EPUB/' + name]).toString();
  const nav = read('nav.xhtml');
  assert.match(nav, /epub:type="page-list"/u);
  const refs = [...nav.matchAll(/href="(chapter-\d+.xhtml)#page-(\d+)">(\d+)<\/a>/gu)];
  assert.equal(receipt.pages, refs.length);
  assert.ok(refs.length >= 2);
  for (const [, chapter, page, label] of refs) {
    assert.equal(Number(page) - 1, Number(label)); // Skip the cover.
    assert.ok(read(chapter).includes(`id="page-${page}"`));
    assert.match(read(chapter), /role="doc-pagebreak"/u);
  }
  assert.match(read('book.opf'), /property="source-of">pagination/u);
  assert.ok(read('book.opf').includes(manifest.outputs.normal.sha256));
  assert.doesNotMatch(read('book.opf'), /properties="mathml"/u);
  const [, image] = read('chapter-1.xhtml').match(/<img src="([^"]+\.png)" alt="x_2"/u);
  assert.equal(Buffer.from(archive['EPUB/' + image]).readUInt32BE(), 0x89504E47);
  const next = { ...options, manifestPath, out: join(dir, 'stale.epub') };
  await assert.rejects(runEpub({ ...next, releaseVersion: 'v1.0.0' }), /does not match/u);
  appendFileSync(join(dir, 'b.md'), '\n\nA new sentence.');
  await assert.rejects(runEpub(next), /does not match/u);
  appendFileSync(join(dir, 'dist', manifest.outputs.normal.pdf), 'changed');
  await assert.rejects(runEpub(next), /reference PDF changed/u);
  assert.equal(existsSync(next.out), false);
});
