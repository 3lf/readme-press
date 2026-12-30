import { createHash } from 'node:crypto';
import {
  constants, copyFileSync, createReadStream, lstatSync, mkdirSync, mkdtempSync,
  readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { unzipSync } from 'fflate';
import { PDFDocument } from 'pdf-lib';
import { z } from 'zod';
import { epubIdentifier } from './epub.mjs';
import { runGithub } from './github.mjs';
import { escapeHtmlText } from './html.mjs';
import { resolveManifestPdfPath } from './manifest.mjs';
import { assertContainedOutputSink, resolveContainedSource } from './paths.mjs';
import { normalizeReleaseVersion } from './release.mjs';

const label = z.string().min(1).max(500).regex(/^[^\p{Cc}]+$/u);
const digest = z.string().regex(/^[a-f0-9]{64}$/u);
const count = z.number().int().positive();
const file = { file: label, sha256: digest };
const asset = {
  name: label.optional(),
  aliases: z.array(label).default([]),
  published: z.object({ verified: z.literal(true), url: label, sha256: digest }).strict().optional(),
};
const pdf = z.object({
  ...asset, manifest: label, quality: z.enum(['normal', 'high', 'print']),
  expectedPages: count.optional(), expectedBytes: count.optional(), sha256: digest.optional(),
}).strict();
const epub = z.object({
  ...asset, receipt: label, file: label, sourceSha256: digest.optional(),
}).strict();
const book = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/u),
  title: label, edition: label, sourceSha256: digest.optional(),
  pdfs: z.array(pdf).min(1).max(3),
  epub: z.union([epub, z.array(epub).min(1)]).optional(),
  code: z.array(z.object(file).strict()).default([]),
}).strict();
const settings = z.object({
  repository: z.string().regex(/^https:\/\/github\.com\/[\w-]+\/[\w-][\w.-]*$/u),
  sourceCommit: z.string().regex(/^[a-f0-9]{40}$/u),
  version: label.optional(), preview: z.boolean().default(false),
  books: z.array(book).min(1), github: label.optional(),
  extras: z.array(z.object({ ...asset, ...file, name: label }).strict()).default([]),
}).strict();

const json = (file) => JSON.parse(readFileSync(file, 'utf8'));
const exists = (path) => lstatSync(path, { throwIfNoEntry: false });

function input(root, reference, directory = false) {
  if (typeof reference !== 'string' || /[%:\\\p{Cc}]/u.test(reference)) {
    throw new Error('Use a relative local path for a collection input.');
  }
  const item = resolveContainedSource({ projectRoot: root, baseDirectory: root, reference, label: 'Collection input' });
  if (!item.exists || !(directory ? statSync(item.path).isDirectory() : statSync(item.path).isFile())) {
    throw new Error(`Missing collection input: ${reference}`);
  }
  return item.path;
}

async function checkLinks(root, reference) {
  if (!reference) return null;
  const configFile = input(root, reference);
  const project = z.string().trim().parse(json(configFile).projectRoot ?? '.');
  input(dirname(configFile), project, true);
  const report = await runGithub({ configFile });
  if (!report.ok) {
    const issue = report.diagnostics.find((item) => item.severity === 'error');
    throw new Error(`GitHub check failed in ${issue.file}:${issue.line}. ${issue.message}`);
  }
  return {
    files: report.files.length, links: report.files.reduce((sum, entry) => sum + entry.links, 0),
    warnings: report.diagnostics.length,
  };
}

