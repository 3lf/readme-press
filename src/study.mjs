import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { toString as text } from 'mdast-util-to-string';
import { visit } from 'unist-util-visit';
import { z } from 'zod';
import { bookSettings, encode, exerciseId, label, lineOf, readBook } from './book-index.mjs';
import { escapeHtmlText } from './html.mjs';
import { resolveManifestPdfPath } from './manifest.mjs';
import { readMap } from './source-map.mjs';

const settings = z.object({
  ...bookSettings,
  language: z.enum(['en', 'fa']).default('en'),
  harvest: z.boolean().default(false),
  manifest: label.optional(),
  exercises: z.array(z.object({ question: label, answer: label, hint: label.optional() }).strict()).default([]),
  terms: z.array(z.object({
    term: label, aliases: z.array(label).default([]), definition: label.optional(),
    explanation: label, example: label,
  }).strict()).default([]),
}).strict();

const digest = (raw) => createHash('sha256').update(raw).digest('hex');
const address = (file, id) => file.split('/').map(encode).join('/') + '#' + encode(id);
const escape = (s) => escapeHtmlText(s).replace(/[\\|`*_~[\]]/gu, '\\$&');

// A stale map can put a correct link next to an incorrect page number.
function pages(book) {
  if (!book.config.manifest) return () => ({});
  const path = book.input(book.config.manifest);
  const dir = dirname(path);
  const manifest = JSON.parse(readFileSync(path, 'utf8'));
  if (manifest.sourceSha256 !== digest(book.files.map((item) => item.original).join('\n\n'))) {
    throw new Error('Study files do not match the build. Check file order and rebuild.');
  }
  const output = manifest.outputs[manifest.primaryQuality];
  const map = readMap(dir, output);
  if (digest(readFileSync(resolveManifestPdfPath(dir, output))) !== map.pdfSha256) {
    throw new Error('The PDF does not match the study map.');
  }
  const index = new Map();
  for (const block of map.blocks) {
    if (block.kind !== 'heading') continue;
    const page = block.boxes
      ? block.boxes.find((box) => box.width > 0 && box.height > 0)?.page
      : block.pages[0];
    if (page) index.set(block.file + ':' + block.line, page);
  }
  return (file, line) => {
    const page = index.get(file + ':' + line);
    return page ? { page, printed: map.pageLabels?.[page - 1] ?? undefined } : {};
  };
}

// A standalone alias can introduce a heading. Stop at the next peer or parent.
function section(doc, anchor) {
  const next = doc.headings.find((h) => h.line > anchor.line);
  const adjacent = !anchor.depth && next && doc.lines.slice(anchor.endLine, next.line - 1).every((line) =>
    !line.trim() || /^\s*<a\s+(?:id|name)=["'][^"']+["']><\/a>\s*$/iu.test(line));
  const heading = anchor.depth ? anchor : adjacent ? next : undefined;
  const end = heading
    ? doc.headings.find((item) => item.line > heading.line && item.depth <= heading.depth)
    : [...doc.anchors.values()].find((item) => item.line > anchor.line);
  return { line: heading?.line ?? anchor.line, end: end?.line ?? Infinity };
}

function discover(doc) {
  const exercises = [], terms = [];
  for (const [name, anchor] of doc.anchors) {
    const exercise = exerciseId(name);
    if (exercise?.part !== 'try' || !(anchor.depth || anchor.standalone)) continue;
    const { prefix } = exercise;
    const hint = doc.anchors.has(prefix + '-hint') ? address(doc.file, prefix + '-hint') : undefined;
    exercises.push({
      question: address(doc.file, name), answer: address(doc.file, prefix + '-answer'), hint,
      origin: { doc, line: anchor.line },
    });
  }
  visit(doc.tree, 'tableRow', (row) => {
    const [head, body] = row.children;
    if (!head || !body) return;
    const fields = {};
    visit(body, 'link', (link) => {
      const name = text(link).trim().toLowerCase();
      if (['توضیح', 'explanation'].includes(name)) fields.explanation = link.url;
      if (['مثال', 'example'].includes(name)) fields.example = link.url;
    });
    if (!fields.explanation && !fields.example) return;
    const [term, ...aliases] = head.children.map((item) => text(item)).join('')
      .split(/<br\s*\/?\s*>/iu).map((s) => s.trim()).filter(Boolean);
    const definition = body.children.slice(0, body.children.findIndex((item) => item.type === 'link'))
      .map((item) => text(item, { includeHtml: false })).join('').trim();
    terms.push({ term, aliases, definition, ...fields, origin: { doc, line: lineOf(row) } });
  });
  return { exercises, terms };
}

function table(language, terms, exercises) {
  const fa = language === 'fa';
  const words = fa ? ['اصطلاح', 'توضیح', 'مثال', 'تمرین', 'راهنما', 'جواب'] :
    ['Term', 'Explanation', 'Example', 'Exercise', 'Hint', 'Answer'];
  const link = (entry, title) => {
    if (!entry) return '';
    const number = entry.printed ?? (entry.page ? 'PDF ' + entry.page : '');
    return `[${title}${number ? ' (' + escape(String(number)) + ')' : ''}](${entry.href})`;
  };
  const rows = [];
  if (terms.length) {
    rows.push(`| ${words[0]} | ${words[1]} | ${words[2]} |`, '|---|---|---|');
    for (const row of terms) {
      const name = [row.term, ...row.aliases].map(escape).join('<br>');
      const meaning = row.definition ? escape(row.definition) + '<br>' : '';
      rows.push(`| ${name} | ${meaning}${link(row.explanation, words[1])} | ${link(row.example, words[2])} |`);
    }
  }
  if (exercises.length) {
    if (rows.length) rows.push('');
    rows.push('| ' + words.slice(3).join(' | ') + ' |', '|---|---|---|');
    for (const [i, row] of exercises.entries()) {
      const title = words[3] + ' ' + (i + 1).toLocaleString(language, { useGrouping: false });
      rows.push(`| ${link(row.question, title)} | ${link(row.hint, words[4])} | ${link(row.answer, words[5])} |`);
    }
  }
  return rows.join('\n') + '\n';
}

/** Validate the author's relationships and return a portable Markdown index. */
export async function runStudy({ configFile }) {
  const book = readBook(configFile, settings);
  const { config, diagnostics, report } = book;
  const locate = pages(book);
  const files = new Set(book.files);
  const exercises = [], terms = [];
  const found = config.harvest ? book.files.map(discover) : [];
  const origin = { file: 'study config' };
  const resolve = (href, from) => {
    const target = book.target(from, href);
    if (!target?.anchor || !files.has(target.doc)) throw new Error(`Expected a section in a listed file: ${href}`);
    const { line } = section(target.doc, target.anchor);
    return { href: address(target.file, target.fragment), file: target.file, line, ...locate(target.file, line) };
  };
  const check = (start, expected, code) => {
    const { doc, anchor } = book.target(null, start.href);
    const range = section(doc, anchor);
    const linked = doc.links.some((link) => {
      if (link.line < anchor.line || link.line >= range.end) return false;
      try {
        const target = resolve(link.href, doc);
        return target.file === expected.file && target.line === expected.line;
      } catch { return false; } // The GitHub report identifies unrelated broken links.
    });
    if (!linked) report(code, doc, start.line, `Add a link from ${start.href} to ${expected.href}.`);
  };
  const seen = new Set();
  for (const entry of [...config.exercises, ...found.flatMap((doc) => doc.exercises)]) {
    try {
      const question = resolve(entry.question), answer = resolve(entry.answer);
      const hint = entry.hint ? resolve(entry.hint) : undefined;
      const keys = [question, answer, hint].filter(Boolean).map((item) => item.file + ':' + item.line);
      if (new Set(keys).size !== keys.length || keys.some((key) => seen.has(key))) {
        throw new Error(`Each exercise needs distinct question, hint and answer sections: ${question.href}`);
      }
      for (const key of keys) seen.add(key);
      check(question, answer, 'ANSWER');
      check(answer, question, 'RETURN');
      if (hint) check(question, hint, 'HINT');
      exercises.push({ question, answer, hint });
    } catch (error) { report('EXERCISE', entry.origin?.doc ?? origin, entry.origin?.line ?? 1, error.message); }
  }
  for (const entry of [...config.terms, ...found.flatMap((doc) => doc.terms)]) {
    try {
      const { term, aliases, definition, origin: location } = entry;
      if (!term || !entry.explanation || !entry.example) throw new Error('A term needs a name, an explanation and an example.');
      const explanation = resolve(entry.explanation, location?.doc);
      const example = resolve(entry.example, location?.doc);
      terms.push({ term, aliases, definition, explanation, example });
    } catch (error) { report('TERM', entry.origin?.doc ?? origin, entry.origin?.line ?? 1, error.message); }
  }
  if (!diagnostics.length && !terms.length && !exercises.length) {
    report('EMPTY', origin, 1, 'Declare exercise pairs or terms, or enable harvest for existing Markdown links.');
  }
  const ok = !diagnostics.some((entry) => entry.severity === 'error');
  return { ok, diagnostics, exercises, terms, markdown: ok ? table(config.language, terms, exercises) : '' };
}
