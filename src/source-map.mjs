import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { resolveManifestPdfPath } from './manifest.mjs';
import { mapPdfLinks, checkPdfLinks } from './pdf-links.mjs';
import { resolveContainedOutput } from './paths.mjs';
import { checkPageLabels, pageLabels } from './navigation-pdf.mjs';

const digest = (data) => createHash('sha256').update(data).digest('hex');

/** Copy the final printed geometry. The origin is the top-left corner in PDF points. */
export async function captureSourceMap(page, proof = false) {
  return page.evaluate((measure) => {
    const boxes = [], targets = [], links = [];
    const fragments = [];
    const selector = '#vivliostyle-viewer-viewport > div > div > div[data-vivliostyle-page-container]';
    const pt = (px) => Math.round(px * 750) / 1000;
    function proofRanges(el) {
      if (!measure) return [];
      if (!el.matches('li')) return [null];
      // Never extend a text crop across a nested list or a separate source block.
      const ranges = [];
      let range;
      for (const node of el.childNodes) {
        if (node.matches?.('ol, ul, [data-rp-block]')) {
          range = null;
        } else if (node.textContent.trim()) {
          if (!range) {
            range = document.createRange();
            range.setStartBefore(node);
            ranges.push(range);
          }
          range.setEndAfter(node);
        }
      }
      // A null range measures the block itself, including a loose list container.
      return ranges.length ? ranges : [null];
    }
    for (const [i, sheet] of document.querySelectorAll(selector).entries()) {
      const origin = sheet.getBoundingClientRect();
      const box = (rect) => ({
        page: i + 1, x: pt(rect.left - origin.left), y: pt(rect.top - origin.top),
        width: pt(rect.width), height: pt(rect.height),
      });
      for (const el of sheet.querySelectorAll('[data-rp-block], [data-vivliostyle-id], a[href]')) {
        if (el.dataset.rpBlock) {
          const id = el.dataset.rpBlock;
          boxes.push({ id, ...box(el.getBoundingClientRect()) });
          for (const itemRange of proofRanges(el)) {
            // Select the code itself. The panel can have a separate language label.
            const item = el.matches('li');
            const content = item ? el
              : el.querySelector('pre') ?? (el.matches('figure') ? el.querySelector('img') : null) ?? el;
            let rect = content.getBoundingClientRect();
            let text;
            if (itemRange) {
              rect = itemRange.getBoundingClientRect();
              text = itemRange.toString();
            } else if (content.matches('pre')) {
              const range = document.createRange();
              range.selectNodeContents(content.querySelector('code') ?? content);
              const textRect = range.getBoundingClientRect();
              if (textRect.height && textRect.width) rect = textRect;
              const lines = content.querySelectorAll(':scope > .bidi-line');
              text = lines.length ? Array.from(lines, (line) => line.textContent).join('\n') : content.textContent;
            } else if (content.matches('h1,h2,h3,h4,h5,h6,p')) {
              text = content.textContent;
            }
            const column = el.closest('.chapter-body')?.getBoundingClientRect();
            const fragment = { id, ...box(rect) };
            if (text !== undefined) {
              fragment.text = text;
              fragment.fontSize = pt(parseFloat(getComputedStyle(content).fontSize));
            }
            if (el.matches('h1')) fragment.opener = true;
            if (column && (rect.left < column.left - 2 || rect.right > column.right + 2)) {
              fragment.wide = true;
            }
            // The layout engine can split a block. Only inspect this printed fragment.
            // The preview viewport can crop the displayed page. It does not crop the PDF.
            const stop = el.closest('.chapter')?.parentElement ?? el.parentElement;
            for (let parent = content; parent && parent !== stop; parent = parent.parentElement) {
              const style = getComputedStyle(parent);
              const bounds = parent.getBoundingClientRect();
              const outsideX = rect.left < bounds.left - 2 || rect.right > bounds.right + 2;
              const outsideY = rect.top < bounds.top - 2 || rect.bottom > bounds.bottom + 2;
              const clipsX = parent.clientWidth && style.overflowX !== 'visible'
                && (outsideX || (content === parent && parent.scrollWidth > parent.clientWidth + 2));
              const clipsY = parent.clientHeight && style.overflowY !== 'visible'
                && (outsideY || (content === parent && parent.scrollHeight > parent.clientHeight + 2));
              if (clipsX || clipsY) {
                fragment.clipped = true;
                break;
              }
            }
            if (content.clientWidth && content.scrollWidth > content.clientWidth + 2) fragment.wide = true;
            fragments.push(fragment);
          }
        }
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
    return { boxes, targets, links, ...(measure ? { fragments } : {}) };
  }, proof);
}

export function editionDigest({ metadata, repository }, sourceSha256) {
  return digest(JSON.stringify([metadata.title, metadata.edition, metadata.numerals, repository.url, sourceSha256]));
}

export async function writeSourceMap({
  outputDir, quality, config, result, renderData, pdfPath, coverPages, sourceCommit, releaseVersion, html, sourceSha256,
}) {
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
    pdfSha256: digest(bytes), pageCount: doc.getPageCount(), coverPages, blocks, links,
    editionSha256: editionDigest(config, sourceSha256),
    repositoryPrefix: relative(config.repositoryRoot, config.contentRoot).split(sep).join('/'),
  };
  if (config.pageLabels) {
    map.pageLabels = pageLabels(map.pageCount, coverPages, config.metadata);
    checkPageLabels(doc, map.pageLabels);
  }
  if (layout.fragments) {
    const { proofContent } = await import('./proof-content.mjs');
    map.proof = proofContent(html, blocks, layout.fragments, coverPages);
  }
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
  if (map.editionSha256) {
    check(map.editionSha256 === editionDigest(config, manifest.sourceSha256)
      && map.releaseVersion === (manifest.releaseVersion ?? null), `${quality} source map edition`);
  }
  if (config.pageLabels) {
    const expected = pageLabels(doc.getPageCount(), config.cover.enabled ? 1 : 0, config.metadata);
    checkPageLabels(doc, expected);
    check(JSON.stringify(expected) === JSON.stringify(map.pageLabels), `${quality} PDF page labels`);
  }
  if (config.footer?.link) {
    const footers = map.links.filter((link) => link.footer);
    const url = new URL(config.repository.url).href;
    const pages = new Set(footers.map((link) => link.page));
    check(footers.length === doc.getPageCount() - map.coverPages && pages.size === footers.length
      && footers.every((link) => link.uri === url && link.page > map.coverPages), `${quality} linked body footers`);
  }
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
  // The private proof includes text from other pages and files.
  delete map.proof;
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