async function sha256(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

function publicName(names, name, suffix) {
  if (!/^\w[\w.-]{0,179}$/u.test(name) || name.endsWith('.')
      || /^(?:con|prn|aux|nul|com\d|lpt\d)(\.|$)/iu.test(name)
      || (suffix ? extname(name).toLowerCase() !== suffix : /\.(?:pdf|epub)$/iu.test(name))) {
    throw new Error(`Invalid collection filename: ${name}`);
  }
  const key = name.toLowerCase();
  if (names.has(key)) throw new Error(`Duplicate collection filename: ${name}`);
  names.add(key);
  return name;
}

function checkEdition(config, volume, receipt, metadata, repository) {
  if (repository !== config.repository || receipt.releaseVersion !== config.version
      || receipt.sourceCommit !== config.sourceCommit || metadata?.title !== volume.title
      || metadata?.edition !== volume.edition || !digest.safeParse(receipt.sourceSha256).success) {
    throw new Error(`${volume.id} has a different repository, version, source commit, title or edition.`);
  }
}

// Copy first. Check the exact bytes that a reader will receive, including large archives.
async function addFile(ctx, spec, source, expected, fields, suffix) {
  const { dir, names, receipt } = ctx;
  const name = publicName(names, spec.name ?? basename(source), suffix);
  const target = join(dir, name);
  copyFileSync(source, target, constants.COPYFILE_EXCL);
  const bytes = statSync(target).size;
  const hash = await sha256(target);
  if (!bytes || expected.sha256 !== hash || (suffix && expected.bytes !== bytes)) {
    throw new Error(`The size or SHA-256 of ${name} differs from its record.`);
  }
  if (fields.book && receipt.files.some((f) => f.book && f.book !== fields.book && f.sha256 === hash)) {
    throw new Error(`Two volumes use the same file: ${name}`);
  }
  const entry = { name, ...fields, bytes, sha256: hash };
  if (receipt.version && !receipt.preview) {
    entry.versionUrl = `${receipt.repository}/releases/download/${receipt.version}/${name}`;
    entry.latestUrl = `${receipt.repository}/releases/latest/download/${name}`;
  }
  if (spec.published) {
    if (spec.published.url !== entry.versionUrl || spec.published.sha256 !== hash) {
      throw new Error(`The published URL and SHA-256 must match the exact version of ${name}.`);
    }
    entry.confirmed = true;
  }
  receipt.files.push(entry);
  for (const alias of spec.aliases) {
    const copy = publicName(names, alias, suffix);
    copyFileSync(target, join(dir, copy), constants.COPYFILE_EXCL);
    receipt.files.push({ name: copy, ...fields, aliasOf: name, bytes, sha256: hash });
  }
  return target;
}

async function addPdf(ctx, volume, spec) {
  const path = input(ctx.root, spec.manifest);
  const manifest = json(path);
  checkEdition(ctx.receipt, volume, manifest, manifest.metadata, manifest.repository?.url);
  const { quality } = spec;
  const output = manifest.outputs?.[quality];
  if (manifest.engine?.name !== 'readme-press' || output?.quality !== quality
      || !Array.isArray(manifest.chapters) || !manifest.chapters.length) {
    throw new Error(`Expected a README Press manifest for ${volume.id} (${quality}).`);
  }
  const source = resolveManifestPdfPath(dirname(path), output, { quality });
  input(dirname(path), output.pdf);
  const target = await addFile(ctx, spec, source, output, {
    book: volume.id, format: 'pdf', quality, pages: output.pageCount,
  }, '.pdf');
  const doc = await PDFDocument.load(readFileSync(target), { updateMetadata: false });
  const pages = doc.getPageCount();
  if (!pages || pages !== output.pageCount || pages !== manifest.pageCount
      || (spec.expectedPages && spec.expectedPages !== pages)
      || (spec.expectedBytes && spec.expectedBytes !== output.bytes)
      || (spec.sha256 && spec.sha256 !== output.sha256)) {
    throw new Error(`Check the page count, size and digest for ${volume.id} (${quality}).`);
  }
  const title = doc.getTitle();
  if (title && title !== volume.title && !(title.startsWith(volume.title) && title.includes(volume.edition)
      && (!ctx.receipt.version || title.endsWith(ctx.receipt.version)))) {
    throw new Error(`The PDF title does not match ${volume.id}.`);
  }
  return { pages, chapters: manifest.chapters.length, sourceSha256: manifest.sourceSha256 };
}

function checkArchive(path, record, pdfs) {
  const seen = new Set();
  const files = unzipSync(readFileSync(path), {
    filter({ name, originalSize, size }) {
      if (seen.has(name) || name.startsWith('/') || name.includes('\\') || name.split('/').includes('..')) {
        throw new Error('Invalid or duplicate EPUB entry.');
      }
      seen.add(name);
      if (!['mimetype', 'META-INF/container.xml', 'EPUB/book.opf'].includes(name)) return false;
      if (Math.max(originalSize, size) > 4 * 1024 * 1024) throw new Error('EPUB metadata exceeds 4 MiB.');
      return true;
    },
  });
  const read = (key) => Buffer.from(files[key] ?? []).toString('utf8');
  const opf = read('EPUB/book.opf');
  const chapterCount = [...seen].filter((name) => /^EPUB\/chapter-\d+\.xhtml$/u.test(name)).length;
  const reference = opf.match(/<dc:source id="source">urn:sha256:([a-f0-9]{64})<\/dc:source>/u)?.[1];
  if (reference ? !pdfs.some((f) => f.sha256 === reference) || !record.pages : record.pages !== 0) {
    throw new Error('The EPUB page list must refer to a PDF in this volume.');
  }
  if (read('mimetype') !== 'application/epub+zip' || !read('META-INF/container.xml').includes('full-path="EPUB/book.opf"')
      || !opf.includes(`<dc:identifier id="book">urn:sha256:${epubIdentifier(record)}</dc:identifier>`)
      || !opf.includes(`<dc:title>${escapeHtmlText(record.title)}</dc:title>`)
      || !opf.includes(`<dc:relation>${record.repository}</dc:relation>`)
      || chapterCount !== record.chapters || !seen.has('EPUB/nav.xhtml') || !seen.has('EPUB/chapter-1.xhtml')) {
    throw new Error('The EPUB package does not match its receipt.');
  }
}

async function addBook(ctx, volume) {
  const { receipt, root } = ctx;
  const { id, title, edition, pdfs, code } = volume;
  if (receipt.books.some((book) => book.id === id)) throw new Error(`Duplicate volume ID: ${id}`);
  if (new Set(pdfs.map((p) => p.quality)).size !== pdfs.length) throw new Error(`Duplicate PDF quality for ${id}.`);
  for (const entry of code) {
    if (await sha256(input(root, entry.file)) !== entry.sha256) throw new Error(`Code changed for ${id}: ${entry.file}`);
  }
  let reference;
  for (const spec of pdfs) {
    const actual = await addPdf(ctx, volume, spec);
    reference ??= actual;
    if (reference.sourceSha256 !== actual.sourceSha256 || reference.pages !== actual.pages
        || reference.chapters !== actual.chapters || (volume.sourceSha256 && volume.sourceSha256 !== actual.sourceSha256)) {
      throw new Error(`PDF sources, chapters or page counts differ for ${id}.`);
    }
  }
  for (const spec of [volume.epub ?? []].flat()) {
    const record = json(input(root, spec.receipt));
    checkEdition(receipt, volume, record, record, record.repository);
    const source = input(root, spec.file);
    if (record.format !== 'epub' || record.file !== basename(source) || extname(source).toLowerCase() !== '.epub'
        || record.chapters !== reference.chapters || record.sourceSha256 !== (spec.sourceSha256 ?? reference.sourceSha256)) {
      throw new Error(`Check the EPUB receipt, sources and chapters for ${id}.`);
    }
    const target = await addFile(ctx, spec, source, record, { book: id, format: 'epub' }, '.epub');
    checkArchive(target, record, receipt.files.filter((f) => f.format === 'pdf' && f.book === id));
  }
  receipt.books.push({ id, title, edition, pages: reference.pages, codeFiles: code.length });
}

function report(receipt) {
  const intro = receipt.preview ? 'Local preview' : `Local package for ${receipt.version}`;
  const rows = receipt.files.map((f) => {
    const status = f.aliasOf ? `Copy of ${f.aliasOf}` : f.confirmed ? `[Confirmed version](${f.versionUrl})` : 'Local file';
    return `| [${f.name}](./${f.name}) | ${f.book ?? 'Extra'} | ${f.pages ?? ''} | ${f.bytes} | ${status} |`;
  });
  return [
    `# ${intro}`, '', `[Source at ${receipt.sourceCommit.slice(0, 12)}](${receipt.sourceUrl})`, '',
    '| File | Volume | PDF pages | Bytes | Status |', '|---|---|---:|---:|---|', ...rows, '',
    'Use SHA256SUMS.txt to check the files. This command does not publish them.',
    ...(receipt.preview ? [] : [
      'Only the author can confirm a public version URL. The latest URL can point to a different edition.',
    ]), '',
  ].join('\n');
}

function requireNew(path) {
  if (exists(path)) throw new Error('Select a new collection folder.');
}

/** Assemble a local package. Never run the build config or publish a file. */
export async function runCollection({ configFile, out }) {
  if (!configFile || !out || (!isAbsolute(out) && /^[a-z][\w+.-]*:/iu.test(out))) {
    throw new Error('Select a config and a new local folder.');
  }
  const path = realpathSync(configFile);
  const root = dirname(path);
  const config = settings.parse(json(path));
  const version = config.version ? normalizeReleaseVersion(config.version) : null;
  if (!version && !config.preview) throw new Error('Specify a version or set preview to true.');
  const { preview, repository, sourceCommit } = config;
  const target = resolve(out);
  const base = dirname(resolve(configFile));
  const child = relative(base, target);
  if (!isAbsolute(child) && child !== '..' && !child.startsWith('..' + sep)) {
    assertContainedOutputSink(base, target, { label: 'Collection folder' });
  }
  requireNew(target);
  const receipt = {
    version, preview, repository, sourceCommit, sourceUrl: `${repository}/tree/${sourceCommit}`,
    github: await checkLinks(root, config.github), books: [], files: [],
  };
  mkdirSync(dirname(target), { recursive: true });
  const dir = mkdtempSync(join(dirname(target), '.collection-'));
  try {
    const names = new Set(['sha256sums.txt', 'collection.json', 'report.md']);
    const ctx = { root, dir, names, receipt };
    for (const volume of config.books) await addBook(ctx, volume);
    for (const extra of config.extras) {
      await addFile(ctx, extra, input(root, extra.file), extra, { format: 'extra' });
    }
    writeFileSync(join(dir, 'collection.json'), JSON.stringify(receipt, null, 2) + '\n');
    writeFileSync(join(dir, 'REPORT.md'), report(receipt));
    const sums = receipt.files.map((file) => `${file.sha256}  ${file.name}`);
    for (const file of ['collection.json', 'REPORT.md']) sums.push(`${await sha256(join(dir, file))}  ${file}`);
    writeFileSync(join(dir, 'SHA256SUMS.txt'), sums.join('\n') + '\n');
    requireNew(target);
    renameSync(dir, target);
    return receipt;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
