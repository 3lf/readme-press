import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { parseCliArgs } from '../src/cli.mjs';
import { runLocate } from '../src/navigation.mjs';
import { addPageLabels, checkPageLabels, linkFooter, pageLabels } from '../src/navigation-pdf.mjs';
import { mapPdfLinks } from '../src/pdf-links.mjs';
import { validateConfig } from '../src/schema.mjs';
import { editionDigest, inspectSourceMap } from '../src/source-map.mjs';

const hash = (data) => createHash('sha256').update(data).digest('hex');
const metadata = { title: 'Book', author: 'Lee', edition: '2', language: 'fa', numerals: 'persian' };
const repository = { url: 'https://github.com/example/manual' };

test('locate accepts one direction and rejects invalid source map settings', () => {
  const args = ['locate', '--manifest', 'dist/manifest.json'];
  const parse = (...more) => parseCliArgs([...args, ...more]);
  assert.equal(parse().command, 'locate');
  assert.equal(parse('--printed-page', '۱۲').printedPage, '۱۲');
  assert.equal(parse('--source', 'one.md', '--line', '3').line, 3);
  for (const bad of [
    ['--line', '3'], ['--source', 'one.md'], ['--page', '0'], ['--page', '1e2'],
    ['--source', 'one.md', '--line', '1', '--anchor', 'other'], ['--page', '2', '--printed-page', '1'],
  ]) assert.throws(() => parse(...bad));
  for (const options of [{ pageLabels: true }, { footer: { link: true } }]) {
    assert.throws(() => validateConfig({ metadata, repository, source: ['one.md'], sourceMap: false, ...options }), /source map/u);
  }
});

test('a wrapped link needs the full width of both lines, even across pages', async () => {
  const doc = await PDFDocument.create();
  doc.catalog.set(PDFName.of('Dests'), doc.context.obj({}));
  const pages = [doc.addPage([200, 200]), doc.addPage([200, 200])];
  const rects = [
    { page: 1, x: 20, y: 40, width: 100, height: 10 },
    { page: 1, x: 20, y: 60, width: 80, height: 10 },
    { page: 2, x: 20, y: 40, width: 100, height: 10 },
  ];
  const layout = { links: [{ href: repository.url, rects }], targets: [] };
  const map = () => mapPdfLinks(doc, [], layout, 0);
  function annotate(page, rect) {
    page.node.addAnnot(doc.context.register(doc.context.obj({
      Type: 'Annot', Subtype: 'Link', Rect: rect,
      A: { S: 'URI', URI: PDFString.of(repository.url) },
    })));
  }
  annotate(pages[0], [20, 150, 120, 160]);
  assert.throws(map, /Missing PDF link.*page 2|page 2.*Missing PDF link/u);
  annotate(pages[1], [20, 150, 120, 160]);
  assert.throws(map, /Missing PDF link/u);
  annotate(pages[0], [80, 130, 100, 140]);
  annotate(pages[0], [20, 130, 70, 140]);
  assert.throws(map, /Missing PDF link/u);
  annotate(pages[0], [70.05, 130, 80, 140]);
  assert.equal(map().length, 5);
});

test('a second link to the same URL cannot replace a missing footer rectangle', async () => {
  const doc = await PDFDocument.create();
  doc.catalog.set(PDFName.of('Dests'), doc.context.obj({}));
  const page = doc.addPage();
  const footer = { text: 'github.com/example/manual', y: 18, size: 6, opacity: 1 };
  const layout = { links: [], targets: [] };
  const link = (options) => linkFooter(doc, page, 0, { ...footer, ...options }, 80, repository.url, layout);
  assert.throws(() => link({ opacity: 0 }), /visible/u);
  assert.throws(() => link({ y: -60 }), /visible/u);
  assert.throws(() => link({ text: '' }), /visible/u);
  link();
  assert.equal(mapPdfLinks(doc, [], layout, 0)[0].footer, true);
  const annotation = page.node.Annots().lookup(0);
  const original = annotation.get(PDFName.of('Rect'));
  annotation.set(PDFName.of('Rect'), doc.context.obj([20, 20, 100, 30]));
  assert.throws(() => mapPdfLinks(doc, [], layout, 0), /No matching link/u);
  annotation.set(PDFName.of('Rect'), original);
  page.node.addAnnot(page.node.Annots().get(0));
  assert.throws(() => mapPdfLinks(doc, [], layout, 0), /Duplicate footer/u);
});

