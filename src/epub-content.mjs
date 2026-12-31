import { visit } from 'unist-util-visit';
import { escapeHtmlAttribute as attr, escapeHtmlText as text } from './html.mjs';
import { hash } from './epub-assets.mjs';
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

function chapterContent(chapter, index, { images, epub, pageStarts }) {
  let hasMath = false, hasVisual = false, links = 0;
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
      if (Number(p.width) <= 64) classes.add('small');
    }
    if (tag === 'th') add('scope', p.scope === 'row' ? 'row' : 'col');
    if (tag === 'th' || tag === 'td') {
      if (p.colSpan > 1) add('colspan', p.colSpan);
      if (p.rowSpan > 1) add('rowspan', p.rowSpan);
    }
    if (classes.has('table-wrap')) add('tabindex', '0');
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

export function document(metadata, title, body, type = 'chapter') {
  const language = attr(metadata.language);
  body = body.replace(BRACKETS_RE, '($1$2</bdi>)');
  if (type === 'chapter') body = `<section epub:type="chapter" role="doc-chapter">${body}</section>`;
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
      .map((h) => `<li><a href="${chapter.targets.get(h.slug)}">${wrapLatinHtml(h.text)}</a></li>`).join('');
    entries.push(`<li><a href="${dest}">${wrapLatinHtml(chapter.title)}</a>${items ? `<ol>${items}</ol>` : ''}</li>`);
    links += count;
  }
  return { links, contents: entries.join(''), visual };
}
