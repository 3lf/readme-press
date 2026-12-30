import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, relative, sep } from 'node:path';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkRehype from 'remark-rehype';
import rehypeRaw from 'rehype-raw';
import { toString as text } from 'mdast-util-to-string';
import { SKIP, visit } from 'unist-util-visit';
import { resolveContainedSource } from './paths.mjs';

const digest = (value) => createHash('sha256').update(value).digest('hex');
const portable = (value) => value.split(sep).join('/');

/** Take one snapshot. The parser uses the separate files, never the concatenated text. */
export function readSources(config) {
  const root = realpathSync(config.contentRoot);
  const seen = new Set();
  const files = (config.sourcePaths ?? [config.sourcePath]).map((source) => {
    const path = realpathSync(source);
    const rel = relative(root, path);
    if (isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`) || !statSync(path).isFile()) {
      throw new Error(`Source must be a file in the project root: ${source}`);
    }
    if (seen.has(path)) throw new Error(`Duplicate source file: ${rel}`);
    seen.add(path);
    return { file: portable(rel), path, text: readFileSync(path, 'utf8') };
  });
  return { markdown: files.map((entry) => entry.text).join('\n\n'), files };
}

export function transformFiles(markdown, config, sources) {
  const input = sources ?? (Array.isArray(config.source) ? readSources(config) : null);
  if (input) {
    if (input.markdown !== markdown) throw new Error('The Markdown must match the configured sources.');
    return input.files;
  }
  const path = config.sourcePath;
  const file = path && config.contentRoot ? portable(relative(config.contentRoot, path)) : basename(path ?? 'README.md');
  return [{ path, file, text: markdown }];
}

// Resolve each definition before chapters split. Two source files may reuse a label.
function expandReferences(tree) {
  const definitions = new Map();
  visit(tree, 'definition', (node) => {
    if (!definitions.has(node.identifier)) definitions.set(node.identifier, node);
  });
  visit(tree, ['linkReference', 'imageReference'], (node) => {
    const found = definitions.get(node.identifier);
    if (found) {
      node.type = node.type === 'linkReference' ? 'link' : 'image';
      node.url = found.url;
      node.title = found.title;
    }
  });
}

// Only top-level comments delimit web navigation. Never scan the text of code fences.
export function webOnlyNodes(tree, file) {
  const hidden = new Set();
  let open = false;
  for (const node of tree.children) {
    const marker = node.type === 'html' && node.value.match(/^<!--\s*web-only:(start|end)\s*-->\s*$/mu);
    if (open || marker) hidden.add(node);
    if (!marker) continue;
    if (open === (marker[1] === 'start')) throw new Error(`${file}: Invalid web-only region.`);
    open = !open;
  }
  if (open) throw new Error(`${file}: Missing web-only:end.`);
  return hidden;
}

/** Read Markdown links from lists in an explicit README. Never follow a second index. */
export function sourcesFromToc(path, { configRoot, projectRoot } = {}) {
  const index = realpathSync(path);
  const baseDirectory = dirname(index);
  const configDir = realpathSync(configRoot ?? baseDirectory);
  const root = realpathSync(projectRoot ?? configDir);
  const tree = unified().use(remarkParse).use(remarkGfm).parse(readFileSync(index, 'utf8'));
  expandReferences(tree);
  const files = new Set();
  visit(tree, 'list', (list) => {
    visit(list, 'link', (node) => {
      const reference = node.url.split(/[?#]/u, 1)[0];
      if (!/\.(?:md|markdown)$/iu.test(reference) || /^(?:[a-z][a-z+.-]*:|\/\/)/iu.test(reference)) return;
      const label = `${basename(index)}:${node.position.start.line}`;
      const target = resolveContainedSource({ baseDirectory, projectRoot: root, reference, label });
      if (!target.exists || !statSync(target.path).isFile()) throw new Error(`${label}: Missing chapter ${reference}.`);
      if (target.path !== index) files.add(portable(relative(configDir, target.path)));
    });
    return SKIP;
  });
  if (!files.size) throw new Error(`No local Markdown chapter links in ${basename(index)}.`);
  return [...files];
}

export const webParser = unified().use(remarkParse).use(remarkGfm)
  .use(remarkRehype, { allowDangerousHtml: true }).use(rehypeRaw);

export function webHeading(node, slugger) {
  if (!/^h[1-6]$/u.test(node.tagName) || !node.position) return;
  const title = text(node, { includeImageAlt: false }).trim();
  return { title, slug: webSlug(slugger, title), line: node.position.start.line, depth: Number(node.tagName[1]) };
}

// GitHub keeps joiners and enclosed letters that the PDF heading removes.
export function webSlug(slugger, title) {
  const base = title.toLowerCase().replace(/[^\p{L}\p{N}\p{M}\u200c\u200d\u{1f130}-\u{1f189} _-]/gu, '');
  return slugger.nextName(base.replaceAll(' ', '-'));
}

const manualAnchor = /<a\s+(?:name|id)=(["'])([^"'<>]+)\1\s*>\s*<\/a>/giu;

function manualNames(node, source, rawHtml) {
  if (rawHtml === 'deny' || node.type !== 'paragraph' || node.children[0]?.type !== 'html') return;
  const raw = source.text.slice(node.position.start.offset, node.position.end.offset);
  if (!raw.replace(manualAnchor, '').trim()) return Array.from(raw.matchAll(manualAnchor), (match) => match[2]);
}

// Use the full file for GitHub fragments. The PDF omits headings and can use different IDs.
export function webHeadings(tree, source, slugger, rawHtml, hidden) {
  const fragments = new Map();
  visit(webParser.runSync(tree), 'element', (node) => {
    const heading = webHeading(node, slugger);
    if (heading) fragments.set(node.position.start.offset, heading.slug);
  });
  const anchors = new Map();
  const aliases = [];
  visit(tree, (node, _, parent) => {
    if (parent === tree) {
      if (hidden?.has(node)) return SKIP;
      const names = manualNames(node, source, rawHtml);
      if (names) {
        aliases.push(...names);
        return SKIP;
      }
      if (node.type !== 'heading' && node.type !== 'html') aliases.length = 0;
    }
    if (node.type === 'heading') {
      const name = fragments.get(node.position.start.offset);
      anchors.set(node, name === undefined ? [...aliases] : [...aliases, name]);
      aliases.length = 0;
    }
  });
  return anchors;
}

/** Assign file-local GitHub names before the printed book omits its web contents. */
export function indexDocument(tree, source, slugger, rawHtml, hidden) {
  const fileId = digest(source.file).slice(0, 12);
  const anchors = new Map();
  const aliases = [];
  const nodes = [];
  // GitHub allocates names before we remove the headings that appear only online.
  const names = new Map();
  visit(tree, 'heading', (node) => {
    names.set(node, slugger.slug(text(node, { includeHtml: false }).trim()));
  });
  tree.children = tree.children.filter((node) => !hidden.has(node));
  expandReferences(tree);
  for (const node of tree.children) {
    const manual = manualNames(node, source, rawHtml);
    if (manual) {
      aliases.push(...manual);
      continue;
    }
    if (node.type === 'heading') {
      aliases.length = 0;
    } else if (aliases.length && node.type !== 'html') {
      throw new Error(`${source.file}:${node.position.start.line}: Place #${aliases[0]} before a heading.`);
    }
    nodes.push(node);
  }
  if (aliases.length) throw new Error(`${source.file}: No heading after #${aliases[0]}.`);
  const first = nodes.find((n) => n.type !== 'definition' && n.type !== 'html');
  if (first?.type !== 'heading' || first.depth !== 1) {
    throw new Error(`${source.file}: Start each source with a level-one heading.`);
  }
  // Do not append the next file's HTML preamble to the previous chapter.
  tree.children = nodes.slice(nodes.indexOf(first));
  // A heading in a quote or list also has a printed target.
  visit(tree, 'heading', (node) => {
    node.data = { ...node.data, bookSlug: `s-${fileId}-${names.get(node)}` };
    for (const key of source.webHeadings.get(node)) {
      if (anchors.has(key)) throw new Error(`${source.file}:${node.position.start.line}: Duplicate anchor #${key}`);
      anchors.set(key, node.data.bookSlug);
    }
  });
  return { ...source, anchors };
}

/** With no legacy structure, keep all level-one chapters in the author's order. */
export function chapterList(tree, title, titleOf) {
  const part = { number: 1, title, chapters: [] };
  const chapters = part.chapters;
  for (const node of tree.children) {
    if (node.type === 'heading' && node.depth === 1) {
      const number = chapters.length + 1;
      chapters.push({
        number, displayNumber: number, part, title: titleOf(node), nodes: [node],
        isPartStart: number === 1, isIntroduction: false,
      });
    } else if (chapters.length) chapters.at(-1).nodes.push(node);
  }
  return { parts: [part], chapters };
}

/** Rebase document links on their own file, without leaking local paths into the PDF. */
export function resolveBookLink(href, ctx, line) {
  if (!href || /^(?:[a-z][a-z\d+.-]*:|\/\/)/iu.test(href)) return href;
  const location = `${ctx.sourceFile}:${line ?? 1}`;
  const ref = href.split(/[?#]/u, 1)[0];
  const local = !ref;
  const target = local ? { path: ctx.document.path, exists: true } : resolveContainedSource({
    baseDirectory: ctx.sourceDir ?? dirname(ctx.document.path),
    projectRoot: ctx.projectRoot,
    reference: ref,
    label: `${location}: Link path`,
  });
  if (!target.exists) throw new Error(`${location}: Missing local link target ${ref}.`);
  const { path } = target;
  const doc = ctx.documents?.get(path);
  if (!doc) {
    const file = portable(relative(ctx.repositoryRoot ?? realpathSync(ctx.projectRoot), path))
      .split('/').map(encodeURIComponent).join('/');
    const rest = href.slice(ref.length);
    const branch = ctx.releaseVersion ?? ctx.sourceCommit ?? ctx.repository.branch ?? 'main';
    const route = statSync(path).isDirectory() ? 'tree' : 'blob';
    return `${ctx.repository.url}/${route}/${branch}/${file}${rest}`;
  }
  const fragment = href.includes('#') ? decodeURIComponent(href.slice(href.indexOf('#') + 1)) : '';
  const slug = fragment ? doc.anchors.get(fragment) : doc.firstPrinted;
  if (slug && slug === ctx.tocSlug) return '#rp-contents';
  if (!slug || !ctx.printedHeadings.has(slug)) {
    throw new Error(`${location}: No printed target for ${href}`);
  }
  return `#${slug}`;
}

const blocks = new Set(['heading', 'paragraph', 'table', 'tableRow', 'code', 'math', 'image', 'listItem', 'blockquote']);

/** The block ID is for this rendering. The content hash also survives line changes. */
export function markSourceBlocks(root, source, records) {
  const fileId = digest(source.file).slice(0, 12);
  let section;
  visit(root, (node) => {
    if (node.type === 'heading') section = node.data.hProperties.id;
    if (!node.position) return;
    const { start, end } = node.position;
    if (node.type === 'link') {
      node.data ??= {};
      node.data.hProperties = { ...node.data.hProperties, 'data-rp-line': start.line };
    }
    if (!blocks.has(node.type)) return;
    const id = `${fileId}-${start.offset}-${node.type}`;
    const raw = source.text.slice(start.offset, end.offset);
    records.push({
      id, section, file: source.file, line: start.line, endLine: end.line, kind: node.type, sha256: digest(raw),
      ...(node.data?.recording ? { recording: node.data.recording } : {}),
      ...(node.data?.noteLines ? { noteLines: node.data.noteLines } : {}),
      ...(node.type === 'heading' ? { anchors: source.webHeadings.get(node) } : {}),
    });
    node.data ??= {};
    node.data.sourceId = id;
    node.data.hProperties = { ...node.data.hProperties, 'data-rp-block': id };
  });
}
