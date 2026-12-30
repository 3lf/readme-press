import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { resolveManifestPdfPath } from './manifest.mjs';
import { checkPageLabels, pageLabels } from './navigation-pdf.mjs';
import { normalizeReleaseVersion } from './release.mjs';
import { editionDigest, readMap } from './source-map.mjs';

const positive = (n) => Number.isSafeInteger(n) && n > 0;
const digits = (s) => String(s).replace(/[۰-۹٠-٩]/gu, (d) => String(d.charCodeAt(0) & 15));
const present = (value) => value !== undefined;

function selectPage({ page, printedPage, source, line, anchor }, map) {
  if ([page, printedPage, source].filter(present).length > 1
    || [line, anchor].filter(present).length !== Number(present(source))) {
    throw new Error('Select one page or one source with a line or an anchor.');
  }
  if (present(source) && (typeof source !== 'string' || !source.replace(/^\.\//u, '').trim())) {
    throw new Error('Specify a source file.');
  }
  if (present(line) && !positive(line)) throw new Error('Specify a positive line number.');
  if (present(anchor) && (typeof anchor !== 'string' || !anchor.replace(/^#/u, '').trim())) {
    throw new Error('Specify a heading anchor.');
  }
  if (present(printedPage)) {
    const number = digits(printedPage);
    if (!['string', 'number'].includes(typeof printedPage) || !/^[1-9]\d*$/u.test(number)
      || !(Number(number) <= map.pageCount - map.coverPages)) throw new Error('Invalid printed page number.');
    return Number(number) + map.coverPages;
  }
  if (present(page) && (!positive(page) || page > map.pageCount)) throw new Error('Invalid PDF page number.');
  return page;
}

function verifyRevision(query, manifest, map) {
  if (map.editionSha256 !== editionDigest(manifest, manifest.sourceSha256)
    || map.sourceCommit !== (manifest.sourceCommit ?? null) || map.releaseVersion !== (manifest.releaseVersion ?? null)
    || ![0, 1].includes(map.coverPages)) {
    throw new Error('The source map does not match this edition. Build the PDF again.');
  }
  for (const [key, value] of Object.entries({
    sourceCommit: map.sourceCommit, releaseVersion: map.releaseVersion, edition: manifest.metadata.edition,
  })) {
    if (present(query[key]) && (!value || query[key] !== value)) throw new Error('Unexpected edition or revision for ' + key + '.');
  }
  if (map.sourceCommit !== null && !/^[0-9a-f]{40}$/iu.test(map.sourceCommit)) throw new Error('Invalid source commit.');
  if (map.releaseVersion !== null) normalizeReleaseVersion(map.releaseVersion);
  const ref = map.sourceCommit ?? map.releaseVersion;
  if (!ref) return null;
  const url = new URL(manifest.repository.url);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('The repository must have a public HTTP or HTTPS URL.');
  }
  return url.href.replace(/\/$/u, '') + '/blob/' + ref + '/';
}

function repositoryFile(prefix, file) {
  const path = prefix ? prefix + '/' + file : file;
  if (path.split('/').some((part) => !part || part === '.' || part === '..' || part.includes('\\'))) {
    throw new Error('Invalid repository path in the source map.');
  }
  return path;
}

function mapLocations(map, manifest, base, query, page) {
  const labels = pageLabels(map.pageCount, map.coverPages, manifest.metadata);
  const byPage = labels.map((label, i) => ({
    page: i + 1, printedPage: i < map.coverPages ? null : label, precision: i < map.coverPages ? 'cover' : 'generated',
  }));
  const chapters = new Map(manifest.chapters.map((chapter) => [chapter.sourceId, chapter.title]));
  const source = query.source?.replace(/^\.\//u, '');
  const anchor = query.anchor?.replace(/^#/u, '');
  const candidates = [];
  const first = new Map();
  let chapter, heading;
  for (const block of map.blocks) {
    if (block.kind === 'heading') heading = block;
    if (chapters.has(block.id)) chapter = chapters.get(block.id);
    const boxes = block.boxes.filter((box) => box.width > 0 && box.height > 0);
    if (!boxes.length) continue;
    const path = repositoryFile(map.repositoryPrefix, block.file);
    const record = { chapter, block, path, anchors: heading?.anchors, boxes };
    if (source) {
      if (source !== block.file && source !== path) continue;
      if (anchor ? block.anchors?.includes(anchor) : block.line <= query.line && query.line <= block.endLine) {
        candidates.push(record);
      }
    } else {
      for (const box of boxes) {
        if (!first.has(box.page) || box.y < first.get(box.page).y) first.set(box.page, { record, y: box.y });
      }
    }
  }
  function describe({ chapter, block, path, anchors, boxes }, number) {
    const { file, line, endLine, section } = block;
    const precision = boxes[0].page !== number ? 'continuation' : boxes.at(-1).page !== number ? 'range' : 'block';
    const location = { ...byPage[number - 1], precision, file, line, endLine, chapter, section, anchors };
    if (base) {
      const url = base + path.split('/').map(encodeURIComponent).join('/');
      location.sourceUrl = url + '#L' + line + (endLine > line ? '-L' + endLine : '');
      if (anchors?.[0]) location.sectionUrl = url + '#' + encodeURIComponent(anchors[0]);
    }
    return location;
  }
  if (source) {
    if (!candidates.length) throw new Error('No visible source block matches this location.');
    if (new Set(candidates.map((r) => r.path)).size > 1 || (anchor && candidates.length > 1)) {
      throw new Error('Ambiguous source location. Specify the full path and line.');
    }
    // Prefer the table row to its table. Never interpolate a line across a page break.
    const span = ({ block }) => block.endLine - block.line;
    const record = candidates.sort((a, b) => span(a) - span(b))[0];
    return Array.from(new Set(record.boxes.map((box) => box.page)), (n) => describe(record, n));
  }
  for (const [number, { record }] of first) byPage[number - 1] = describe(record, number);
  return page ? [byPage[page - 1]] : byPage;
}

/** Use the final PDF and its map. The local checkout can differ from the selected edition. */
export async function runLocate(options) {
  const path = resolve(options.manifestPath);
  const dir = dirname(path);
  const manifest = JSON.parse(readFileSync(path, 'utf8'));
  const quality = options.quality ?? manifest.primaryQuality;
  if (!['normal', 'high', 'print'].includes(quality)) throw new Error('Invalid location quality.');
  const output = manifest.outputs?.[quality];
  const map = readMap(dir, output);
  const page = selectPage(options, map);
  const base = verifyRevision(options, manifest, map);
  const bytes = readFileSync(resolveManifestPdfPath(dir, output, { quality }));
  if (createHash('sha256').update(bytes).digest('hex') !== map.pdfSha256) throw new Error('The PDF changed after the build.');
  const doc = await PDFDocument.load(bytes);
  if (doc.getPageCount() !== map.pageCount) throw new Error('Invalid PDF page count.');
  if (map.pageLabels) {
    const expected = pageLabels(map.pageCount, map.coverPages, manifest.metadata);
    if (JSON.stringify(expected) !== JSON.stringify(map.pageLabels)) throw new Error('Invalid source map page labels.');
    checkPageLabels(doc, expected);
  }
  return {
    title: manifest.metadata.title, edition: manifest.metadata.edition, sourceCommit: map.sourceCommit,
    releaseVersion: map.releaseVersion, quality, locations: mapLocations(map, manifest, base, options, page),
  };
}
