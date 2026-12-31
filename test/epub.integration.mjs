import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { unzipSync } from 'fflate';
import puppeteer from 'puppeteer';
import { stylesheet } from '../src/epub-style.mjs';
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
  assert.match(nav, /<nav epub:type="page-list"[^>]* hidden="hidden"/u);
  assert.doesNotMatch(nav, /<nav epub:type="toc"[^>]* hidden/u);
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
  assert.match(read('book.opf'), /property="schema:accessMode">visual</u);
  assert.match(read('book.opf'), /property="schema:accessModeSufficient">textual,visual</u);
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

test('EPUB page links ignore invisible fragments and require a known cover count', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'press-pages-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const configFile = join(dir, 'book.mjs');
  const manifestPath = join(dir, 'dist/manifest.json');
  const book = {
    metadata: { title: 'Pages', author: 'Lee', edition: '1', language: 'en' },
    source: ['a.md', 'b.md'], cover: { enabled: false }, repository: { url: 'https://example.com/guide' },
  };
  writeFileSync(configFile, 'export default ' + JSON.stringify(book));
  writeFileSync(join(dir, 'a.md'), '# First\n\nOne.');
  writeFileSync(join(dir, 'b.md'), '# Second\n\nTwo.');
  const manifest = await runBuild({ configFile, quality: 'normal' });
  const info = manifest.outputs.normal.sourceMap;
  const mapPath = join(dir, 'dist', info.file);
  const map = JSON.parse(readFileSync(mapPath));
  const save = () => {
    const json = JSON.stringify(map);
    writeFileSync(mapPath, json);
    info.sha256 = createHash('sha256').update(json).digest('hex');
    writeFileSync(manifestPath, JSON.stringify(manifest));
  };
  const [first, second] = map.blocks.filter((block) => block.kind === 'heading');
  const page = first.pages[0];
  const nextPage = second.pages[0];
  assert.ok(nextPage > page);
  // Layout can leave an empty copy of the next heading on the preceding page.
  second.pages.unshift(page);
  second.boxes.unshift({ ...second.boxes[0], page, y: 0, height: 0 });
  save();
  const out = join(dir, 'book.epub');
  await runEpub({ configFile, manifestPath, out });
  const nav = Buffer.from(unzipSync(readFileSync(out))['EPUB/nav.xhtml']).toString();
  assert.ok(nav.includes('href="chapter-1.xhtml#page-' + page + '">' + page + '</a>'));
  assert.ok(nav.includes('href="chapter-2.xhtml#page-' + nextPage + '">' + nextPage + '</a>'));
  delete map.coverPages;
  save();
  const stale = join(dir, 'old.epub');
  await assert.rejects(runEpub({ configFile, manifestPath, out: stale }), /Rebuild.*cover/u);
  assert.equal(existsSync(stale), false);
});

test('EPUB covers keep their proportions when a reader starts with a short frame', async (t) => {
  const browser = await puppeteer.launch({ args: process.env.CI ? ['--no-sandbox'] : [] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const art = '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="1600"></svg>';
  await page.setContent(`<!doctype html><style>${stylesheet}</style>
    <body class="cover"><img src="data:image/svg+xml,${encodeURIComponent(art)}" alt="Cover"></body>`);
  for (const width of [390, 1280]) {
    // A reader in scroll mode measures the content before it sets the frame height.
    await page.setViewport({ width, height: 30 });
    const [w, h] = await page.evaluate(async () => {
      const image = document.images[0];
      await image.decode();
      return [image.width, image.height];
    });
    assert.ok(w >= 300 && w <= width, `Cover width ${w} at ${width}px`);
    assert.ok(h <= 780);
    assert.ok(Math.abs(w - 0.75 * h) <= 1);
  }
});
