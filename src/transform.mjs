// GitHub-flavored Markdown → clean book HTML fragments.
// Strategy: slice chapters at mdast level (the README's <div> wrappers live as
// separate top-level `html` nodes, so real headings stay real heading nodes),
// clean GitHub-only presentation, then finish styling passes at hast level.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, extname } from 'node:path';
import { chapterList, indexDocument, markSourceBlocks, resolveBookLink, transformFiles, webHeadings, webOnlyNodes } from './sources.mjs';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkRehype from 'remark-rehype';
import rehypeRaw from 'rehype-raw';
import rehypeStringify from 'rehype-stringify';
import { visit, SKIP, EXIT } from 'unist-util-visit';
import { toString as mdastToString } from 'mdast-util-to-string';
import { createSecurityDefaults } from './defaults.mjs';
import { analyzeBidiText, BIDI_CONTROL_RE, segmentBidiText, segmentCodeText } from './bidi.mjs';
import { renderMermaid } from './mermaid.mjs';
import { highlight } from './highlight.mjs';
import { escapeHtmlAttribute, escapeHtmlText, sanitizeRawHtml } from './html.mjs';
import { assertNetworkAsset, normalizeNetworkPolicy } from './network.mjs';
import { resolveContainedSource } from './paths.mjs';
import { matchesProseRule } from './content-rules.mjs';

/* ---------------- emoji helpers (twemoji naming rules) ---------------- */

export const EMOJI_RE =
  /[\u{1F1E6}-\u{1F1FF}]{2}|(?:\p{Extended_Pictographic}️?(?:\p{Emoji_Modifier})?)(?:‍\p{Extended_Pictographic}️?(?:\p{Emoji_Modifier})?)*|[#*0-9]️⃣/gu;

const TRAILING_EMOJI_RE =
  /(?:\s|\/|️|‍|⃣|\p{Extended_Pictographic}|\p{Emoji_Modifier}|[\u{1F1E6}-\u{1F1FF}])+$/u;

function toCodePoint(str, sep = '-') {
  const r = [];
  let c = 0, p = 0, i = 0;
  while (i < str.length) {
    c = str.charCodeAt(i++);
    if (p) { r.push((0x10000 + ((p - 0xd800) << 10) + (c - 0xdc00)).toString(16)); p = 0; }
    else if (c >= 0xd800 && c <= 0xdbff) p = c;
    else r.push(c.toString(16));
  }
  return r.join(sep);
}

// twemoji drops FE0F from the filename unless the sequence contains a ZWJ
export function twemojiFile(emoji) {
  const cleaned = emoji.includes('‍') ? emoji : emoji.replace(/️/g, '');
  return toCodePoint(cleaned) + '.svg';
}

/* ---------------- bidi helper: isolate technical LTR runs ---------------- */

function bidiClasses(value) {
  return value.includes(' ')
    ? ['bidi-isolate', 'latin-isolate']
    : ['bidi-isolate', 'latin-isolate', 'latin-token'];
}

/** Wraps technical LTR phrases in <bdi> without changing source order. */
export function wrapLatinHtml(text, options) {
  return segmentBidiText(text, '', options).map((segment) => {
    if (!segment.direction) return escapeHtmlText(segment.text);
    return `<bdi dir="${segment.direction}" class="${bidiClasses(segment.text).join(' ')}">${escapeHtmlText(segment.text)}</bdi>`;
  }).join('');
}

// Keep mixed RTL examples in source order. Splitting every technical run
// reverses adjacent operators and times. A single-token backtick span is
// an explicit code unit, though, and needs isolation for trailing slashes.
function renderRtlLine(line) {
  return line.split(/(`[^`\n]+`)/u).map((part) => {
    if (!/^`[^`\s]+`$/u.test(part)) return escapeHtmlText(part);
    const token = part.slice(1, -1);
    const segments = segmentBidiText(token);
    return segments.length === 1 && segments[0].direction === 'ltr'
      ? `<bdi dir="ltr" class="${bidiClasses(part).join(' ')}">${escapeHtmlText(part)}</bdi>`
      : escapeHtmlText(part);
  }).join('');
}

function renderMixedBidiLines(value, documentDirection) {
  return String(value).split('\n').map((line) => {
    const bidi = analyzeBidiText(line, {
      context: 'text-fence-line',
      documentDirection,
    });
    const content = bidi.direction === 'rtl' ? renderRtlLine(line) : escapeHtmlText(line);
    const empty = line ? '' : ' bidi-line--empty';
    return `<span class="bidi-line${empty}" dir="${bidi.direction}" data-bidi-kind="${bidi.kind}">${content}</span>`;
  }).join('');
}

// Code in an EPUB page. A Persian piece and a Latin run have their own direction, and the text stays the same.
const codeToHast = (segments) => segments.map(({ text, direction, segments: inner }) => (direction
  ? { type: 'element', tagName: 'bdi', properties: { dir: direction }, children: codeToHast(inner ?? [{ text }]) }
  : { type: 'text', value: text }));

// An EPUB keeps the line ends of a fence as text, so that a copy is equal to the source.
function renderEpubFence(value, direction, documentDirection) {
  if (direction === 'ltr') {
    return unified().use(rehypeStringify).stringify({ type: 'root', children: codeToHast(segmentCodeText(value)) });
  }
  return value.split('\n').map((line) => {
    if (analyzeBidiText(line, { context: 'text-fence-line', documentDirection }).direction === 'ltr') {
      return `<bdi dir="ltr">${escapeHtmlText(line)}</bdi>`;
    }
    // An English sentence in quotes keeps its own last mark.
    return renderRtlLine(line).replace(/(?<=[«“])[A-Za-z][^«»“”<>\p{Script=Arabic}]*[.?!](?=[»”])/gu, '<bdi dir="ltr">$&</bdi>');
  }).join('\n');
}

function startsWithLatinProse(value) {
  const firstLine = String(value).split('\n').find((line) => line.trim())?.trim() ?? '';
  return /^[A-Za-z][A-Za-z'’-]*(?:[ \t]+[A-Za-z][A-Za-z'’-]*){3,}(?:[ \t]|[.,:;!?]|$)/u.test(firstLine);
}

function wrapBidiInHastText(node, before, options) {
  return segmentBidiText(node.value, before, options).map((segment) => {
    if (!segment.direction) return { type: 'text', value: segment.text };
    return {
      type: 'element', tagName: 'bdi',
      properties: {
        dir: segment.direction,
        className: bidiClasses(segment.text),
      },
      children: [{ type: 'text', value: segment.text }],
    };
  });
}

function isolateCurrencyInHast(node) {
  if (!node.children) return;
  node.children = node.children.flatMap((child) => {
    if (child.type === 'text' && child.value.includes('$')) {
      return segmentBidiText(child.value).map((segment) => (
        segment.direction === 'ltr' && segment.text.startsWith('$')
          ? {
            type: 'element', tagName: 'bdi',
            properties: { dir: 'ltr', className: ['bidi-isolate'] },
            children: [{ type: 'text', value: segment.text }],
          }
          : { type: 'text', value: segment.text }
      ));
    }
    if (child.type === 'element') isolateCurrencyInHast(child);
    return [child];
  });
}