test('lookup uses visible fragments, checks the edition and never guesses a line within a split block', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'press-labels-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const doc = await PDFDocument.create();
  for (let i = 0; i < 4; i++) doc.addPage();
  const labels = pageLabels(4, 1, metadata);
  addPageLabels(doc, labels);
  assert.deepEqual(labels, ['جلد', '۱', '۲', '۳']);
  checkPageLabels(doc, labels);
  assert.throws(() => checkPageLabels(doc, [...labels.slice(0, 3), '۴']), /page 4/u);
  const pdf = await doc.save();
  writeFileSync(join(root, 'book.pdf'), pdf);
  const sourceCommit = 'b'.repeat(40);
  const manifestPath = join(root, 'manifest.json');
  const sourceSha256 = hash('source');
  const block = { file: 'folder/one #.md', section: 'internal' };
  const box = (page, height, y = 100) => ({ page, x: 20, y, width: 300, height });
  const map = {
    version: 1, sourceCommit, releaseVersion: null, pdfSha256: hash(pdf), pageCount: 4,
    coverPages: 1, pageLabels: labels, repositoryPrefix: 'manual', links: [],
    editionSha256: editionDigest({ metadata, repository }, sourceSha256),
    blocks: [
      { ...block, id: 'h', kind: 'heading', line: 1, endLine: 1, anchors: ['old', 'intro'], pages: [2], boxes: [box(2, 20)] },
      { ...block, id: 'p', kind: 'paragraph', line: 3, endLine: 9, pages: [2, 3, 4],
        boxes: [box(2, 0, 1), box(3, 100), box(4, 60)] },
    ],
  };
  const write = (extra = {}) => {
    const json = JSON.stringify(map);
    writeFileSync(join(root, 'book.map.json'), json);
    writeFileSync(manifestPath, JSON.stringify({
      metadata, repository, sourceSha256, sourceCommit, primaryQuality: 'normal',
      chapters: [{ sourceId: 'h', title: 'Intro' }], ...extra,
      outputs: { normal: { pdf: 'book.pdf', sha256: hash(pdf), pageCount: 4, sourceMap: { file: 'book.map.json', sha256: hash(json) } } },
    }));
  };
  write();
  const locate = (options) => runLocate({ manifestPath, ...options });
  const { locations } = await locate({ edition: '2', sourceCommit });
  assert.deepEqual(locations.map((l) => l.precision), ['cover', 'block', 'range', 'continuation']);
  assert.equal(locations[3].chapter, 'Intro');
  assert.equal(locations[3].sourceUrl, repository.url + '/blob/' + sourceCommit + '/manual/folder/one%20%23.md#L3-L9');
  assert.ok(locations[3].sectionUrl.endsWith('#old'));
  assert.deepEqual((await locate({ source: 'manual/' + block.file, line: 6 })).locations, locations.slice(2));
  assert.deepEqual((await locate({ source: block.file, anchor: '#old' })).locations, [locations[1]]);
  assert.deepEqual((await locate({ printedPage: '٢' })).locations, [locations[2]]);
  for (const bad of [
    { edition: '1' }, { releaseVersion: 'v1.0.0' }, { sourceCommit: 'c'.repeat(40) },
    { page: 5 }, { printedPage: '' }, { printedPage: '۰' }, { printedPage: '۴' }, { printedPage: [] },
    { source: block.file, line: 2 }, { source: block.file, anchor: '#' }, { line: 3 }, { source: './', line: 1 },
  ]) await assert.rejects(locate(bad));
  write({ metadata: { ...metadata, edition: '3' } });
  await assert.rejects(locate(), /edition/u);
  write({ sourceCommit: 'a'.repeat(40) });
  await assert.rejects(locate(), /edition/u);
  delete map.editionSha256;
  delete map.coverPages;
  delete map.pageLabels;
  write();
  await assert.rejects(locate(), /Build the PDF/u);
  assert.equal((await inspectSourceMap({ manifestPath, page: 4 })).blocks[0].line, 3);
});
