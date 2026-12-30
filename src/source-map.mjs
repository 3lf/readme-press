import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { resolveManifestPdfPath } from './manifest.mjs';
import { mapPdfLinks, checkPdfLinks } from './pdf-links.mjs';
import { resolveContainedOutput } from './paths.mjs';

const digest = (data) => createHash('sha256').update(data).digest('hex');

/** Copy the final printed geometry. The origin is the top-left corner in PDF points. */
export async function captureSourceMap(page) {
  return page.evaluate(() => {
    const boxes = [], targets = [], links = [];
    const selector = '#vivliostyle-viewer-viewport > div > div > div[data-vivliostyle-page-container]';
    const pt = (px) => Math.round(px * 750) / 1000;
    for (const [i, sheet] of document.querySelectorAll(selector).entries()) {
      const origin = sheet.getBoundingClientRect();
      const box = (rect) => ({
        page: i + 1, x: pt(rect.left - origin.left), y: pt(rect.top - origin.top),
        width: pt(rect.width), height: pt(rect.height),
      });
      for (const el of sheet.querySelectorAll('[data-rp-block], [data-vivliostyle-id], a[href]')) {
        if (el.dataset.rpBlock) boxes.push({ id: el.dataset.rpBlock, ...box(el.getBoundingClientRect()) });
        if (el.dataset.vivliostyleId) {
          targets.push({ id: el.id, name: el.dataset.vivliostyleId, ...box(el.getBoundingClientRect()) });
        }
        if (el.matches('a[href]')) {
          const rects = Array.from(el.getClientRects()).filter((r) => r.width && r.height).map(box);
          if (!rects.length) continue;
          links.push({ index: el.dataset.rpLink, href: el.getAttribute('href'), rects });
        }
      }
    }
    return { boxes, targets, links };
  });
}

export async function writeSourceMap({ outputDir, quality, result, renderData, pdfPath, coverPages, sourceCommit, releaseVersion }) {
  const bytes = readFileSync(pdfPath);
  const doc = await PDFDocument.load(bytes);
  const layout = renderData.sourceMap;
  const blocks = result.blocks.map((block) => ({ ...block, pages: [], boxes: [] }));
  const index = new Map(blocks.map((block) => [block.id, block]));
  for (const { id, ...box } of layout.boxes) {
    const block = index.get(id);
    if (!block) throw new Error(`Unknown source block: ${id}`);
    box.page += coverPages;
    if (block.pages.at(-1) !== box.page) block.pages.push(box.page);
    block.boxes.push(box);
  }
  const links = mapPdfLinks(doc, result.expectedLinks, layout, coverPages);
  const map = {
    version: 1, sourceCommit: sourceCommit ?? null, releaseVersion: releaseVersion ?? null,
    pdfSha256: digest(bytes), pageCount: doc.getPageCount(), blocks, links,
  };
  const file = `book-${quality}.map.json`;
  const json = JSON.stringify(map) + '\n';
  writeFileSync(resolveContainedOutput(outputDir, file), json, { flag: 'wx' });
  return { file, sha256: digest(json) };
}

export function readMap(dir, output) {
  const info = output?.sourceMap;
  if (!info) throw new Error('No source map for this edition. Set sourceMap to true and build again.');
  const data = readFileSync(resolveContainedOutput(dir, info.file, { extension: '.json', label: 'Source map' }));
  if (digest(data) !== info.sha256) throw new Error('The source map does not match the manifest.');
  const map = JSON.parse(data);
  if (map.version !== 1 || map.pdfSha256 !== output.sha256 || map.pageCount !== output.pageCount) {
    throw new Error('The source map does not match this PDF.');
  }
  return map;
}

export async function verifySourceMap({ config, manifest, quality, output, doc, check }) {
  const map = readMap(config.outputDir, output);
  check(map.sourceCommit === (manifest.sourceCommit ?? null), `${quality} source map commit`);
  checkPdfLinks(doc, map.links);
  check(true, `${quality} PDF link rectangles and targets match the source map`, String(map.links.length));
}

export async function inspectSourceMap({ manifestPath, quality, page, source }) {
  const path = resolve(manifestPath ?? 'dist/manifest.json');
  const manifest = JSON.parse(readFileSync(path, 'utf8'));
  const selected = quality ?? manifest.primaryQuality;
  if (!['normal', 'high', 'print'].includes(selected)) throw new Error('Invalid source map quality.');
  const output = manifest.outputs?.[selected];
  const map = readMap(dirname(path), output);
  const pdf = resolveManifestPdfPath(dirname(path), output, { quality: selected });
  if (digest(readFileSync(pdf)) !== map.pdfSha256) throw new Error('The PDF changed after the source map was created.');
  if ((page == null) === (source == null)) throw new Error('Specify a page or a source file.');
  if (page != null && (!Number.isSafeInteger(page) || page < 1 || page > map.pageCount)) {
    throw new Error(`The page must be an integer from 1 to ${map.pageCount}.`);
  }
  if (source != null && (typeof source !== 'string' || !source.trim())) throw new Error('Specify a source file.');
  const file = source?.replace(/^\.\//u, '');
  const blocks = map.blocks.filter((b) => file ? b.file === file : b.pages.includes(page));
  if (source != null && !blocks.length) throw new Error(`Unknown source file: ${source}`);
  const links = map.links.filter((link) => file ? link.file === file : link.page === page);
  return { ...map, blocks, links };
}
