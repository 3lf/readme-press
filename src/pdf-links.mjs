// Match each printed link by its page and click area, independently of its target.
// Chromium can print several annotations for one link, even on the same line.
import { createHash } from 'node:crypto';
import { PDFArray, PDFDict, PDFName, PDFNumber } from 'pdf-lib';

const key = PDFName.of;
const round = (value) => Math.round(value * 1000) / 1000;
const point = (array, index) => array.lookup(index, PDFNumber).asNumber();

function uri(value) {
  const url = new URL(value);
  if (!['http:', 'https:', 'mailto:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Invalid PDF link protocol or credentials.');
  }
  return url.href;
}

function pdfAnnotations(doc) {
  const pages = doc.getPages();
  const numbers = new Map(pages.map((page, index) => [page.ref, index + 1]));
  const names = doc.catalog.lookup(key('Dests'), PDFDict);
  const links = [];
  for (const [index, page] of pages.entries()) {
    const { y, height } = page.getMediaBox();
    for (const ref of page.node.Annots()?.asArray() ?? []) {
      const a = doc.context.lookup(ref, PDFDict);
      if (a.get(key('Subtype')) !== key('Link')) continue;
      const rect = a.lookup(key('Rect'), PDFArray);
      const link = {
        page: index + 1,
        x: round(point(rect, 0)), y: round(y + height - point(rect, 3)),
        width: round(point(rect, 2) - point(rect, 0)), height: round(point(rect, 3) - point(rect, 1)),
      };
      const action = a.lookupMaybe(key('A'), PDFDict);
      if (action?.get(key('S')) === key('URI')) {
        link.uri = uri(action.lookup(key('URI')).decodeText());
      } else {
        const name = action ? action.lookup(key('D'), PDFName) : a.lookup(key('Dest'), PDFName);
        const target = names.lookup(name, PDFArray);
        link.destination = name.decodeText();
        link.destinationPage = numbers.get(target.get(0));
        if (target.get(1) !== key('XYZ') || !link.destinationPage) {
          throw new Error(`Invalid PDF destination on page ${link.page}.`);
        }
        const box = pages[link.destinationPage - 1].getMediaBox();
        link.destinationX = round(point(target, 2));
        link.destinationY = round(box.y + box.height - point(target, 3));
      }
      links.push(link);
    }
  }
  return links;
}

function label(link) {
  return link.file ? `${link.file}:${link.line ?? 1}` : `page ${link.page}`;
}

// This is the name that normalizeDestinationNames assigns to the viewer's ID.
function pdfName(name) {
  return 'd-' + createHash('sha256').update('/' + name).digest('hex').slice(0, 16);
}

function expectedBoxes(sourceLinks, layout, coverPages) {
  const targets = new Map(layout.targets.map((item) => [item.name, item]));
  const missing = new Set(sourceLinks.keys());
  const pages = new Map();
  for (const [anchor, { index, href, rects, footer }] of layout.links.entries()) {
    const source = index === undefined ? null : sourceLinks[Number(index)];
    if (source) missing.delete(Number(index));
    const dest = href.startsWith('#') ? targets.get(href.slice(1)) : null;
    if (!dest && href.startsWith('#')) throw new Error(`No destination in the page layout for ${href}.`);
    const target = dest ? '#' + dest.id : uri(href);
    if (source) {
      const intent = source.target.startsWith('#') ? decodeURIComponent(source.target) : uri(source.target);
      if (target !== intent) throw new Error(`${label(source)}: Expected link to ${intent}, got ${target}.`);
    }
    const link = { ...source, anchor, target, dest, areas: [], ...(footer ? { footer: true } : {}) };
    for (const rect of rects) {
      const page = rect.page + coverPages;
      if (!pages.has(page)) pages.set(page, []);
      pages.get(page).push({ ...rect, page, link });
    }
  }
  if (missing.size) {
    const link = sourceLinks[missing.values().next().value];
    throw new Error(`${label(link)}: No visible link to ${link.target} in the printed layout.`);
  }
  return pages;
}

function matchArea(annotation, candidates) {
  let best, largest = 0;
  for (const box of candidates) {
    if (box.link.footer) {
      // Footer links have a single exact annotation. A URL match alone is insufficient.
      if (['x', 'y', 'width', 'height'].every((field) => Math.abs(annotation[field] - box[field]) < 0.01)) {
        if (box.link.areas.length) throw new Error('Duplicate footer link on page ' + annotation.page + '.');
        return box.link;
      }
      continue;
    }
    const width = Math.min(box.x + box.width, annotation.x + annotation.width) - Math.max(box.x, annotation.x);
    const height = Math.min(box.y + box.height, annotation.y + annotation.height) - Math.max(box.y, annotation.y);
    if (width > 0 && height > 0 && width * height > largest) {
      largest = width * height;
      best = box.link;
    }
  }
  return best;
}

// Chromium can split one line into several annotations. Check their union at
// the center of the line. Allow a quarter point for PDF coordinate rounding.
function covered({ link, page, x, y, width, height }) {
  const mid = y + height / 2;
  const row = link.areas.filter((a) => a.page === page && a.y <= mid && mid <= a.y + a.height);
  let edge = x;
  for (const area of row.sort((a, b) => a.x - b.x)) {
    if (area.x > edge + 0.25) break;
    edge = Math.max(edge, area.x + area.width);
    if (edge > x && edge >= x + width - 0.25) return true;
  }
  return false;
}

export function mapPdfLinks(doc, sourceLinks, layout, coverPages) {
  const pages = expectedBoxes(sourceLinks, layout, coverPages);
  const links = [];
  const issues = [];
  for (const item of pdfAnnotations(doc)) {
    if (item.page <= coverPages) {
      links.push({ ...item, target: item.uri ?? item.destination });
      continue;
    }
    const match = matchArea(item, pages.get(item.page) ?? []);
    if (!match) {
      issues.push(`No matching link for the PDF rectangle on page ${item.page} at ${item.x}, ${item.y}.`);
      continue;
    }
    const { dest, areas, ...expected } = match;
    const correct = dest
      ? item.destination === pdfName(dest.name) && item.destinationPage === dest.page + coverPages
      : item.uri === expected.target;
    if (!correct) issues.push(`${label({ ...item, ...expected })}: Incorrect PDF target. Expected ${expected.target}.`);
    else areas.push(item);
    links.push({ ...expected, ...item });
  }
  for (const boxes of pages.values()) for (const box of boxes) {
    const { link, page } = box;
    if (!covered(box)) issues.push(`${label({ ...link, page })}: Missing PDF link to ${link.target}.`);
  }
  if (issues.length) throw new Error([...new Set(issues)].join('\n'));
  return links;
}

/** Compare against the saved, source-checked annotations after the final PDF rewrite. */
export function checkPdfLinks(doc, links) {
  const actual = pdfAnnotations(doc);
  const errors = [];
  for (const [i, link] of links.entries()) {
    const item = actual[i];
    if (!item || Object.keys(item).some((key) => item[key] !== link[key])) {
      errors.push(`${label(link)}: PDF link changed on page ${link.page}. Expected ${link.target}.`);
    }
  }
  if (actual.length > links.length) errors.push('The PDF contains extra links.');
  if (errors.length) throw new Error(errors.join('\n'));
}
