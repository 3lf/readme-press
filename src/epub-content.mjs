import { SKIP, visit } from 'unist-util-visit';
import { escapeHtmlAttribute as attr, escapeHtmlText as text } from './html.mjs';
import { hash } from './epub-assets.mjs';
import { textWidth } from './epub-math.mjs';
import { wrapLatinHtml } from './transform.mjs';

// Rebuild just the reader-safe subset of the prepared tree. Do not transfer
// print styles, event handlers, embedded frames or browser-specific attributes.
const tags = new Set(('a abbr aside b bdi bdo blockquote br caption cite code dd del details div dl dt em ' +
  'figcaption figure h1 h2 h3 h4 h5 h6 hr i img kbd li mark ol p pre q rp rt ruby s samp section small span ' +
  'strong sub summary sup table tbody td tfoot th thead time tr u ul var wbr').split(' '));
const omit = new Set(['style', 'script', 'template', 'iframe', 'object', 'embed', 'svg', 'noscript']);
const empty = new Set(['br', 'hr', 'wbr', 'img']);

function address(href, chapter, index) {
  if (href === '#rp:contents' || (href === '#rp-contents' && !index.has('rp-contents'))) return 'nav.xhtml#toc';
  if (href.startsWith('#')) {
    const key = decodeURIComponent(href.slice(1));
    const target = chapter.targets.get(key) ?? index.get(key);
    if (!target) throw new Error(`Unknown EPUB target in ${chapter.file}: ${href}`);
    return target;
  }
  const url = new URL(href);
  if (!['https:', 'http:', 'mailto:'].includes(url.protocol) || url.username || url.password) {
    throw new Error(`Invalid EPUB link in ${chapter.file}.`);
  }
  return url.href;
}

function assignTargets(chapters) {
  const index = new Map();
  for (const [n, chapter] of chapters.entries()) {
    chapter.name = `chapter-${n + 1}.xhtml`;
    chapter.targets = new Map();
    const levels = [];
    visit(chapter.tree, 'element', (node) => {
      // A chapter can skip a heading level. Keep siblings at the same level.
      if (/^h[1-6]$/u.test(node.tagName)) {
        const depth = Number(node.tagName[1]);
        while (levels.at(-1) >= depth) levels.pop();
        levels.push(depth);
        node.tagName = 'h' + levels.length;
      }
      const key = node.properties.id;
      if (!key || !tags.has(node.tagName)) return;
      if (chapter.targets.has(key)) throw new Error(`Duplicate EPUB anchor in ${chapter.file}: ${key}`);
      const id = 's-' + hash(key).slice(0, 24);
      const target = `${chapter.name}#${id}`;
      if (!index.has(key)) index.set(key, target);
      else index.set(key, null); // Never guess between two other chapters.
      chapter.targets.set(key, target);
      node.properties.id = id;
    });
  }
  return index;
}

// A picture that is not higher than the text is a mark, for example a bar in a table. Its size can show
// a value, so it keeps this size, in em. A larger picture can be an icon.
const markSize = ({ tagName, properties: p }) => (tagName === 'img' && p.width > 0 && p.height > 0 && p.height <= 16
  ? [p.width / 16, p.height / 16] : null);

// These units stay beside their number.
const UNIT = '(?:[KMGTP]i?B(?:/s)?|[MGTP]?FLOPS?(?:/s)?|[kM]?W|[kMG]?Hz|m?s)';
const AMOUNT_RE = new RegExp(`(?<=[0-9۰-۹]) (?=${UNIT}(?![\\w/]))`, 'gu');

const isIcon = (node) => node.tagName === 'img' && !markSize(node) && Number(node.properties.width) <= 64;
const isSide = (node) => isIcon(node) && /^(?:left|right)$/u.test(node.properties.align);

// Estimate the longest word of a table cell in em. The font of the reader is unknown and a header
// is bold, so add 10%. In code, each letter is as wide as a digit. A word of more than 8em can break,
// for example a file name. A formula cannot.
function longestWord(cell, equations, amounts) {
  const size = (word) => Math.min(8, 1.1 * textWidth(word));
  let line = '', width = 0, marks = 0, icon = 0;
  visit(cell, (node, _index, parent) => {
    const formula = node.properties?.dataRpFormula, mark = markSize(node);
    if (mark) width = Math.max(width, marks += mark[0]); // Keep a row of marks on one line.
    else if (node.type === 'text' || node.tagName === 'br') marks = 0;
    if (isIcon(node)) width = Math.max(width, icon = 2.3); // An icon is 1.8em wide and has a margin.
    else if (node.tagName === 'br') icon = 0;
    if (node.type === 'text') line += parent.tagName === 'code' ? node.value.replace(/[^\s-]/gu, '0') : node.value;
    else if (formula != null || node.tagName === 'br') line += ' ';
    if (icon && node.type === 'text' && node.value.trim()) { // Keep the first word beside its icon.
      width = Math.max(width, icon + size(node.value.trim().split(/\s/u)[0]));
      icon = 0;
    }
    if (formula == null) return undefined;
    width = Math.max(width, equations[formula].width);
    return SKIP;
  });
  const words = line.replace(AMOUNT_RE, amounts ? '\u00a0' : ' ').match(/[^ \t\r\n\-\u2013\u2014]+[\-\u2013\u2014]*/gu) ?? []; // A line can break after a dash.
  return Math.max(width, ...words.map(size));
}

