import { isUtf8 } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import sharp from 'sharp';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import { z } from 'zod';
import { escapeHtmlAttribute as attr, escapeHtmlText as text } from './html.mjs';
import { resolveContainedSource } from './paths.mjs';
import { resolveManifestPdfPath } from './manifest.mjs';
import { normalizeReleaseVersion } from './release.mjs';
import { renderShowcase } from './showcase-art.mjs';

const start = '<!-- readme-press:showcase:start -->';
const end = '<!-- readme-press:showcase:end -->';
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const portable = (path) => path.split(sep).join('/');
const label = z.string().trim().min(1).max(180).regex(/^[^\p{Cc}]+$/u);
const settings = z.object({
  readme: label.default('README.md'),
  assets: label.default('images/readme-press'),
  style: z.enum(['minimal', 'editorial', 'series', 'developer', 'academic']).default('series'),
  share: z.boolean().default(false),
  books: z.array(z.object({
    manifest: label,
    read: label,
    code: label.optional(),
    quality: z.enum(['normal', 'print', 'high']).optional(),
    cover: label.optional(),
    title: label.optional(),
    topics: z.array(label).max(3).default([]),
    prerequisite: label.optional(),
    appendixParts: z.array(z.number().int().positive()).default([]),
    release: z.object({
      verified: z.literal(true), url: z.string().url(), sha256: z.string().regex(/^[a-f0-9]{64}$/u),
    }).strict().optional(),
  }).strict()).min(1).max(40),
}).strict();

function input(root, reference, allowDirectory = false) {
  const found = resolveContainedSource({ baseDirectory: root, projectRoot: root, reference, label: 'Showcase input' });
  if (!found.exists || !(statSync(found.path).isFile() || (allowDirectory && statSync(found.path).isDirectory()))) throw new Error(`Missing showcase file: ${reference}`);
  return found.path;
}

function output(root, name) {
  if (!/^[\p{L}\p{N} _./-]+$/u.test(name)) throw new Error(`Invalid showcase output: ${name}`);
  let path = root;
  for (const segment of name.split('/')) {
    if (!segment || segment === '.' || segment === '..' || segment.toLowerCase() === '.git') {
      throw new Error(`Invalid showcase output: ${name}`);
    }
    path = join(path, segment);
    if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error(`A showcase output cannot use a symbolic link: ${name}`);
    }
  }
  return path;
}

function boundaries(source) {
  const nodes = unified().use(remarkParse).parse(source).children;
  const markers = nodes.filter((node) => node.type === 'html' && [start, end].includes(node.value));
  if (markers.length !== 2 || markers[0].value !== start || markers[1].value !== end) {
    throw new Error(`Place one pair of standalone markers in the README: ${start} and ${end}`);
  }
  return [markers[0].position.end.offset, markers[1].position.start.offset];
}

function publishedUrl(receipt, manifest, artifact) {
  if (!receipt) return null;
  const { repository, releaseVersion } = manifest;
  if (!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/u.test(repository?.url)
    || normalizeReleaseVersion(releaseVersion) !== releaseVersion) {
    throw new Error('Use a GitHub release manifest with a version tag.');
  }
  const url = `${repository.url}/releases/download/${releaseVersion}/${encodeURIComponent(basename(artifact.pdf))}`;
  if (receipt.url !== url || receipt.sha256 !== artifact.sha256) {
    throw new Error('The verified release URL and PDF hash must match this edition.');
  }
  return url;
}

async function getCover(file, pdf) {
  const bytes = file ? readFileSync(file) : execFileSync('pdftoppm', [
    '-f', '1', '-l', '1', '-singlefile', '-scale-to', '1024', '-png', pdf,
  ], { maxBuffer: 8 * 1024 * 1024 });
  const pixels = sharp(bytes, { limitInputPixels: 48_000_000 });
  const { format } = await pixels.metadata();
  if (!['png', 'jpeg', 'webp'].includes(format)) throw new Error('Use a PNG, JPEG or WebP book cover.');
  return pixels.rotate().resize({ width: 1024, height: 1024, fit: 'inside', withoutEnlargement: true }).png().toBuffer();
}

