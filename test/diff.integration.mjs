import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PDFDocument, rgb } from 'pdf-lib';
import sharp from 'sharp';
import { runDiff } from '../src/diff.mjs';

const digest = (b) => createHash('sha256').update(b).digest('hex');

async function book(dir, entries, withMap = true) {
  mkdirSync(dir);
  const doc = await PDFDocument.create();
  const blocks = [];
  for (const [i, [value, red]] of entries.entries()) {
    const page = doc.addPage([240, 300]);
    page.drawText(value, { x: 30, y: 120, size: 20, color: red ? rgb(1, 0, 0) : rgb(0, 0, 0) });
    blocks.push({
      id: String(i), file: 'examples.md', line: i + 1, endLine: i + 1, kind: 'paragraph',
      section: 'first', sha256: digest(value), pages: [i + 1], boxes: [],
    });
  }
  const bytes = await doc.save();
  writeFileSync(join(dir, 'book.pdf'), bytes);
  const high = { pdf: 'book.pdf', sha256: digest(bytes), pageCount: entries.length };
  if (withMap) {
    const data = JSON.stringify({ version: 1, pdfSha256: high.sha256, pageCount: entries.length, blocks, links: [] });
    high.sourceMap = { file: 'book.map.json', sha256: digest(data) };
    writeFileSync(join(dir, 'book.map.json'), data);
  }
  const path = join(dir, 'manifest.json');
  writeFileSync(path, JSON.stringify({ primaryQuality: 'high', outputs: { high } }));
  return path;
}

test('raster comparison checks pages, shares a moved and visual flag, and never overwrites a report', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'press-diff-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const from = await book(join(root, 'before'), [['title'], ['first'], ['middle'], ['removed']]);
  const to = await book(join(root, 'after'), [['title', true], ['new'], ['first'], ['middle', true]]);
  const out = join(root, 'check');
  const { report, pages } = await runDiff({ from, to, out });
  assert.deepEqual(pages.moved, [3, 4]);
  assert.deepEqual(pages.visual, [1, 4]);
  assert.deepEqual(pages.added, [2]);
  assert.deepEqual(pages.removed, [4]);
  const markdown = readFileSync(report, 'utf8');
  assert.ok(markdown.includes('examples.md#L4-L4'));
  assert.ok(markdown.includes('examples.md#L2-L2'));
  assert.ok(!markdown.includes(root));
  const panel = await sharp(join(out, 'page-3-4.png')).metadata();
  assert.equal(panel.width, 3 * 320 + 12);
  await assert.rejects(runDiff({ from, to, out }), /empty directory/u);
  const legacy = await book(join(root, 'legacy'), [['title']], false);
  const fallback = await runDiff({ from: legacy, to, out: join(root, 'fallback') });
  assert.match(readFileSync(fallback.report, 'utf8'), /Visual comparison only/u);
  writeFileSync(join(root, 'after/book.pdf'), 'changed after publication');
  await assert.rejects(runDiff({ from, to, out: join(root, 'other') }), /does not match/u);
});
