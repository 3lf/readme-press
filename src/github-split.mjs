import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { escapeHtmlAttribute } from './html.mjs';
import { encode, readBook } from './book-index.mjs';

// Edit only the destination of the parsed anchor. Reject ambiguous source spans.
function change(doc, link, destination) {
  const { start, end } = link.position;
  const raw = doc.raw.slice(start.offset, end.offset);
  if (/^<a\s/iu.test(raw)) {
    const match = raw.match(/^<a(?:[^>"']|"[^"]*"|'[^']*')*?\shref\s*=\s*(["'])(.*?)\1/iu);
    if (match) {
      const from = start.offset + match[0].length - match[2].length - 1;
      return { from, to: from + match[2].length, value: escapeHtmlAttribute(destination) };
    }
  } else {
    // A reference definition can be shared. Do not turn it into an inline link.
    const match = raw.match(/\]\(\s*(?:<([^<>]*)>|([^()\s<>]+))(?:\s+(?:"[^"]*"|'[^']*'|\([^()]*\)))?\s*\)$/u);
    if (match) {
      const from = start.offset + match.index + match[0].match(/^\]\(\s*<?/u)[0].length;
      return { from, to: from + (match[1] ?? match[2]).length, value: destination };
    }
  }
  throw new Error(`${doc.file}:${link.line}: Cannot safely edit this link. Use an inline link or a quoted HTML href.`);
}

function replaceRange(doc, from, to, edits) {
  let result = from === 0 && doc.original !== doc.raw ? '\uFEFF' : '', cursor = from;
  for (const edit of edits.filter((e) => e.from >= from && e.from < to).sort((a, b) => a.from - b.from)) {
    if (edit.from < cursor || edit.to > to) throw new Error(`${doc.file}: Overlapping link edits.`);
    result += doc.raw.slice(cursor, edit.from) + edit.value;
    cursor = edit.to;
  }
  return result + doc.raw.slice(cursor, to);
}

function parts(doc, plan, edits) {
  const lineEnd = doc.raw.includes('\r\n') ? '\r\n' : '\n';
  const cut = doc.raw.split(lineEnd).slice(0, plan.line - 1).join(lineEnd).length + lineEnd.length;
  if (Buffer.byteLength(doc.raw.slice(cut)) !== plan.remainingBytes) {
    throw new Error('A split needs consistent line breaks and a heading at the start of a line.');
  }
  const before = replaceRange(doc, 0, cut, edits);
  const after = replaceRange(doc, cut, doc.raw.length, edits);
  const outer = before.match(/^\s*(<div dir="(rtl|ltr)">)/iu);
  const open = outer ? [outer[1], ''] : [];
  const close = outer ? ['', '</div>'] : [];
  const fa = outer?.[2] === 'rtl' && /[پچژگ]/u.test(doc.raw);
  const forward = fa ? 'ادامهٔ مطلب' : 'Continue';
  const back = fa ? 'بخش قبلی' : 'Previous';
  const next = encode(basename(plan.next));
  const previous = encode(basename(plan.file));
  // External bookmarks still land on an authored link. GitHub cannot redirect fragments.
  const bookmarks = plan.redirects.map(({ from, to }) =>
    `<a id="${escapeHtmlAttribute(from)}"></a><a href="${next}#${encode(to)}">${forward} · ${escapeHtmlAttribute(from)}</a><br>`);
  const index = bookmarks.length ? ['<details>', `<summary>${fa ? 'نشانی‌های قبلی' : 'Old bookmarks'}</summary>`, ...bookmarks, '</details>'] : [];
  const navigation = (link, extra = []) => ['<!-- web-only:start -->', '', link, '', ...extra, '', '<!-- web-only:end -->'];
  return [
    [before, ...navigation(`[${forward}](${next})`, index), ...close, ''].join(lineEnd),
    [...open, ...navigation(`[${back}](${previous})`), '', after].join(lineEnd),
  ];
}

/** Stage an overlay only after the proposed files pass a second link and size check. */
export function stageSplit({ configFile, schema, book, plan, replacements, out, limitFor }) {
  const edits = new Map();
  for (const { from: doc, link, to } of replacements) {
    if (!edits.has(doc)) edits.set(doc, []);
    edits.get(doc).push(change(doc, link, to));
  }
  const overlay = new Map();
  for (const doc of book.files) {
    const changes = edits.get(doc) ?? [];
    if (doc.file === plan.file) {
      const [first, second] = parts(doc, plan, changes);
      overlay.set(doc.path, first);
      overlay.set(join(book.root, plan.next), second);
    } else if (changes.length) overlay.set(doc.path, replaceRange(doc, 0, doc.raw.length, changes));
  }
  const staged = readBook(configFile, schema, overlay);
  if (staged.root !== book.root || staged.diagnostics.length) throw new Error('The split would produce ambiguous anchors.');
  const files = [];
  for (const doc of staged.files) {
    if (overlay.has(doc.path)) {
      const limit = limitFor(doc.file);
      if (limit && doc.bytes > limit) throw new Error(`${doc.file}: ${doc.bytes} bytes exceed the limit after the split.`);
      files.push({ file: doc.file, bytes: doc.bytes });
    }
    for (const link of [...doc.links, ...doc.images]) staged.target(doc, link.href);
  }
  if (book.files.some((doc) => readFileSync(doc.path, 'utf8') !== doc.original)) throw new Error('A source changed during the split.');
  if (files.some(({ file }) => file.toLowerCase().split('/').includes('.git'))) throw new Error('Do not stage a .git directory.');
  const directory = resolve(out);
  mkdirSync(directory);
  try {
    for (const { file } of files) {
      const path = join(directory, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, overlay.get(join(book.root, file)), { flag: 'wx' });
    }
    writeFileSync(join(directory, 'split.json'), JSON.stringify({ ...plan, files }, null, 2) + '\n', { flag: 'wx' });
  } catch (error) {
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
  return { directory, files };
}