function link(readme, file) {
  return relative(dirname(readme), file).split(sep).map(encodeURIComponent).join('/');
}

async function volume(root, readme, config, index) {
  const book = config.books[index];
  const path = input(root, book.manifest);
  const manifest = JSON.parse(readFileSync(path, 'utf8'));
  if (manifest.engine?.name !== 'readme-press' || !Array.isArray(manifest.chapters)) {
    throw new Error(`Expected a README Press manifest: ${book.manifest}`);
  }
  const quality = book.quality ?? manifest.primaryQuality;
  if (!['normal', 'high', 'print'].includes(quality)) throw new Error('Select a valid PDF edition.');
  const artifact = manifest.outputs?.[quality];
  const pdf = resolveManifestPdfPath(dirname(path), artifact, { quality });
  const bytes = readFileSync(pdf);
  if (bytes.length !== artifact.bytes || digest(bytes) !== artifact.sha256
    || (await PDFDocument.load(bytes)).getPageCount() !== artifact.pageCount) {
    throw new Error(`PDF size, hash or page count differs from the manifest: ${book.manifest}`);
  }
  const url = publishedUrl(book.release, manifest, artifact);
  const source = input(root, book.read);
  if (!/\.md$/iu.test(source)) throw new Error('The online target must be a Markdown file.');
  const data = manifest.metadata;
  const fa = /^fa(?:-|$)/iu.test(data.language);
  const digits = (value) => fa ? String(value).replace(/\d/gu, (n) => '۰۱۲۳۴۵۶۷۸۹'[n]) : String(value);
  const heading = book.title ?? [data.titlePrefix, data.title].filter(Boolean).join(' ');
  const ordinal = fa && config.books.length === 2 ? ['اول', 'دوم'][index] : digits(index + 1);
  const volumeLabel = config.books.length > 1 ? `${fa ? 'جلد' : 'Volume'} ${ordinal}` : '';
  for (const part of book.appendixParts) {
    if (!manifest.parts?.some(({ number }) => number === part)) throw new Error(`Unknown appendix part: ${part}`);
  }
  const count = manifest.chapters.filter((c) => !c.isIntroduction && !book.appendixParts.includes(c.partNumber)).length;
  const size = artifact.bytes >= 1e6
    ? `${digits((artifact.bytes / 1e6).toFixed(1))} ${fa ? 'مگابایت' : 'MB'}`
    : `${digits(Math.ceil(artifact.bytes / 1000))} ${fa ? 'کیلوبایت' : 'KB'}`;
  const stats = [
    { id: 'chapter', number: digits(count), label: fa ? 'فصل' : count === 1 ? 'chapter' : 'chapters' },
    { id: 'page', number: digits(artifact.pageCount), label: fa ? 'صفحه' : artifact.pageCount === 1 ? 'page' : 'pages' },
  ];
  if (book.prerequisite) stats.push({ id: 'requirement', label: book.prerequisite });
  return {
    cover: await getCover(book.cover && input(root, book.cover), pdf), style: config.style,
    code: book.code && link(readme, input(root, book.code, true)),
    index, fa, volume: volumeLabel, title: label.parse(heading), author: label.parse(data.author),
    topics: book.topics, stats, url, size, online: link(readme, source),
    read: fa ? 'مطالعهٔ آنلاین' : 'Read online', download: fa ? 'دانلود PDF' : 'Download PDF',
    detail: url ? size : fa ? 'بعد از انتشار' : 'After release',
  };
}

