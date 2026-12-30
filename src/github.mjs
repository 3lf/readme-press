import { existsSync, statSync } from 'node:fs';
import { basename, dirname, extname, join, relative } from 'node:path';
import { visit } from 'unist-util-visit';
import { z } from 'zod';
import { bookSettings, encode, exerciseId, lineOf, portable, readBook } from './book-index.mjs';
import { stageSplit } from './github-split.mjs';
import { webOnlyNodes, webSlug } from './sources.mjs';
import { GithubSlugger } from './transform.mjs';

const README_BYTES = 500 * 1024;
const settings = z.object({
  ...bookSettings,
  maxBytes: z.number().int().positive().optional(),
  maxColumns: z.number().int().positive().default(6),
  direction: z.enum(['rtl', 'ltr']).optional(),
  splitDepth: z.number().int().min(1).max(6).default(1),
}).strict();

function checkMarkup(doc, warn, config) {
  const rtl = config.direction === 'rtl' || (!config.direction && /<div\s+dir=["']rtl["']/iu.test(doc.raw));
  visit(doc.tree, (node) => {
    const line = lineOf(node);
    if (node.type === 'table' && node.align.length > config.maxColumns) {
      warn('WIDE_TABLE', line, `Check the ${node.align.length} columns on a phone.`);
    }
    if (node.type === 'code' && rtl && /^[^\p{L}]*[\p{Script=Arabic}\p{Script=Hebrew}]/u.test(node.value) && node.lang && node.lang !== 'text') {
      warn('RTL_CODE', line, 'Check the direction of this code block. It starts with right-to-left text.');
    }
    if (node.type === 'inlineCode' && rtl && /[a-z]/iu.test(node.value)
        && /^[()[\]{}.,:+-]|[()[\]{}.,:+-]$/u.test(node.value)
        && doc.raw[node.position.start.offset - 1] !== '$') {
      warn('RTL_INLINE', line, 'Check punctuation beside Latin code. Use <code dir="ltr"> if it moves.');
    }
    const formula = node.type === 'code' && node.lang === 'math'
      || node.type === 'inlineCode' && doc.raw[node.position.start.offset - 1] === '$';
    if (formula && /\\(?:newcommand|require|def|href|htmlClass|includegraphics)\b|<[a-z]/iu.test(node.value)) {
      warn('MATH', line, 'Check this formula in GitHub. Avoid custom commands, external content and HTML-like text.');
    }
    if (node.type === 'list') {
      let display, inline;
      visit(node, (item) => {
        if (item.type === 'code' && item.lang === 'math') display = item;
        if (item.type === 'inlineCode' && doc.raw[item.position.start.offset - 1] === '$') inline = true;
      });
      if (display && inline) warn('LIST_MATH', lineOf(display), 'Preview block and inline equations together in this list.');
    }
  });
  visit(doc.html, 'element', (node) => {
    if (['script', 'style', 'iframe', 'form', 'object', 'embed'].includes(node.tagName)
        || node.properties?.style || Object.keys(node.properties ?? {}).some((key) => /^on[A-Z]/u.test(key))) {
      warn('FILTERED_HTML', lineOf(node), 'GitHub can remove this HTML or its styles. Use a Markdown alternative.');
    }
    if (node.tagName === 'picture') {
      warn('PICTURE', lineOf(node), 'Check the image on mobile. Keep a plain image and a text link as alternatives.');
    }
  });
}

// Keep definitions with their references. Keep each exercise with its solution.
function protectedRanges(doc) {
  const ranges = new Map();
  function include(key, line) {
    const [start, end] = ranges.get(key) ?? [line, line];
    ranges.set(key, [Math.min(start, line), Math.max(end, line)]);
  }
  visit(doc.tree, (node) => {
    if (node.identifier) {
      include((node.type.startsWith('footnote') ? 'note:' : 'link:') + node.identifier, lineOf(node));
    }
  });
  for (const [id, entry] of doc.anchors) {
    const exercise = exerciseId(id);
    if (exercise) include('exercise:' + exercise.prefix, entry.line);
  }
  visit(doc.html, 'element', (node) => {
    if (node.tagName === 'div' && node.position
        && /^\s*<div dir="(?:rtl|ltr)">/iu.test(doc.raw)
        && !doc.raw.slice(0, node.position.start.offset).trim()
        && !doc.raw.slice(node.position.end.offset).trim()) return;
    if (node.position) {
      include(node, lineOf(node));
      include(node, node.position.end.line);
    }
  });
  return [...ranges.values()].filter(([first, last]) => first < last);
}

function splitPlan(doc, config, references, replacements) {
  const ranges = protectedRanges(doc);
  const choices = [];
  const children = doc.tree.children;
  const hidden = webOnlyNodes(doc.tree, doc.file);
  const firstHeading = children.find((node) => node.type === 'heading' && !hidden.has(node));
  for (const [i, node] of children.entries()) {
    if (node.type !== 'heading' || node.depth > config.splitDepth || node === firstHeading || hidden.has(node)) continue;
    let first = i;
    while (first > 0) {
      // A printed alias can precede the navigation for the next chapter.
      let index = first - 1;
      while (index >= 0 && hidden.has(children[index])) index--;
      if (index < 0) break;
      const previous = children[index];
      const raw = doc.raw.slice(previous.position.start.offset, previous.position.end.offset);
      const alias = /^(?:<a\s+(?:name|id)=["'][^"']+["']\s*>\s*<\/a>\s*)+$/iu.test(raw);
      const banner = /^<p align="center"[^>]*>(?:<sub>|<a [^>]*><img )/iu.test(raw);
      if (!alias && !banner && !/^<br\s*\/?>$/iu.test(raw)) break;
      first = index;
    }
    const line = lineOf(children[first]);
    if (ranges.some(([a, b]) => a < line && line <= b)) continue;
    const bytes = doc.bytes - Buffer.byteLength(doc.raw.slice(children[first].position.start.offset));
    choices.push({ line, firstBytes: bytes, remainingBytes: doc.bytes - bytes, title: doc.headings.find((h) => h.line === lineOf(node))?.title });
  }
  if (!choices.length) return null;
  const score = (cut) => Math.abs(cut.firstBytes - cut.remainingBytes);
  const cut = choices.sort((a, b) => score(a) - score(b))[0];
  const extension = extname(doc.file);
  let suffix = 2, next;
  do {
    next = `${doc.file.slice(0, -extension.length)}-${suffix++}${extension}`;
  } while (existsSync(join(dirname(doc.path), basename(next))));

  // Both halves stay in the same directory. Recompute duplicate heading IDs per half.
  const slugger = new GithubSlugger();
  const moved = new Map();
  for (const [id, anchor] of doc.anchors) {
    if (anchor.line >= cut.line) moved.set(id, anchor.slug === id ? webSlug(slugger, anchor.title) : id);
  }
  const rewrites = [];
  for (const { from, link, target } of references) {
    if (target.path !== doc.path) continue;
    const origin = from === doc && link.line >= cut.line ? next : from.file;
    const destination = moved.has(target.fragment) ? next : doc.file;
    if ((origin === from.file && destination === doc.file) || (origin === next && destination === next
        && link.href.startsWith('#') && moved.get(target.fragment) === target.fragment)) continue;
    const file = origin === destination ? '' : portable(relative(dirname(origin), destination)).split('/').map(encode).join('/');
    const id = moved.get(target.fragment) ?? target.fragment;
    const query = link.href.split('#')[0].match(/\?.*$/u)?.[0] ?? '';
    const to = file + query + (id ? '#' + encode(id) : '');
    if (to && to !== link.href) {
      replacements.push({ from, link, to });
      rewrites.push({ file: from.file, line: link.line, href: link.href, to });
    }
  }
  return { file: doc.file, next, ...cut, redirects: [...moved].map(([from, to]) => ({ from, to })), rewrites };
}

/** Check an unmodified GitHub book. Never fetch remote resources or rewrite a file. */
export async function runGithub({ configFile, split, out }) {
  if ((split != null) !== (out != null) || split === '' || out === '') throw new Error('Specify both split and out.');
  const book = readBook(configFile, settings);
  const { config, report, diagnostics } = book;
  const assets = new Map(), references = [], candidates = [];
  const limitFor = (file) => /^readme\.(?:md|markdown)$/iu.test(basename(file))
    ? Math.min(config.maxBytes ?? README_BYTES, README_BYTES) : config.maxBytes;
  const files = book.files.map((doc) => {
    const warn = (code, line, message) => report(code, doc, line, message, 'warning');
    const readme = /^readme\.(?:md|markdown)$/iu.test(basename(doc.file));
    const limit = limitFor(doc.file);
    if (limit && doc.bytes >= 0.9 * limit) {
      const policy = readme && limit === README_BYTES ? 'GitHub README' : 'Project';
      if (doc.bytes > limit) report('BYTE_LIMIT', doc, 1, `${policy} limit is ${limit} bytes. Split this file.`);
      else warn('NEAR_LIMIT', 1, `${policy} limit is ${limit} bytes. ${limit - doc.bytes} bytes remain.`);
    }
    if ((limit && doc.bytes >= 0.9 * limit) || split === doc.file) candidates.push(doc);
    checkMarkup(doc, warn, config);
    const textLinks = new Set(), buttons = [];
    for (const link of doc.links) {
      try {
        const target = book.target(doc, link.href);
        if (target) references.push({ from: doc, link, target });
        const key = target ? JSON.stringify([target.path, target.fragment, link.href.split('#')[0].split('?')[1]]) : link.href;
        if (link.hasText) textLinks.add(key);
        if (link.imageOnly) buttons.push({ key, link });
      } catch (error) { report('LINK', doc, link.line, error.message); }
    }
    for (const { key, link } of buttons) {
      if (!textLinks.has(key)) warn('IMAGE_ONLY_LINK', link.line, `Add a text link to ${link.href} for readers without images.`);
    }
    for (const image of doc.images) {
      if (image.alt == null && !image.variant) warn('IMAGE_ALT', image.line, 'Add alt text. Use alt="" only for a decorative image.');
      if (Number(image.width) > 1024) warn('IMAGE_WIDTH', image.line, 'Check the image width on a phone.');
      try {
        const local = book.target(doc, image.href);
        if (!local) warn('REMOTE_IMAGE', image.line, 'This image requires a network connection.');
        else if (!statSync(local.path).isFile()) report('IMAGE', doc, image.line, 'An image path must point to a file.');
        else assets.set(local.path, statSync(local.path).size);
      } catch (error) { report('IMAGE', doc, image.line, error.message); }
    }
    return {
      file: doc.file, bytes: doc.bytes, limit: limit ?? null, remaining: limit ? limit - doc.bytes : null,
      links: doc.links.length, images: doc.images.length, headings: doc.headings.length,
    };
  });
  const plans = [], replacements = [];
  for (const doc of candidates) {
    const plan = splitPlan(doc, config, references, split === doc.file ? replacements : []);
    if (plan) plans.push(plan);
    else report('NO_CUT', doc, 1, 'No safe heading boundary. Review the source or increase splitDepth.', 'warning');
  }
  let staged;
  if (split) {
    const plan = plans.find((entry) => entry.file === split);
    if (!plan) throw new Error('Select a listed file with a safe heading boundary.');
    if (diagnostics.some((issue) => issue.severity === 'error' && (issue.code !== 'BYTE_LIMIT' || issue.file !== split))) {
      throw new Error('Resolve the other preflight errors before staging a split.');
    }
    staged = stageSplit({ configFile, schema: settings, book, plan, replacements, out, limitFor });
  }
  return {
    staged, ok: Boolean(staged) || !diagnostics.some((issue) => issue.severity === 'error'), files,
    assetBytes: [...assets.values()].reduce((sum, size) => sum + size, 0), diagnostics, plans,
  };
}
