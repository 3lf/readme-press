import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import { visit } from 'unist-util-visit';
import { ReadmePressError } from './errors.mjs';
import { escapeHtmlAttribute, escapeHtmlText } from './html.mjs';
import { addNotes, loadRecordings, verifyOutput } from './recordings.mjs';
import { resolveContainedSource } from './paths.mjs';

const MARKER = /^<!--\s*src:\s*([^#\s]+)(?:#([\w.-]+))?(?:\s+(exact|excerpt|educational))?\s*-->$/u;
const REGION = /^\s*(?:#|\/\/|<!--)\s*(region|endregion)(?:\s+([\w.-]+))?\s*(?:-->)?\s*$/u;
const REVISION = /^(?:[a-f\d]{40}|v?\d+\.\d+\.\d+(?:-[\w.-]+)?)$/iu;

function regionLines(source, name) {
  const lines = source.replace(/\r\n?/gu, '\n').split('\n');
  const selected = [];
  const stack = [];
  let found = false;
  for (const [index, text] of lines.entries()) {
    const match = name && text.match(REGION);
    if (match) {
      if (match[1] === 'region') {
        if (match[2] === name) {
          if (found) throw new Error(`Duplicate region "${name}".`);
          found = true;
        }
        stack.push(match[2]);
      } else {
        if (!stack.length || (match[2] && match[2] !== stack.at(-1))) {
          throw new Error(`Unexpected end of a region at line ${index + 1}.`);
        }
        stack.pop();
      }
    } else if (!name || stack.includes(name)) selected.push({ text, line: index + 1 });
  }
  if (stack.length) throw new Error('Missing end of a region.');
  if (name && !found) throw new Error(`Missing region "${name}".`);
  while (selected.length && !selected.at(-1).text.trim()) selected.pop();
  const start = selected.findIndex((item) => item.text.trim());
  if (start === -1) throw new Error('The source has no code.');
  const body = selected.slice(start);
  // The Markdown example can omit the indentation of its enclosing block.
  let indent = body[0].text.match(/^[ \t]*/u)[0];
  for (const item of body) {
    if (!item.text.trim()) continue;
    while (indent && !item.text.startsWith(indent)) indent = indent.slice(0, -1);
  }
  return {
    text: body.map((item) => item.text.slice(indent.length)).join('\n'),
    start: body[0].line, end: body.at(-1).line,
  };
}

function matchesExcerpt(source, example) {
  const chunks = example.split(/^[ \t]*\.\.\.[ \t]*$/gmu).map((part) => part.replace(/^\n|\n$/gu, '')).filter(Boolean);
  const haystack = `\n${source}\n`;
  let offset = 0;
  for (const chunk of chunks) {
    const start = haystack.indexOf(`\n${chunk}\n`, offset);
    if (start < 0) return false;
    offset = start + chunk.length + 1;
  }
  return chunks.length > 0;
}

function exampleFolder(config) {
  const projectRoot = realpathSync(config.contentRoot ?? config.projectRoot ?? config.configRoot);
  const baseDirectory = resolve(config.configRoot ?? projectRoot, config.examples.root);
  return resolveContainedSource({ projectRoot, baseDirectory, reference: '.', label: 'Example folder' }).path;
}

function sourceCaption(marker, node, config, ctx, line) {
  const match = marker.match(MARKER);
  if (!match) throw new Error('Use <!-- src: file#region exact|excerpt|educational --> before a code block.');
  if (node?.type !== 'code' || ['math', 'mermaid'].includes(node.lang)) {
    throw new Error('The source marker needs a code block.');
  }
  const [, reference, name, mode = 'exact'] = match;
  const ref = config.examples.ref ?? ctx.sourceCommit;
  if (!REVISION.test(ref)) throw new Error('Use a full commit ID or a version tag for examples.ref.');
  const projectRoot = realpathSync(config.contentRoot ?? config.projectRoot ?? config.configRoot);
  const directory = exampleFolder(config);
  const { path, exists } = resolveContainedSource({
    projectRoot: directory, baseDirectory: directory, reference, label: 'Example file',
  });
  if (!exists || !statSync(path).isFile()) throw new Error(`Missing example file "${reference}".`);
  const bytes = readFileSync(path);
  ctx.exampleReads?.push({ path, sha256: createHash('sha256').update(bytes).digest('hex') });
  const region = regionLines(bytes.toString('utf8'), name);
  const example = node.value.replace(/\r\n?/gu, '\n');
  if (mode === 'exact' && region.text !== regionLines(example).text) throw new Error('The example differs from the source.');
  if (mode === 'excerpt' && !matchesExcerpt(region.text, example)) {
    throw new Error('The excerpt must match the source in order. Use ... on a separate line for a gap.');
  }
  const url = new URL(config.repository.url);
  if (!['https:', 'http:'].includes(url.protocol) || url.search || url.hash || url.username || url.password) {
    throw new Error('Use the HTTP or HTTPS repository URL without credentials, query or fragment.');
  }
  const file = relative(config.repositoryRoot ?? projectRoot, path).split(sep).map(encodeURIComponent).join('/');
  const href = `${url.href.replace(/\/$/u, '')}/blob/${ref}/${file}#L${region.start}-L${region.end}`;
  const labels = config.metadata?.language?.startsWith('fa')
    ? { excerpt: 'گزیده', educational: 'مثال آموزشی' }
    : { excerpt: 'Excerpt', educational: 'Teaching example' };
  const label = mode === 'exact' ? '' : ` <bdi>${labels[mode]}</bdi>`;
  // The name of a region has no meaning for the reader of an EPUB.
  const title = escapeHtmlText(reference + (name && !ctx.epub ? `#${name}` : ''));
  addNotes(reference + (name ? `#${name}` : ''), node, region.text, config, ctx);
  ctx.snippetFiles.add(path);
  return `<div class="rp-example" dir="ltr"><a data-rp-line="${line}" href="${escapeHtmlAttribute(href)}">${title}</a>${label}</div>`;
}

// Consume only the opt-in marker. Other HTML still goes through the usual policy.
export function bindSnippets(tree, config, ctx) {
  ctx.snippetFiles ??= new Set();
  if (config.examples.recordings && !ctx.recordings) {
    try {
      ctx.recordings = loadRecordings(config.examples, exampleFolder(config));
    } catch (cause) {
      throw new ReadmePressError(cause.message, { code: 'ERR_RECORDING', cause });
    }
  }
  visit(tree, 'html', (marker, index, parent) => {
    const text = marker.value.trim();
    const output = ctx.recordings && /^<!--\s*out:/u.test(text);
    if (!output && !/^<!--\s*src:/u.test(text)) return;
    const node = parent.children[index + 1];
    try {
      if (output) verifyOutput(text, node, ctx);
      else {
        const snippet = sourceCaption(text, node, config, ctx, marker.position.start.line);
        node.data = { ...node.data, snippet };
      }
    } catch (cause) {
      if (cause instanceof ReadmePressError) throw cause;
      const file = ctx.sourceFile ?? 'README.md', line = marker.position.start.line;
      throw new ReadmePressError(`${file}:${line}: ${text} ${cause.message}`, {
        code: output ? 'ERR_RECORDING' : 'ERR_EXAMPLE', details: { file, line }, cause,
      });
    }
    parent.children.splice(index, 1);
    return index;
  });
}