// The words of a line without Persian text change places when an RTL page wraps it. Make the line one LTR run.
// A Persian number with a Latin unit, such as ۲۴ GiB, keeps its order from right to left.
function isolateLatinLines(node) {
  const lines = [[]];
  for (const child of node.children) {
    const block = /^(?:br|p|div|[uod]l|table|pre|blockquote|figure|h[1-6])$/u.test(child.tagName);
    if (block && child.children) isolateLatinLines(child);
    if (block) lines.push([child], []);
    else lines.at(-1).push(child);
  }
  node.children = lines.flatMap((line) => {
    const texts = [];
    visit({ type: 'root', children: line }, 'text', ({ value }) => { if (value.trim()) texts.push(value); });
    const text = texts.join('');
    if (!/[A-Za-z]/u.test(text) || /[\p{Script=Arabic}،؛؟«»]/u.test(text)) return line;
    // The next pass makes one run of a line such as "Acceptance rate".
    if (texts.length === 1 && segmentBidiText(text.trim(), '', { terms: true }).length === 1) return line;
    const words = (child) => hastText(child).trim();
    const start = line.findIndex(words), end = line.findLastIndex(words) + 1;
    const run = {
      type: 'element', tagName: 'bdi', properties: { dir: 'ltr', className: ['bidi-isolate', 'latin-isolate'] },
      children: line.slice(start, end),
    };
    return [...line.slice(0, start), run, ...line.slice(end)];
  });
}

function isolateBidiDescendants(node, options) {
  if (!node.children) return;
  const skip = new Set(['bdi', 'code', 'pre', 'svg', 'style', 'script']);
  let before = '';
  node.children = node.children.flatMap((child) => {
    // A formula or a link can split a sentence into several text nodes.
    const context = before;
    before = child.tagName === 'br' ? '' : context + hastText(child);
    if (child.type === 'text') return wrapBidiInHastText(child, context, options);
    if (child.type === 'element' && !skip.has(child.tagName)) isolateBidiDescendants(child, options);
    return [child];
  });
}

function classNames(node) {
  const value = node?.properties?.className;
  if (Array.isArray(value)) return value.map(String);
  return value ? [String(value)] : [];
}

function hastText(node) {
  if (node?.type === 'text') return node.value;
  return (node?.children ?? []).map(hastText).join('');
}

function wrapHeadingTableGroups(parent) {
  if (!parent?.children) return;

  for (const child of parent.children) {
    if (child.type === 'element') wrapHeadingTableGroups(child);
  }

  for (let i = 0; i < parent.children.length; i++) {
    const heading = parent.children[i];
    if (heading.type !== 'element' || !['h2', 'h3', 'h4'].includes(heading.tagName)) continue;

    let tableIndex = i + 1;
    while (
      tableIndex < parent.children.length
      && parent.children[tableIndex].type === 'text'
      && !parent.children[tableIndex].value.trim()
    ) {
      tableIndex++;
    }

    const tableWrap = parent.children[tableIndex];
    const tableClasses = classNames(tableWrap);
    if (
      tableWrap?.type !== 'element'
      || tableWrap.tagName !== 'div'
      || !tableClasses.includes('table-wrap')
      || tableClasses.includes('table-wrap--long')
    ) continue;

    const children = parent.children.slice(i, tableIndex + 1);
    parent.children.splice(i, children.length, {
      type: 'element',
      tagName: 'div',
      properties: { className: ['heading-table-group'] },
      children,
    });
  }
}

