import { PDFArray, PDFDict, PDFHexString, PDFName, PDFNumber } from 'pdf-lib';

const key = PDFName.of;

export function pageLabels(count, coverPages, metadata) {
  const cover = /^fa\b/iu.test(metadata.language) ? 'جلد' : 'Cover';
  return Array.from({ length: count }, (_, i) => {
    if (i < coverPages) return cover;
    const number = String(i + 1 - coverPages);
    return metadata.numerals === 'persian' ? number.replace(/\d/gu, (d) => '۰۱۲۳۴۵۶۷۸۹'[Number(d)]) : number;
  });
}

// Explicit Unicode prefixes support Persian digits. The PDF number tree starts at zero.
export function addPageLabels(doc, labels) {
  const nums = [];
  labels.forEach((label, i) => nums.push(i, { P: PDFHexString.fromText(label) }));
  doc.catalog.set(key('PageLabels'), doc.context.register(doc.context.obj({ Nums: nums })));
}

export function checkPageLabels(doc, labels) {
  const root = doc.catalog.lookupMaybe(key('PageLabels'), PDFDict);
  const nums = root?.lookupMaybe(key('Nums'), PDFArray);
  if (nums?.size() !== labels.length * 2 || labels.length !== doc.getPageCount()) {
    throw new Error('The PDF page label count does not match the book.');
  }
  for (const [i, label] of labels.entries()) {
    const item = nums.lookup(2 * i + 1, PDFDict);
    if (nums.lookup(2 * i, PDFNumber).asNumber() !== i || item.has(key('S'))
      || item.get(key('P'))?.decodeText?.() !== label) {
      throw new Error('The PDF page label changed on page ' + (i + 1) + '.');
    }
  }
}

export function linkFooter(doc, page, index, footer, textWidth, repositoryUrl, layout) {
  const url = new URL(repositoryUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('The footer needs a public HTTP or HTTPS URL without credentials.');
  }
  const media = page.getMediaBox();
  const left = (media.width - textWidth) / 2;
  const bottom = footer.y - footer.size * 0.25;
  const top = footer.y + footer.size;
  if (!footer.text.trim() || !footer.opacity || left < 0 || bottom < media.y || top > media.y + media.height) {
    throw new Error('Keep the linked footer visible and inside the PDF page.');
  }
  const annotation = doc.context.obj({
    Type: 'Annot', Subtype: 'Link', Border: [0, 0, 0], Rect: [left, bottom, left + textWidth, top],
    A: { Type: 'Action', S: 'URI', URI: PDFHexString.of(Buffer.from(url.href, 'ascii').toString('hex')) },
  });
  page.node.addAnnot(doc.context.register(annotation));
  layout.links.push({
    footer: true, href: url.href,
    rects: [{ page: index + 1, x: left, y: media.y + media.height - top, width: textWidth, height: top - bottom }],
  });
}