function section(book, images) {
  const title = [book.volume, book.title].filter(Boolean).join(' · ');
  const facts = [...book.topics, ...book.stats.map((s) => [s.number, s.label].filter(Boolean).join(' '))].join(' · ');
  const id = `readme-press-pdf-${book.index + 1}`;
  const status = book.url ? `PDF · ${book.size}` : book.fa ? 'PDF بعد از انتشار' : 'PDF after release';
  const summary = [book.volume || book.title, book.code ? (book.fa ? 'کد' : 'Code') : null, status].filter(Boolean).join(' · ');
  const tile = (name, href, alt) => `<a href="${attr(href)}"><img src="${attr(images[name])}" width="408" align="top" alt="${attr(alt)}"></a>`;
  const pair = (first, second) => first + '<!--\n-->' + second;
  const cover = tile('cover', book.online, title);
  const overview = tile('overview', book.online, `${title} · ${facts}`);
  const read = tile('read', book.online, `${book.read} · ${title}`);
  const download = tile('download', book.url ?? '#' + id, `${book.download} · ${title} · ${book.detail}`);
  const links = [`<a href="${attr(book.online)}">${text(book.read)}</a>`];
  if (book.code) links.push(`<a href="${attr(book.code)}">${book.fa ? 'کد مثال‌ها' : 'Example code'}</a>`);
  if (book.url) links.push(`<a href="${attr(book.url)}">${text(book.download)}</a>`);
  return `<p align="center" dir="ltr">
${pair(cover, overview)}<br>
${pair(read, download)}
</p>

<details dir="${book.fa ? 'rtl' : 'ltr'}">
<summary><a id="${id}"></a>${text(summary)}</summary>
<p>${text(title)} · ${text(facts)}</p>
<p>${links.join(' · ')}</p>
</details>`;
}

/** Read a declarative configuration. Do not change any files without explicit consent. */
export async function runShowcase({ configFile, write = false } = {}) {
  if (!configFile || typeof write !== 'boolean') throw new Error('Use a showcase JSON file and a boolean write option.');
  const path = realpathSync(configFile);
  const root = dirname(path);
  const config = settings.parse(JSON.parse(readFileSync(path, 'utf8')));
  const readme = output(root, config.readme);
  if (!/\.md$/iu.test(readme)) throw new Error('The showcase target must be a Markdown file.');
  const original = readFileSync(readme);
  if (!isUtf8(original)) throw new Error('Save the README as UTF-8 before you run showcase.');
  // Remark excludes the initial byte order mark from its offsets.
  const decoded = original.toString('utf8');
  const mark = decoded.match(/^\uFEFF*/u)[0];
  const source = decoded.slice(mark.length);
  const [left, right] = boundaries(source);
  const manual = source.slice(0, left) + source.slice(right);
  if (/\b(?:id|name)\s*=\s*["']?(?:user-content-)?readme-press-pdf-\d+/iu.test(manual)) {
    throw new Error('A PDF status ID conflicts with the README.');
  }
  const books = [];
  for (const index of config.books.keys()) books.push(await volume(root, readme, config, index));
  const directory = output(root, config.assets);
  await renderShowcase(books, config.share);
  const files = new Map();
  const sections = books.map((book) => {
    const images = {};
    for (const [role, bytes] of Object.entries(book.art)) {
      const name = `book-${book.index + 1}-${role}-${digest(bytes).slice(0, 16)}.${role === 'share' ? 'png' : 'webp'}`;
      const file = output(root, portable(relative(root, join(directory, name))));
      files.set(file, bytes);
      images[role] = link(readme, file);
    }
    return section(book, images);
  });
  const gap = source.includes('\r\n') ? '\r\n' : '\n';
  const markdown = sections.join('\n\n').replaceAll('\n', gap);
  const next = source.slice(0, left) + gap.repeat(2) + markdown + gap.repeat(2) + source.slice(right);
  const missing = [];
  for (const [file, bytes] of files) {
    if (!existsSync(file)) missing.push(file);
    else if (!readFileSync(file).equals(bytes)) throw new Error(`A different file exists at ${file}`);
  }
  const changed = source !== next || missing.length > 0;
  if (write && changed) {
    mkdirSync(directory, { recursive: true });
    for (const file of missing) writeFileSync(file, files.get(file), { flag: 'wx' });
    if (source !== next) {
      const temp = `${readme}.${randomUUID()}.tmp`;
      try {
        writeFileSync(temp, mark + next, { flag: 'wx', mode: statSync(readme).mode });
        if (!readFileSync(readme).equals(original)) throw new Error('The README changed. Run showcase again.');
        renameSync(temp, readme);
      } finally { rmSync(temp, { force: true }); }
    }
  }
  return { markdown, readme, assets: [...files.keys()], changed, written: write && changed };
}