// A browser does not keep the words and numbers of a narrow column whole. Record the necessary
// width of each column in the first row, and the width of the table. Both are in em. A cell has
// 0.8em of padding, and the font size of a table is 0.94em.
function measureTable(table, equations, styles) {
  const rows = [];
  visit(table, 'element', (node) => {
    if (node.tagName !== 'tr') return undefined;
    rows.push(node.children.filter(({ tagName }) => tagName === 'td' || tagName === 'th'));
    return SKIP; // Ignore the rows of a table inside a cell.
  });
  if (rows.flat().some(({ properties: p }) => p.rowSpan > 1)) return 0;
  // A title above several columns has no effect on one column.
  const plain = rows.filter((row) => !row.some(({ properties: p }) => p.colSpan > 1));
  if (!plain.length) return 0;
  // Keep each amount on one line. But if the font then gets too small on a phone, an amount can break before its unit.
  let columns, width;
  for (const amounts of [true, false]) {
    columns = [];
    for (const row of plain) row.forEach((cell, i) => { columns[i] = Math.max(columns[i] ?? 0, longestWord(cell, equations, amounts) + 0.8); });
    width = 0.94 * columns.reduce((sum, em) => sum + em, 0);
    if (width <= 24) break;
  }
  plain[0].forEach((cell, i) => styles.set(cell, `--column:${columns[i].toFixed(1)}`));
  styles.set(table, `--width:${width.toFixed(1)}`);
  return width;
}

// A line must not start with the full stop after a formula. Put both in one span.
function keepMarks(tree, equations) {
  visit(tree, 'element', ({ properties, children }) => {
    if (properties.className?.includes('stop')) return SKIP;
    for (let i = children.length - 2; i >= 0; i -= 1) {
      const [formula, next] = [children[i], children[i + 1]], id = formula.properties?.dataRpFormula;
      if (id == null || equations[id].displayMode || next.type !== 'text') continue;
      const [mark] = next.value.match(/^[.،؛:!?؟»)\]]{1,2}(?=\s|$)/u) ?? [];
      if (!mark) continue;
      const pair = { type: 'element', tagName: 'span', properties: { className: ['stop'] }, children: [formula, { type: 'text', value: mark }] };
      children.splice(i, 2, pair, { type: 'text', value: next.value.slice(mark.length) });
    }
    return undefined;
  });
}

function chapterContent(chapter, index, { images, epub, pageStarts }) {
  let hasMath = false, hasVisual = false, links = 0;
  const styles = new Map();
  keepMarks(chapter.tree, epub.equations);
  function render(node) {
    if (node.type === 'text') return text(node.value);
    if (node.type !== 'element') return '';
    const p = node.properties;
    let tag = node.tagName;
    if (omit.has(tag)) return '';
    if (tag === 'input' && p.type === 'checkbox') return p.checked ? '☑ ' : '☐ ';
    if (!tags.has(tag)) return node.children.map(render).join('');
    const attrs = [];
    const classes = new Set(p.className ?? []);
    const add = (name, value) => attrs.push(` ${name}="${attr(value)}"`);
    const marker = pageStarts.get(p.dataRpBlock);
    if (marker) {
      marker.href = chapter.name + '#' + marker.id;
      marker.markup = `<span epub:type="pagebreak" role="doc-pagebreak" id="${marker.id}" aria-label="${attr(marker.label)}"></span>`;
    }
    if (p.dataRpFormula != null) {
      const item = epub.equations[p.dataRpFormula];
      if (!item?.markup) throw new Error('Invalid EPUB equation.');
      if (epub.math === 'mathml') hasMath = true;
      else hasVisual = true;
      const type = `formula${item.displayMode ? ' equation' : ''}${item.parts ? ' parts' : ''}`;
      const style = item.style ? ` style="${item.style}"` : '';
      return `<bdi class="${type}" dir="ltr"${style}>${item.markup}</bdi>`;
    }
    const footnote = tag === 'li' && p.id && node.children.some((n) => n.tagName === 'p' &&
      n.children.some((child) => child.properties?.dataFootnoteBackref !== undefined));
    if (p.id && !footnote) add('id', p.id);
    if (p.title) add('title', p.title);
    if (p.dataRpNote) add('data-note', p.dataRpNote);
    if (p.lang) { add('lang', p.lang); add('xml:lang', p.lang); }
    if (['rtl', 'ltr', 'auto'].includes(p.dir)) add('dir', p.dir);
    if (p.dataFootnotes !== undefined) {
      classes.add('notes');
      add('epub:type', 'footnotes');
    }
    if (tag === 'ol' && Number.isInteger(p.start)) add('start', p.start);
    if (tag === 'a') {
      if (!p.href) tag = 'span';
      else {
        add('href', address(p.href, chapter, index));
        links++;
        if (p.dataFootnoteRef !== undefined) {
          add('epub:type', 'noteref');
          add('role', 'doc-noteref');
        }
        if (p.dataFootnoteBackref !== undefined) {
          add('role', 'doc-backlink');
          if (p.ariaLabel) add('aria-label', p.ariaLabel);
        }
      }
    }
    if (tag === 'img') {
      const href = images.get(p.src);
      if (!href) throw new Error(`Use only local images in ${chapter.file}.`);
      // A chapter can use the cover asset again. Ignore decorative images.
      if (p.alt !== '') hasVisual = true;
      add('src', href);
      add('alt', p.alt ?? '');
      const mark = markSize(node);
      if (mark) add('style', `width:${mark[0]}em;height:${mark[1]}em`);
      else if (isIcon(node)) {
        classes.add('small');
        if (isSide(node)) classes.add(p.align);
      }
    }
    if (p.dataRpColumns) {
      classes.add('columns');
      // A character of a monospace font is about 0.6em wide.
      add('style', `--width:${(p.dataRpColumns * 0.602).toFixed(1)}`);
    }
    if (tag === 'th') add('scope', p.scope === 'row' ? 'row' : 'col');
    if (tag === 'th' || tag === 'td') {
      if (node.children.some((child) => [child, ...child.children ?? []].some(isSide))) classes.add('box');
      if (p.colSpan > 1) add('colspan', p.colSpan);
      if (p.rowSpan > 1) add('rowspan', p.rowSpan);
    }
    const table = classes.has('table-wrap') && node.children.find(({ tagName }) => tagName === 'table');
    // At 60% of its font size, a table of 19em fits on a phone with large text. A wider one can break at each space.
    if (table && measureTable(table, epub.equations, styles) > 19) classes.add('wide');
    if (styles.has(node)) add('style', styles.get(node));
    if (classes.size) add('class', [...classes].join(' '));
    const start = `<${tag}${attrs.join('')}`;
    const markerHtml = marker?.markup ?? '';
    if (empty.has(tag)) return markerHtml + start + ' />';
    const body = markerHtml + node.children.map(render).join('');
    const content = footnote ? `<aside id="${attr(p.id)}" epub:type="footnote" role="doc-footnote">${body}</aside>` : body;
    return start + '>' + content + `</${tag}>`;
  }
  const body = chapter.tree.children.map(render).join('');
  return { body, links, hasMath, hasVisual };
}

