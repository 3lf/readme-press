import { isUtf8 } from 'node:buffer';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { toString as text } from 'mdast-util-to-string';
import rehypeRaw from 'rehype-raw';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import remarkRehype from 'remark-rehype';
import { unified } from 'unified';
import { visit } from 'unist-util-visit';
import { z } from 'zod';
import { resolveContainedSource } from './paths.mjs';
import { GithubSlugger } from './transform.mjs';

export const label = z.string().trim().min(1).regex(/^[^\p{Cc}]+$/u);
export const bookSettings = {
  projectRoot: label.default('.'),
  files: z.array(label).min(1).default(['README.md']),
};

const parser = unified().use(remarkParse).use(remarkGfm)
  .use(remarkRehype, { allowDangerousHtml: true }).use(rehypeRaw);

export const portable = (value) => value.split(sep).join('/');
export const encode = (s) => encodeURIComponent(s).replaceAll('(', '%28').replaceAll(')', '%29');
export const lineOf = (node) => node.position?.start.line ?? 1;

// GitHub keeps joiners and enclosed letters that the PDF heading removes.
export function webSlug(slugger, title) {
  const base = title.toLowerCase().replace(/[^\p{L}\p{N}\p{M}\u200c\u200d\u{1f130}-\u{1f189} _-]/gu, '');
  return slugger.nextName(base.replaceAll(' ', '-'));
}

export function readBook(configFile, schema, edits = new Map()) {
  const file = realpathSync(configFile);
  const config = schema.parse(JSON.parse(readFileSync(file, 'utf8')));
  const root = realpathSync(resolve(dirname(file), config.projectRoot));
  const documents = new Map();
  const diagnostics = [];
  const report = (code, doc, line, message, severity = 'error') => {
    diagnostics.push({ severity, code, file: doc.file, line, message });
  };

  function input(reference) {
    const result = resolveContainedSource({ projectRoot: root, baseDirectory: root, reference });
    if (!result.exists || !statSync(result.path).isFile()) throw new Error(`Missing file: ${reference}`);
    return result.path;
  }

  // Index local targets on demand. Only the explicit files take part in the report.
  function document(path) {
    if (documents.has(path)) return documents.get(path);
    const file = portable(relative(root, path));
    if (!/\.(?:md|markdown)$/iu.test(file)) throw new Error(`Expected Markdown: ${file}`);
    const buffer = edits.has(path) ? Buffer.from(edits.get(path)) : readFileSync(path);
    if (!isUtf8(buffer)) throw new Error(`Save ${file} as UTF-8.`);
    const raw = buffer.toString('utf8');
    const lines = raw.split(/\r\n?|\n/u);
    const tree = parser.parse(raw);
    const html = parser.runSync(tree);
    const anchors = new Map();
    const links = [], images = [], headings = [], duplicates = [];
    const slugger = new GithubSlugger();

    // Keep web-only text and custom HTML anchors. Code samples stay text nodes.
    visit(html, 'element', (node, _, parent) => {
      const { tagName: tag, properties: props } = node;
      const line = lineOf(node);
      const id = props.id ?? (tag === 'a' ? props.name : null);
      const register = (name, entry) => {
        if (!name) return;
        if (anchors.has(name)) duplicates.push({ name, line });
        else anchors.set(name, entry);
      };
      if (/^h[1-6]$/u.test(tag) && node.position) {
        const title = text(node, { includeImageAlt: false }).trim();
        const heading = { title, slug: webSlug(slugger, title), line, depth: Number(tag[1]) };
        headings.push(heading);
        register(heading.slug, heading);
        if (id && id !== heading.slug) register(id, heading);
      } else if (id) {
        register(id, { line, endLine: node.position?.end.line ?? line, standalone: node.position?.start.column === 1 });
      }
      if (tag === 'a' && props.href != null && node.position) {
        const hasText = Boolean(text(node, { includeImageAlt: false }).trim());
        let imageOnly = false;
        if (!hasText) visit(node, 'element', (child) => { if (child.tagName === 'img') imageOnly = true; });
        links.push({ href: props.href, line, hasText, imageOnly, position: node.position });
      }
      if (tag === 'img' && node.position) {
        images.push({ href: props.src, line, alt: props.alt, width: props.width, picture: parent.tagName === 'picture' });
      }
      if (['source', 'img'].includes(tag) && props.srcSet) {
        for (const candidate of props.srcSet.split(',')) {
          const href = candidate.trim().split(/\s+/u)[0];
          if (href) images.push({ href, line, variant: true });
        }
      }
    });
    const doc = { file, path, raw, lines, bytes: buffer.length, tree, html, headings, links, images, anchors, duplicates };
    documents.set(path, doc);
    return doc;
  }

  const files = config.files.map((path) => document(input(path)));
  for (const path of edits.keys()) if (!documents.has(path)) files.push(document(path));
  if (new Set(files).size !== files.length) throw new Error('List each source file only once.');
  for (const doc of files) {
    for (const { name, line } of doc.duplicates) report('DUPLICATE_ANCHOR', doc, line, `Duplicate anchor #${name}.`);
  }

  function target(from, href) {
    if (!href || !href.trim()) throw new Error('Empty link target.');
    if (/^(?:https?:|mailto:|tel:|\/\/)/iu.test(href)) return null;
    if (/^[a-z][a-z\d+.-]*:/iu.test(href)) throw new Error(`Unsupported link protocol in ${href}.`);
    const [pathPart] = href.split(/[?#]/u);
    const hashIndex = href.indexOf('#');
    const fragment = hashIndex < 0 ? '' : decodeURIComponent(href.slice(hashIndex + 1));
    const baseDirectory = from && !pathPart.startsWith('/') ? dirname(from.path) : root;
    const ref = pathPart.startsWith('/') ? pathPart.slice(1) || '.' : pathPart;
    const entry = ref
      ? resolveContainedSource({ baseDirectory, projectRoot: root, reference: ref, label: 'Link' })
      : { exists: true, path: from?.path ?? root };
    if (!entry.exists && !edits.has(entry.path)) throw new Error(`Missing target ${href}.`);
    let path = entry.path;
    const directory = !edits.has(path) && statSync(path).isDirectory();
    if (directory && fragment) {
      const readme = resolveContainedSource({ baseDirectory: path, projectRoot: root, reference: 'README.md' });
      if (readme.exists) path = readme.path;
    }
    let anchor, doc;
    if (fragment && /\.(?:md|markdown)$/iu.test(path)) {
      doc = document(path);
      anchor = doc.anchors.get(fragment);
      if (!anchor) throw new Error(`Missing anchor in ${href}.`);
    }
    return { path, file: portable(relative(root, path)), directory, fragment, anchor, doc };
  }

  return { config, root, files, input, target, report, diagnostics };
}