function groupMixedHeadingTerm(node) {
  if (node.children?.length !== 1 || node.children[0].type !== 'text') return;
  const value = node.children[0].value;
  const match = value.match(/^(.*?\([ \t]*[A-Za-z][A-Za-z0-9۰-۹./+#&_\- \t]*[ \t]*\))(.*)$/u);
  if (!match) return;
  node.children = [
    {
      type: 'element', tagName: 'span',
      properties: { className: ['heading-mixed-term'] },
      children: [{ type: 'text', value: match[1] }],
    },
    { type: 'text', value: match[2] },
  ];
}

/* ---------------- callout classification ---------------- */

const CALLOUT_KINDS = {
  '💡': { kind: 'tip', label: 'نکته' },
  '⚠️': { kind: 'warn', label: 'هشدار' },
  '🚨': { kind: 'warn', label: 'هشدار' },
  '📅': { kind: 'date', label: 'به‌روزرسانی' },
  '🧠': { kind: 'note', label: 'نکته' },
  '🆕': { kind: 'new', label: 'تازه' },
  '🎯': { kind: 'note', label: 'هدف' },
  '📋': { kind: 'note', label: 'یادداشت' },
  '🔒': { kind: 'warn', label: 'امنیت' },
  '⭐': { kind: 'star', label: 'حمایت' },
};

function boundaryCalloutEmoji(text) {
  const markerLine = text.split(/\r?\n/u, 1)[0];
  const matches = [...markerLine.matchAll(EMOJI_RE)];
  const leading = matches.find((match) => match.index <= 2);
  if (leading) return leading[0];
  const trailing = matches.at(-1);
  if (!trailing) return null;
  return markerLine.slice(trailing.index + trailing[0].length).trim() ? null : trailing[0];
}

/* ---------------- mdast-level helpers ---------------- */

function headingText(node) {
  return mdastToString(node, { includeHtml: !node.data?.bookSlug }).trim();
}

function isNoiseHtml(node) {
  if (node.type !== 'html') return false;
  const v = node.value.trim();
  return (
    /^<\/?div[\s>]/i.test(v) ||
    /^<\/div>$/i.test(v) ||
    /^(?:<br\s*\/?>\s*)+$/i.test(v)
  );
}

function cleanTitle(text) {
  return text.replace(TRAILING_EMOJI_RE, '').trim();
}

function selectTocHeadings(title, headings, toc = {}) {
  const maxDepth = toc.maxDepth ?? 2;
  const chapterOnly = (toc.chapterOnly ?? []).some((prefix) => title.startsWith(prefix));
  if (chapterOnly) return [];
  return headings.filter((heading) => heading.depth <= maxDepth);
}

function renderTextTree(value, ariaLabel) {
  const lines = value.split('\n').map((line) => line.trimEnd()).filter((line) => line.trim());
  if (lines.length < 3) return null;
  const children = lines.slice(1).map((line) => {
    const match = line.match(/^\s*([├└])──\s+(.+?)\s*$/u);
    return match ? { last: match[1] === '└', text: match[2] } : null;
  });
  if (children.some((child) => child === null)) return null;

  const rows = children.map((child) => `    <div class="book-tree-child${child.last ? ' is-last' : ''}" role="treeitem">
      <span class="book-tree-branch" aria-hidden="true"></span>
      <span class="book-tree-node">${wrapLatinHtml(child.text)}</span>
    </div>`).join('\n');
  return `<div class="book-tree" role="tree" aria-label="${escapeHtmlAttribute(ariaLabel)}">
  <div class="book-tree-root" role="treeitem">${wrapLatinHtml(lines[0].trim())}</div>
  <div class="book-tree-children" role="group">
${rows}
  </div>
</div>`;
}

/* ---------------- GitHub anchor slugger ----------------
   GitHub keeps letters/digits/marks (incl. VS16 U+FE0F), ZWNJ, «-» and «_»;
   drops everything else (punctuation, parens, emoji base chars = \p{So},
   ZWJ); spaces become dashes. Validated against every hand-written anchor
   in the README. github-slugger diverges on emoji/VS16, hence this one. */

function githubSlugChars(value) {
  return [...String(value).toLowerCase()]
    .filter((ch) => ch === '-' || ch === '_' || ch === '‌' || /[\p{L}\p{N}\p{M}\s]/u.test(ch))
    .join('')
    .replace(/\s/g, '-');
}

export class GithubSlugger {
  constructor() { this.counts = new Map(); }
  slug(text) {
    return this.nextName(githubSlugChars(text));
  }
  nextName(base) {
    // A literal "Intro 1" and a repeated "Intro" both request "intro-1".
    let name = base;
    let suffix = this.counts.get(base) ?? 0;
    while (this.counts.has(name)) name = `${base}-${++suffix}`;
    this.counts.set(base, suffix);
    if (name !== base) this.counts.set(name, 0);
    return name;
  }
}

/** loose form used to match hrefs whose anchors contain ZWJ-emoji leftovers */
export function looseAnchor(value) {
  return githubSlugChars(value).replace(/️/g, '');
}

/** Whole-book selection: the standalone intro (before the hand-written GitHub
 *  TOC) plus every numbered chapter after it, grouped into configured parts. */
export function selectBook(tree, structure) {
  const kids = tree.children;
  const isH1 = (n) => n.type === 'heading' && n.depth === 1;
  const introIdx = kids.findIndex((n) => isH1(n) && headingText(n).startsWith(structure.introHeading));
  const tocIdx = kids.findIndex((n) => isH1(n) && headingText(n).startsWith(structure.githubTocHeading));
  if (introIdx === -1) throw new Error(`intro chapter not found: ${structure.introHeading}`);
  if (tocIdx === -1 || tocIdx <= introIdx) throw new Error('GitHub TOC heading not found after the intro');
  const afterToc = kids.findIndex((n, i) => i > tocIdx && isH1(n));
  if (afterToc === -1) throw new Error('no chapters found after the GitHub TOC');

  const bookNodes = [...kids.slice(introIdx, tocIdx), ...kids.slice(afterToc)];

  // group into chapters at h1 boundaries, assigning parts by startHeading
  const partStarts = structure.parts.map((p, i) => ({
    ...p,
    number: i + 1,
    key: cleanTitle(p.startHeading),
  }));
  const parts = [];
  const chapters = [];
  const introKey = cleanTitle(structure.introHeading);
  let currentPart = null;
  let currentChapter = null;
  let displayNumber = 0;
  for (const node of bookNodes) {
    if (isH1(node)) {
      const title = cleanTitle(headingText(node));
      const isIntroduction = title.startsWith(introKey) && currentPart === null;
      const startsPart = partStarts.find((p) => title.startsWith(p.key));
      if (startsPart) {
        currentPart = { number: startsPart.number, title: startsPart.title, chapters: [] };
        parts.push(currentPart);
      }
      if (isIntroduction) {
        currentChapter = {
          number: chapters.length + 1,
          displayNumber: null,
          part: null,
          isPartStart: false,
          isIntroduction: true,
          nodes: [node],
        };
        chapters.push(currentChapter);
        continue;
      }
      if (!currentPart) throw new Error(`chapter before any configured part: ${title}`);
      displayNumber += 1;
      currentChapter = {
        number: chapters.length + 1,
        displayNumber,
        part: currentPart,
        isPartStart: Boolean(startsPart),
        isIntroduction: false,
        nodes: [node],
      };
      chapters.push(currentChapter);
      currentPart.chapters.push(currentChapter);
    } else if (currentChapter) {
      currentChapter.nodes.push(node);
    }
  }
  if (parts.length !== structure.parts.length) {
    const found = new Set(parts.map((p) => p.number));
    const missing = partStarts.filter((p) => !found.has(p.number)).map((p) => p.startHeading);
    throw new Error(`part starts not found in README: ${missing.join(' | ')}`);
  }
  return { parts, chapters };
}

/* ---------------- per-chapter mdast cleaning ---------------- */

function cleanChapterMdast(nodes, ctx) {
  const out = [];
  const directions = []; // One item for each open <div>.
  for (const n of nodes) {
    if (isNoiseHtml(n)) {
      for (const [tag] of n.value.matchAll(/<\/?div\b[^>]*>/giu)) {
        if (tag.startsWith('</')) directions.pop();
        else directions.push(tag.match(/\bdir=["']?(\w+)/iu)?.[1]);
      }
      continue;
    }
    if (n.type === 'thematicBreak') continue; // decorative --- separators
    // An author can wrap program output in <div dir="ltr">. Then Persian cells do not make it an RTL text.
    if (n.type === 'code') n.data = { ...n.data, ltr: directions.findLast(Boolean) === 'ltr' };
    out.push(n);
  }
  const root = { type: 'root', children: out };

  // headings: record slug from ORIGINAL text (GitHub behavior), then strip
  // trailing emoji for the book, and demote h4->strong-para styling via class.
  visit(root, 'heading', (node) => {
    const original = headingText(node);
    const slug = node.data?.bookSlug ?? ctx.slugger.slug(original);
    const clean = original.replace(TRAILING_EMOJI_RE, '').trim();
    node.data = {
      hProperties: { id: slug, 'data-level': node.depth },
    };
    ctx.headings.push({ depth: node.depth, text: clean, slug });
    // replace children with single clean text (styling is CSS's job)
    node.children = [{ type: 'text', value: clean }];
  });

  // Blockquote callouts accept the original leading marker and an RTL-safe
  // trailing marker. The latter lets GitHub choose direction from Persian text.
  visit(root, 'blockquote', (node) => {
    const fullText = mdastToString(node).trim();
    const firstBlockText = mdastToString(node.children?.[0] ?? node).trim();
    const marker = boundaryCalloutEmoji(firstBlockText);
    if (!marker) return;
    const meta = CALLOUT_KINDS[marker] ?? { kind: 'note', label: 'نکته' };
    const className = ['callout', `callout-${meta.kind}`];
    const calloutText = fullText.replace(marker, '').trim();
    for (const rule of ctx.contentRules.calloutClassRules) {
      if (matchesProseRule(calloutText, rule)) className.push(rule.className);
    }
    node.data = {
      hName: 'aside',
      hProperties: { className, 'data-icon': marker },
    };
    // Drop the source marker from whichever text node contains it. The icon
    // column replaces it in the rendered book.
    visit(node, 'text', (t) => {
      if (t.value.includes(marker)) {
        t.value = t.value
          .replace(marker, '')
          .replace(/^\s*/u, '')
          .replace(/\s*$/u, '');
        return EXIT;
      }
    });
  });

  visit(root, 'paragraph', (node) => {
    const text = mdastToString(node);
    for (const rule of ctx.contentRules.paragraphClassRules) {
      if (!matchesProseRule(text, rule)) continue;
      node.data = {
        ...(node.data ?? {}),
        hProperties: {
          ...(node.data?.hProperties ?? {}),
          className: String(rule.className).split(/\s+/).filter(Boolean),
        },
      };
    }
  });

  return root;
}

/* ---------------- code fences: shiki + mermaid ---------------- */

/* Author figures: markdown images (e.g. images/vis-01-….png) become the same
 * <figure class="diagram"> as mermaid output, sized from the PNG header so
 * Vivliostyle prints them correctly; files are registered for the dist copy. */
function pngSize(path) {
  const buf = readFileSync(path);
  if (buf.length < 24 || buf.readUInt32BE(12) !== 0x49484452) return null; // "IHDR"
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function isNonLocalImage(reference) {
  return reference.startsWith('//') || /^[a-z][a-z\d+.-]*:/iu.test(reference);
}

function registerLocalImage(reference, ctx) {
  if (isNonLocalImage(reference)) {
    assertNetworkAsset(reference, ctx.network, 'Remote image');
    return null;
  }
  if (!ctx.sourceDir) return null;
  const pathReference = reference.split(/[?#]/u, 1)[0];
  const resolved = resolveContainedSource({
    baseDirectory: ctx.sourceDir,
    projectRoot: ctx.projectRoot ?? ctx.sourceDir,
    reference: pathReference,
    label: 'Image path',
  });
  if (!resolved.exists) {
    if (!ctx.missingImages.has(reference)) {
      ctx.missingImages.add(reference);
      ctx.diagnostics?.push({ code: 'MISSING_FIGURE_FILE', detail: reference });
    }
    return null;
  }

  const bytes = readFileSync(resolved.path);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  ctx.imageReads?.push({ path: resolved.path, sha256 });
  const digest = sha256.slice(0, 24);
  const sourceExtension = extname(resolved.path).toLowerCase();
  const optimize = sourceExtension === '.png';
  const normalUrl = `assets/figures/${digest}${optimize ? '.jpg' : sourceExtension}`;
  const losslessUrl = `assets/figures/${digest}${sourceExtension}`;
  const image = {
    source: resolved.path,
    optimize,
    normalUrl,
    losslessUrl,
  };
  ctx.images.set(normalUrl, image);
  return image;
}

function imageDataAttributes(image) {
  return ` data-readme-press-normal-src="${escapeHtmlAttribute(image.normalUrl)}" data-readme-press-lossless-src="${escapeHtmlAttribute(image.losslessUrl)}"`;
}

function renderImages(root, ctx) {
  visit(root, 'image', (node, index, parent) => {
    if (!parent || !node.url) return;
    const image = registerLocalImage(node.url, ctx);
    if (!image) return;
    const size = image.optimize ? pngSize(image.source) : null;
    const tall = size && size.height / size.width > ctx.imageOptions.tallRatio ? ' diagram--tall' : '';
    const special = ctx.imageOptions.classRules
      .filter((rule) => node.url.endsWith(rule.endsWith))
      .map((rule) => ` ${rule.className}`)
      .join('');
    const marker = node.data?.sourceId ? ` data-rp-block="${node.data.sourceId}"` : '';
    const dims = size ? ` width="${size.width}" height="${size.height}"` : '';
    const fallback = ctx.labels?.imageAlt || 'Image';
    const alt = escapeHtmlAttribute(ctx.epub ? node.alt ?? fallback : node.alt || fallback);
    const linked = parent.type === 'link' || parent.type === 'linkReference';
    const inline = linked && parent.children.length > 1;
    const classes = `diagram${tall}${special}`;
    const inlineAttrs = inline ? ` class="${escapeHtmlAttribute(classes)}"${marker}` : '';
    const img = `<img${inlineAttrs} src="${image.normalUrl}"${imageDataAttributes(image)}${dims} alt="${alt}">`;
    if (linked) {
      // A figure inside an anchor can split the anchor during HTML repair.
      // Keep mixed text and images inline. Wrap a standalone link in a figure.
      parent.children[index] = { type: 'html', value: img };
      if (!inline) {
        const link = { ...parent };
        parent.type = 'figure';
        parent.data = { hName: 'figure', hProperties: { className: classes } };
        if (node.data?.sourceId) parent.data.hProperties['data-rp-block'] = node.data.sourceId;
        parent.children = [link];
      }
    } else {
      parent.children[index] = { type: 'html', value: `<figure class="${classes}"${marker}>${img}</figure>` };
    }
  });
}

// Three or more rows with a wide space between two words are a table in plain text.
// Persian letters have different widths, so they cannot form columns.
function columnCount(text) {
  const rows = text.split('\n').filter((line) => /\S {2,}\S/u.test(line));
  if (rows.length < 3 || /\p{Script=Arabic}/u.test(text)) return 0;
  return Math.max(...rows.map((line) => [...line.trimEnd()].length));
}

async function renderCodeBlocks(root, ctx) {
  const jobs = [];
  visit(root, 'code', (node, index, parent) => {
    jobs.push({ node, index, parent });
  });
  for (const { node, index, parent } of jobs) {
    const lang = (node.lang || '').toLowerCase();
    if (lang === 'mermaid') {
      const d = await renderMermaid(node.value, ctx.mermaid);
      ctx.diagrams.set(d.file, d.path);
      const tall = d.height / d.width > 1.4 ? ' diagram--tall' : '';
      parent.children[index] = {
        type: 'html',
        value: `<figure class="diagram${tall}"><img src="assets/diagrams/${d.file}" data-readme-press-generated width="${d.width}" height="${d.height}" alt="${escapeHtmlAttribute(ctx.labels?.diagramAlt || 'Diagram')}"></figure>`,
      };
    } else if (ctx.epub) {
      // A reader can copy the original indentation, including blank lines.
      const prose = !lang || lang === 'prompt' || lang === 'text';
      const dir = prose && !node.data?.ltr ? analyzeBidiText(node.value, {
        context: 'text-fence', documentDirection: ctx.documentDirection,
      }).direction : 'ltr';
      const columns = prose ? columnCount(node.value) : 0;
      const { noteLines = [], noteNumbers } = node.data ?? {};
      const html = renderEpubFence(node.value, dir, ctx.documentDirection).split('\n').map((line, i) => {
        const note = noteLines.indexOf(i + 1);
        return note < 0 ? line : `${line}<span data-rp-note="${noteNumbers[note]}"></span>`;
      }).join('\n');
      // A Persian prompt or message in a fence is text, not code. A parser drops the first line end in <pre>.
      parent.children[index] = {
        type: 'html',
        value: dir === 'rtl' ? `<pre dir="rtl">\n${html}</pre>`
          : `<pre dir="ltr"${columns ? ` data-rp-columns="${columns}"` : ''}><code dir="ltr">${html}</code></pre>`,
      };
    } else if (['python', 'bash', 'powershell', 'json', 'js', 'javascript', 'yaml'].includes(lang)) {
      const html = await highlight(node.value, lang);
      // long listings must be allowed to fragment across pages
      const long = node.value.split('\n').length > 24 ? ' codeblock--long' : '';
      parent.children[index] = {
        type: 'html',
        value: `<div class="codeblock${long}" dir="ltr" data-lang="${lang}">${html}</div>`,
      };
    } else {
      // Text fences can be Persian examples, equations, or copy-ready prompts.
      // The engineering book uses `text` for equations, numeric worksheets,
      // and English prose prompts. Classify from the opening line rather than
      // the whole fence: later numbers must not turn a prose prompt into a
      // formula or give a numeric worksheet prompt styling.
      const tree = renderTextTree(node.value, ctx.contentRules.treeAriaLabel);
      if (tree) {
        parent.children[index] = { type: 'html', value: tree };
        continue;
      }
      const bidi = analyzeBidiText(node.value, {
        context: 'text-fence',
        documentDirection: ctx.documentDirection,
      });
      const esc = bidi.kind === 'mixed'
        ? renderMixedBidiLines(node.value, ctx.documentDirection)
        : bidi.direction === 'rtl'
          ? wrapLatinHtml(node.value)
          : escapeHtmlText(node.value);
      const isPromptFence = lang === 'prompt'
        || (bidi.direction === 'ltr' && (lang === 'text'
          ? startsWithLatinProse(node.value)
          : bidi.kind === 'ltr-text'));
      if (isPromptFence) {
        const long = node.value.split('\n').length > 18 || node.value.length > 900
          ? ' promptblock--long'
          : '';
        parent.children[index] = {
          type: 'html',
          value: `<div class="promptblock${long}" dir="${bidi.direction}" data-bidi-kind="${bidi.kind}"><pre>${esc}</pre></div>`,
        };
      } else if (bidi.direction === 'ltr') {
        const long = node.value.split('\n').length > 11 || node.value.length > 340
          ? ' example--long'
          : '';
        parent.children[index] = {
          type: 'html',
          value: `<pre class="example example--ltr${long}" dir="ltr" data-bidi-kind="${bidi.kind}">${esc}</pre>`,
        };
      } else {
        const long = node.value.split('\n').length > 11 || node.value.length > 340
          ? ' example--long'
          : '';
        parent.children[index] = {
          type: 'html',
          value: `<pre class="example${long}" dir="rtl" data-bidi-kind="${bidi.kind}">${esc}</pre>`,
        };
      }
    }
  }
  for (const { node, index, parent } of jobs) {
    const block = parent.children[index];
    if (node.data?.sourceId) {
      block.value = block.value.replace(/^<([a-z]+)/u, `<$1 data-rp-block="${node.data.sourceId}"`);
    }
    if (node.data?.snippet) block.value = node.data.snippet + block.value;
    if (node.data?.lineNotes) block.value += node.data.lineNotes;
  }
}

/* ---------------- callout icons (inline SVG, currentColor) ---------------- */

const ICONS = {
  tip: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18h6M10 21h4M12 3a6.5 6.5 0 0 0-3.6 11.9c.7.5 1.1 1.2 1.3 2.1h4.6c.2-.9.6-1.6 1.3-2.1A6.5 6.5 0 0 0 12 3z"/></svg>',
  note: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><circle cx="12" cy="8" r="0.4" fill="currentColor"/></svg>',
  warn: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.5 21.5 20h-19L12 3.5z"/><path d="M12 10v4.5"/><circle cx="12" cy="17.2" r="0.4" fill="currentColor"/></svg>',
  date: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 9.5h17M8 3.2v3M16 3.2v3"/></svg>',
  new: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4.5 13.8 10 19.5 12l-5.7 2-1.8 5.5L10.2 14 4.5 12l5.7-2L12 4.5z"/></svg>',
  star: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3.5 2.65 5.37 5.93.86-4.29 4.18 1.01 5.91L12 17.03l-5.3 2.79 1.01-5.91-4.29-4.18 5.93-.86L12 3.5z"/></svg>',
};

/* ---------------- hast-level passes ---------------- */

// Remark appends "-2" to the second use of a note. Give each label a
// numeric key so a label such as "x-2" cannot take the return link for "x".
function numberFootnoteLabels(root) {
  const keys = new Map();
  visit(root, ['footnoteReference', 'footnoteDefinition'], (node) => {
    const label = node.identifier.toUpperCase();
    if (!keys.has(label)) keys.set(label, String(keys.size + 1));
    node.identifier = keys.get(label);
  });
}

// Resolve Remark's links while author HTML is still raw text. A manual
// list can use the same IDs and attributes as the generated footnotes.
function indexFootnotes(tree, chapterNumber, headings) {
  const section = tree.children.find((node) => node.tagName === 'section' && node.properties.dataFootnotes !== undefined);
  const definitions = section?.children.find((node) => node.tagName === 'ol');
  if (!definitions) return;
  const targets = new Map();
  const links = [];
  // In single-file books, a heading can already use the proposed ID.
  const unique = (id) => {
    while (headings.has(id)) id += '-note';
    return id;
  };
  const prefix = `rp-footnotes-${chapterNumber}`;
  const label = unique(prefix);
  visit(tree, 'element', ({ tagName, properties }, _, parent) => {
    const id = properties?.id;
    if (parent === section && tagName === 'h2' && id === 'footnote-label') {
      properties.id = label;
      return;
    }
    if (tagName === 'a' && properties.dataFootnoteBackref !== undefined) {
      links.push(properties);
      return;
    }
    if (tagName === 'a' && properties?.dataFootnoteRef !== undefined) {
      links.push(properties);
      properties.ariaDescribedBy = [label];
    } else if (parent !== definitions || tagName !== 'li') return;
    properties.id = unique(`${prefix}-${targets.size + 1}`);
    targets.set('#' + id, '#' + properties.id);
  });
  for (const link of links) {
    if (!targets.has(link.href)) throw new Error(`No printed target for ${link.href}`);
    link.href = targets.get(link.href);
  }
  return new Set(targets.values());
}

function hastPasses(tree, ctx, footnotes) {
  // 0) answer disclosures are useful on GitHub, but native <details> is
  // collapsed by print engines and can emit a stray "Details" continuation
  // label when its contents cross a page. Turn it into an ordinary printable
  // block while retaining the source README's interactive form.
  visit(tree, 'element', (node) => {
    if (node.tagName !== 'details') return;
    node.tagName = 'div';
    node.properties = {
      ...(node.properties ?? {}),
      className: [...classNames(node), 'answer-details'],
    };
    for (const child of node.children ?? []) {
      if (child.type !== 'element' || child.tagName !== 'summary') continue;
      child.tagName = 'div';
      child.properties = {
        ...(child.properties ?? {}),
        className: [...classNames(child), 'answer-summary'],
      };
    }
    return SKIP;
  });

  // 1) callouts: wrap children into icon + content columns
  visit(tree, 'element', (node) => {
    if (node.tagName !== 'aside') return;
    const cls = node.properties?.className ?? [];
    if (!cls.includes('callout')) return;
    const kind = String(cls.find((c) => String(c).startsWith('callout-')) ?? 'callout-note')
      .replace('callout-', '');
    const inner = node.children;
    node.children = [
      {
        type: 'element', tagName: 'div',
        properties: { className: ['callout-icon'] },
        children: [{ type: 'raw', value: ICONS[kind] ?? ICONS.note }],
      },
      {
        type: 'element', tagName: 'div',
        properties: { className: ['callout-content'] },
        children: inner,
      },
    ];
    delete node.properties['data-icon'];
    return SKIP;
  });
  // 2) internal links: keep if target exists in the sliced book, else unwrap.
  // Repository-relative document links must become public URLs before the PDF
  // renderer resolves them against its localhost build server.
  visit(tree, 'element', (node, index, parent) => {
    if (node.tagName !== 'a' || !parent) return;
    const href = node.properties?.href ?? '';
    const footnoteLink = node.properties?.dataFootnoteRef !== undefined
      || node.properties?.dataFootnoteBackref !== undefined;
    if (footnoteLink && footnotes?.has(href)) return;
    if (ctx.expectedLinks && href.startsWith('//')) {
      node.properties.href = new URL(href, ctx.repository.url).href;
    } else if (ctx.documents || (ctx.expectedLinks && !href.startsWith('#'))) {
      const line = node.properties?.dataRpLine ?? node.position?.start?.line;
      node.properties.href = resolveBookLink(href, ctx, line);
    } else if (typeof href === 'string' && ['CONTRIBUTING.md', './CONTRIBUTING.md'].includes(href)) {
      node.properties.href = `${ctx.repository.url}/blob/${ctx.repository.branch}/CONTRIBUTING.md`;
    } else if (typeof href === 'string' && ['LICENSE', './LICENSE'].includes(href)) {
      node.properties.href = `${ctx.repository.url}/blob/${ctx.repository.branch}/LICENSE`;
    } else if (typeof href === 'string' && href.startsWith('#')) {
      const target = decodeURIComponent(href.slice(1));
      if (ctx.webTargets?.has(target)) {
        node.properties.href = '#' + ctx.webTargets.get(target);
      } else if (!ctx.headings.some((h) => h.slug === target)) {
        // legacy anchors with ZWJ-emoji leftovers still resolve loosely
        const loose = looseAnchor(target);
        const hit = ctx.headings.find((h) => looseAnchor(h.slug) === loose);
        if (hit) {
          node.properties.href = `#${hit.slug}`;
        } else {
          ctx.diagnostics?.push({ code: 'UNRESOLVED_INTERNAL_LINK', detail: href });
          parent.children.splice(index, 1, ...node.children);
          return index;
        }
      }
    }
  });

  if (ctx.expectedLinks) {
    visit(tree, 'element', (node) => {
      if (node.tagName !== 'a' || !node.properties?.href) return;
      const line = Number(node.properties.dataRpLine ?? node.position?.start?.line);
      node.properties.dataRpLink = String(ctx.expectedLinks.length);
      ctx.expectedLinks.push({
        target: node.properties.href, file: ctx.sourceFile, ...(line ? { line } : {}),
      });
    });
  }

  // 2.5) Prose, headings, and table cells: isolate mixed-script runs. Single
  // tokens also receive a no-break class, so names such as Persian-Phi and
  // values such as 400K stay intact without forcing long phrases onto one line.
  // The PDF template isolates its own chapter titles.
  const blocks = ['p', 'li', 'dt', 'dd', 'figcaption', 'h2', 'h3', 'h4', 'td', 'th', ...(ctx.epub ? ['h1'] : [])];
  visit(tree, 'element', (node) => {
    if (!blocks.includes(node.tagName)) return;
    if (['h2', 'h3', 'h4'].includes(node.tagName)) groupMixedHeadingTerm(node);
    if (ctx.epub) isolateLatinLines(node);
    isolateBidiDescendants(node, { terms: ctx.epub });
    return SKIP;
  });

  // Highlighted code has its own spans, so the prose pass above cannot reach
  // a Persian output comment. Keep currency and its number in one LTR run.
  visit(tree, 'element', (node) => {
    if (!classNames(node).includes('codeblock')) return;
    isolateCurrencyInHast(node);
    return SKIP;
  });

  // 3) tables: wrap for overflow control; long tables may break across pages
  visit(tree, 'element', (node, index, parent) => {
    if (node.tagName !== 'table' || !parent) return;
    if (parent.tagName === 'div' && parent.properties?.className?.includes('table-wrap')) return;
    // Some parsers keep whitespace nodes between rows and cells.
    const rowCount = (node.children ?? [])
      .filter((section) => section.tagName === 'thead' || section.tagName === 'tbody')
      .reduce((sum, section) => sum + section.children.filter((row) => row.tagName === 'tr').length, 0);
    const headerRow = node.children
      ?.find((child) => child.type === 'element' && child.tagName === 'thead')
      ?.children
      ?.find((child) => child.type === 'element' && child.tagName === 'tr');
    const headerText = (headerRow?.children ?? [])
      .filter((cell) => cell.tagName === 'th' || cell.tagName === 'td')
      .map(hastText).join(' | ');
    const configuredClasses = (ctx.contentRules.tableClassRules ?? [])
      .filter((rule) => headerText.includes(String(rule.headerContains ?? '')))
      .flatMap((rule) => String(rule.className ?? '').split(/\s+/u).filter(Boolean));
    const cls = ['table-wrap', ...new Set(configuredClasses)];
    if (rowCount > 12) cls.push('table-wrap--long');
    parent.children[index] = {
      type: 'element', tagName: 'div',
      properties: { className: cls },
      children: [node],
    };
    return SKIP;
  });

  // 3.5) A short table is already atomic in paged media. Keep its heading in
  // the same atomic wrapper so Vivliostyle never starts the mixed RTL/LTR
  // heading, rolls the table to the next page, and leaves a stale fragment.
  wrapHeadingTableGroups(tree);

  // 4) inline code inside RTL prose: isolate LTR
  visit(tree, 'element', (node) => {
    if (node.tagName === 'code') {
      const cls = node.properties.className;
      const inShiki = Array.isArray(cls) && cls.some((c) => String(c).startsWith('shiki'));
      if (inShiki || (ctx.epub && node.properties.dir)) return;
      node.properties.dir = 'ltr';
      if (!ctx.epub || node.children.length !== 1 || node.children[0].type !== 'text') return;
      const segments = segmentCodeText(node.children[0].value);
      const [{ direction, segments: inner }] = segments;
      const prose = segments.length === 1 && direction; // A Persian prompt between two backticks is a sentence.
      if (prose) node.properties.dir = direction;
      node.children = codeToHast(prose ? inner : segments);
    }
  });

  if (ctx.epub) return; // Keep Unicode emoji in reflowable text.

  // 5) emoji in text → local twemoji SVG imgs (skip code/pre/svg subtrees)
  const SKIP_TAGS = new Set(['pre', 'code', 'svg', 'style', 'script']);
  const walk = (node) => {
    if (node.type === 'element' && SKIP_TAGS.has(node.tagName)) return;
    if (!node.children) return;
    const next = [];
    for (const child of node.children) {
      if (child.type !== 'text' || !EMOJI_RE.test(child.value)) {
        walk(child);
        next.push(child);
        continue;
      }
      EMOJI_RE.lastIndex = 0;
      let last = 0;
      for (const m of child.value.matchAll(EMOJI_RE)) {
        if (m.index > last) next.push({ type: 'text', value: child.value.slice(last, m.index) });
        const file = twemojiFile(m[0]);
        ctx.usedEmoji.add(file);
        next.push({
          type: 'element', tagName: 'img',
          properties: { className: ['emoji'], src: `assets/twemoji/${file}`, alt: m[0] },
          children: [],
        });
        last = m.index + m[0].length;
      }
      if (last < child.value.length) next.push({ type: 'text', value: child.value.slice(last) });
    }
    node.children = next;
  };
  walk(tree);
}

function registerRawHtmlImages(tree, ctx) {
  visit(tree, 'element', (node) => {
    if (node.tagName !== 'img') return;
    const properties = node.properties ?? {};
    if (properties.dataReadmePressNormalSrc !== undefined
      || properties.dataReadmePressGenerated !== undefined) return;
    const source = properties.src;
    if (typeof source !== 'string' || !source) return;
    const image = registerLocalImage(source, ctx);
    if (!image) return;
    if (ctx.epub) properties.alt ??= ctx.labels?.imageAlt || 'Image';
    properties.src = image.normalUrl;
    properties.dataReadmePressNormalSrc = image.normalUrl;
    properties.dataReadmePressLosslessSrc = image.losslessUrl;
    if (image.optimize) {
      const size = pngSize(image.source);
      if (size) {
        properties.width ??= size.width;
        properties.height ??= size.height;
      }
    }
    node.properties = properties;
  });
}

function applyRawHtmlPolicy(tree, ctx) {
  if (ctx.rawHtml === 'trusted') return;
  visit(tree, 'html', (node) => {
    if (ctx.rawHtml === 'deny') {
      throw new Error('Raw HTML is disabled by security.rawHtml=deny.');
    }
    const sanitized = sanitizeRawHtml(node.value);
    if (sanitized !== node.value) {
      ctx.diagnostics.push({
        code: 'RAW_HTML_SANITIZED',
        detail: node.value.slice(0, 120).replace(/\s+/gu, ' '),
      });
    }
    node.value = sanitized;
  });
}

function rejectDeniedRawHtml(nodes, ctx) {
  if (ctx.rawHtml !== 'deny') return;
  for (const node of nodes) {
    let found = false;
    visit(node, 'html', () => {
      found = true;
      return EXIT;
    });
    if (found) throw new Error('Raw HTML is disabled by security.rawHtml=deny.');
  }
}

const SAFE_MARKDOWN_LINK_SCHEMES = new Set(['http', 'https', 'mailto']);

function markdownLinkScheme(value) {
  const normalized = String(value ?? '').replace(/[\u0000-\u0020\u007f]/gu, '');
  return normalized.match(/^([a-z][a-z\d+.-]*):/iu)?.[1]?.toLowerCase() ?? null;
}

function applyMarkdownLinkPolicy(tree, ctx) {
  visit(tree, 'link', (node, index, parent) => {
    if (!parent || typeof index !== 'number') return;
    const scheme = markdownLinkScheme(node.url);
    if (!scheme || SAFE_MARKDOWN_LINK_SCHEMES.has(scheme)) return;
    ctx.diagnostics.push({ code: 'UNSAFE_LINK_SCHEME', detail: scheme });
    parent.children.splice(index, 1, ...node.children);
    return index;
  });

  const unsafeDefinitions = new Map();
  visit(tree, 'definition', (node) => {
    const scheme = markdownLinkScheme(node.url);
    if (scheme && !SAFE_MARKDOWN_LINK_SCHEMES.has(scheme)) {
      unsafeDefinitions.set(String(node.identifier ?? '').toLowerCase(), scheme);
    }
  });
  const reported = new Set();
  visit(tree, 'linkReference', (node, index, parent) => {
    if (!parent || typeof index !== 'number') return;
    const identifier = String(node.identifier ?? '').toLowerCase();
    const scheme = unsafeDefinitions.get(identifier);
    if (!scheme) return;
    if (!reported.has(identifier)) {
      ctx.diagnostics.push({ code: 'UNSAFE_LINK_SCHEME', detail: scheme });
      reported.add(identifier);
    }
    parent.children.splice(index, 1, ...node.children);
    return index;
  });
}

function stringifyImageVariant(tree, processor, quality) {
  const variantTree = structuredClone(tree);
  visit(variantTree, 'element', (node) => {
    if (node.tagName !== 'img') return;
    const properties = node.properties ?? {};
    const normal = properties.dataReadmePressNormalSrc;
    const lossless = properties.dataReadmePressLosslessSrc;
    if (typeof normal === 'string' && typeof lossless === 'string') {
      properties.src = quality === 'normal' ? normal : lossless;
    }
    delete properties.dataReadmePressNormalSrc;
    delete properties.dataReadmePressLosslessSrc;
    delete properties.dataReadmePressGenerated;
  });
  return processor.stringify(variantTree);
}

/* ---------------- public API ---------------- */

export async function transformReadme(markdown, config, ctxExtra = {}) {
  const securityDefaults = createSecurityDefaults();
  const ctx = {
    slugger: new GithubSlugger(),
    headings: [],
    usedEmoji: new Set(),
    diagrams: new Map(),
    images: new Map(),
    missingImages: new Set(),
    diagnostics: [],
    repository: config.repository,
    imageOptions: config.images,
    contentRules: config.contentRules,
    labels: config.labels,
    documentDirection: config.metadata?.direction ?? 'rtl',
    mermaid: config.mermaid,
    projectRoot: config.contentRoot ?? config.projectRoot,
    repositoryRoot: config.repositoryRoot,
    rawHtml: config.security?.rawHtml ?? securityDefaults.rawHtml,
    network: normalizeNetworkPolicy(
      config.security?.network ?? securityDefaults.network,
      config.security?.allowHosts ?? [],
    ),
    ...ctxExtra,
  };

  if (BIDI_CONTROL_RE.test(markdown)) {
    ctx.diagnostics.push({
      code: 'SOURCE_BIDI_CONTROL',
      detail: 'Source Markdown contains an invisible bidi control; keep logical text order and let README Press isolate mixed runs.',
    });
  }

  const content = (config.math || config.examples) ? await import('./content.mjs') : null;
  const multi = Array.isArray(config.source);
  const files = transformFiles(markdown, config, ctx.sources);
  const mdast = { type: 'root', children: [] };
  const origins = new Map();
  if (multi) ctx.documents = new Map();
  if (config.sourceMap) {
    ctx.blocks = [];
    ctx.expectedLinks = [];
  }
  for (const file of files) {
    // Keep original bytes in the edition hash. Parser offsets exclude a leading BOM.
    const source = { ...file, text: file.text.replace(/^\uFEFF/u, '') };
    const parser = unified().use(remarkParse).use(remarkGfm);
    const tree = config.math ? content.parseContent(parser, source.text, config) : parser.parse(source.text);
    ctx.sourceFile = source.file;
    const hidden = multi ? webOnlyNodes(tree, source.file) : null;
    const indexed = multi || config.sourceMap
      ? { ...source, webHeadings: webHeadings(tree, source, new GithubSlugger(), ctx.rawHtml, hidden) }
      : source;
    const doc = multi ? indexDocument(tree, indexed, new GithubSlugger(), ctx.rawHtml, hidden) : indexed;
    if (config.examples) content.bindSnippets(tree, config, ctx);
    if (multi) ctx.documents.set(source.path, doc);
    for (const node of tree.children) {
      mdast.children.push(node);
      if (node.type === 'heading' && node.depth === 1) origins.set(node, doc);
    }
  }
  const { parts, chapters } = multi && !config.structure
    ? chapterList(mdast, config.metadata.title, headingText)
    : selectBook(mdast, config.structure);
  const toc = config.structure && mdast.children.find((node) => node.type === 'heading' && node.depth === 1
    && headingText(node).startsWith(config.structure.githubTocHeading));

  // pass 1: clean + collect headings (slugs must be computed in document order)
  const cleanedChapters = [];
  for (const chapter of chapters) {
    rejectDeniedRawHtml(chapter.nodes, ctx);
    const source = origins.get(chapter.nodes[0]);
    const headingStart = ctx.headings.length;
    const root = cleanChapterMdast(chapter.nodes, ctx);
    if (config.sourceMap) markSourceBlocks(root, source, ctx.blocks);
    const subheadings = ctx.headings
      .slice(headingStart)
      .filter((heading) => heading.depth === 2 || heading.depth === 3);
    applyMarkdownLinkPolicy(root, ctx);
    applyRawHtmlPolicy(root, ctx);
    cleanedChapters.push({ chapter, root, subheadings, source });
  }
  if (multi || config.sourceMap) ctx.printedHeadings = new Set(ctx.headings.map((h) => h.slug));
  if (multi) {
    for (const doc of ctx.documents.values()) {
      doc.firstPrinted = [...doc.anchors.values()].find((slug) => ctx.printedHeadings.has(slug));
    }
    ctx.tocSlug = toc?.data.bookSlug;
  } else if (config.sourceMap) {
    // Single-file print IDs skip the original contents. Web fragments include it.
    ctx.webTargets = new Map();
    for (const [node, names] of cleanedChapters[0].source.webHeadings) {
      const id = node === toc ? 'rp:contents' : node.data?.hProperties?.id;
      if (id) for (const name of names) ctx.webTargets.set(name, id);
    }
  }

  function selectSource(source) {
    ctx.document = source;
    ctx.sourceFile = source.file;
    if (multi) ctx.sourceDir = dirname(source.path);
  }

  // pass 2: code fences (async: mermaid render, shiki) + author figures
  for (const ch of cleanedChapters) {
    selectSource(ch.source);
    if (config.math) await content.renderMath(ch.root, ch.source.text, ctx);
    renderImages(ch.root, ctx);
    await renderCodeBlocks(ch.root, ctx);
  }

  // pass 3: mdast → hast → html per chapter
  const markdownProcessor = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkRehype, { allowDangerousHtml: true });
  const processor = unified()
    .use(rehypeRaw)
    .use(rehypeStringify, { allowDangerousHtml: true });

  const rendered = [];
  for (const { chapter, root, subheadings, source } of cleanedChapters) {
    selectSource(source);
    if (multi || config.sourceMap) numberFootnoteLabels(root);
    const elements = await markdownProcessor.run(root);
    const footnotes = ctx.printedHeadings && indexFootnotes(elements, chapter.number, ctx.printedHeadings);
    const hast = await processor.run(elements);
    registerRawHtmlImages(hast, ctx);
    hastPasses(hast, ctx, footnotes);
    if (ctx.epub) {
      // Keep the semantic nodes. The PDF branch serializes three image variants.
      const heading = ctx.headings.find((h) => h.slug === chapter.nodes[0].data.hProperties.id);
      rendered.push({ tree: hast, title: heading.text, slug: heading.slug, subheadings, file: source.file });
      continue;
    }
    // pull the h1 out — the chapter opener renders it
    let title = '';
    let titleSlug = null;
    visit(hast, 'element', (node, index, parent) => {
      if (node.tagName === 'h1' && parent) {
        title = node.children.map((c) => (c.type === 'text' ? c.value : '')).join('').trim();
        titleSlug = node.properties?.id ?? null;
        parent.children.splice(index, 1);
        return EXIT;
      }
    });
    const htmlByQuality = {
      normal: stringifyImageVariant(hast, processor, 'normal'),
      print: stringifyImageVariant(hast, processor, 'print'),
      high: stringifyImageVariant(hast, processor, 'high'),
    };
    rendered.push({
      number: chapter.number,
      displayNumber: chapter.displayNumber,
      partNumber: chapter.part?.number ?? null,
      partTitle: chapter.part?.title ?? null,
      isPartStart: chapter.isPartStart,
      isIntroduction: chapter.isIntroduction,
      title,
      slug: titleSlug,
      ...(config.sourceMap ? { sourceId: chapter.nodes[0].data.sourceId } : {}),
      subheadings,
      tocHeadings: selectTocHeadings(title, subheadings, config.toc),
      html: htmlByQuality.normal,
      htmlByQuality,
    });
  }

  return {
    parts: parts.map((p) => ({ number: p.number, title: p.title, chapterNumbers: p.chapters.map((c) => c.number) })),
    chapters: rendered,
    headings: ctx.headings,
    usedEmoji: ctx.usedEmoji,
    diagrams: ctx.diagrams,
    images: ctx.images,
    diagnostics: ctx.diagnostics,
    ...(content ? { contentInputs: content.contentInputs(config, ctx) } : {}),
    ...(config.sourceMap ? { blocks: ctx.blocks, expectedLinks: ctx.expectedLinks } : {}),
  };
}