// A name such as (Model Collapse) can wrap on a small screen. Keep each bracket
// outside the LTR run, so it stays beside its Persian neighbour.
const BRACKETS_RE = /(<bdi dir="ltr" class="bidi-isolate[^>]*>)\(([^<]*)\)<\/bdi>/gu;

// A line must not end at the space after « or before a unit, or after the first hyphens of an option.
// Only this place gets the span, so a very narrow column can still break the words beside it.
const SPACE_RE = new RegExp(`(?:(?<=«) |(?<=<bdi [^>]*>[0-9۰-۹][^<]*</bdi>) (?=<bdi [^>]*>${UNIT}</bdi>))(?=[^<>]*<)`, 'gu');
const CODE_RE = /(<pre\b[^>]*>)?<code dir="ltr">[^<]*<\/code>/gu;
const KEEP = '<span class="keep">$&</span>';

export function document(metadata, title, body, type = 'chapter') {
  const language = attr(metadata.language);
  body = body.replace(BRACKETS_RE, '($1$2</bdi>)');
  if (type === 'chapter') { // The navigation document permits no span without a word.
    body = body.replace(SPACE_RE, KEEP).replace(CODE_RE, (code, block) => (block ? code : code.replace(/(?<=[>\s])-{1,2}\w/gu, KEEP)));
    body = `<section epub:type="chapter" role="doc-chapter">${body}</section>`;
  }
  return `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${language}" xml:lang="${language}" dir="${metadata.direction}">
<head><title>${text(title)}</title><link rel="stylesheet" href="style.css" type="text/css" /></head>
<body${type === 'chapter' ? '' : ` epub:type="${type}"`} class="${type}">${body}</body></html>`;
}

export function contentFiles(config, chapters, context, add) {
  const index = assignTargets(chapters);
  let links = 0, visual = false;
  const entries = [];
  for (const chapter of chapters) {
    const { body, hasMath, hasVisual, links: count } = chapterContent(chapter, index, context);
    visual ||= hasVisual;
    add(chapter.name, document(config.metadata, chapter.title, body), hasMath ? 'mathml' : '');
    const dest = chapter.targets.get(chapter.slug);
    if (!dest) throw new Error(`Missing chapter title in ${chapter.file}.`);
    const items = chapter.subheadings.filter((h) => h.depth === 2 && h.text)
      .map((h) => `<li><a href="${chapter.targets.get(h.slug)}">${wrapLatinHtml(h.text, { terms: true })}</a></li>`).join('');
    entries.push(`<li><a href="${dest}">${wrapLatinHtml(chapter.title, { terms: true })}</a>${items ? `<ol>${items}</ol>` : ''}</li>`);
    links += count;
  }
  return { links, contents: entries.join(''), visual };
}
