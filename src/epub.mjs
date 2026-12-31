import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { linkSync, lstatSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { zipSync } from 'fflate';
import { loadConfig } from './config.mjs';
import { assertNoDiagnosticErrors, normalizeDiagnostics } from './diagnostics.mjs';
import { hash, prepareAssets } from './epub-assets.mjs';
import { contentFiles, document } from './epub-content.mjs';
import { stylesheet } from './epub-style.mjs';
import { escapeHtmlAttribute as attr, escapeHtmlText as text } from './html.mjs';
import { resolveManifestPdfPath } from './manifest.mjs';
import { resolveMermaidCli } from './preflight.mjs';
import { normalizeReleaseVersion } from './release.mjs';
import { readMap } from './source-map.mjs';
import { readSources } from './sources.mjs';
import { transformReadme } from './transform.mjs';

const container = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<rootfiles><rootfile full-path="EPUB/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`;

function checkout(config) {
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA;
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: config.contentRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch { return null; }
}

function readEdition(path, quality, edition, blocks) {
  if (!path) return null;
  const manifest = JSON.parse(readFileSync(path, 'utf8'));
  const selected = quality ?? manifest.primaryQuality;
  if (!['normal', 'high', 'print'].includes(selected)) throw new Error('Invalid EPUB reference quality.');
  const output = manifest.outputs?.[selected];
  const map = readMap(dirname(path), output);
  if (![0, 1].includes(map.coverPages)) {
    throw new Error('Rebuild the PDF and source map to record the cover count.');
  }
  const pdf = resolveManifestPdfPath(dirname(path), output, { quality: selected });
  if (hash(readFileSync(pdf)) !== map.pdfSha256) throw new Error('The reference PDF changed after the build.');
  if (manifest.sourceSha256 !== edition.sourceSha256 || manifest.repository?.url !== edition.repository ||
      manifest.metadata?.edition !== edition.edition || manifest.metadata?.title !== edition.title ||
      (manifest.sourceCommit ?? null) !== edition.sourceCommit || map.sourceCommit !== edition.sourceCommit ||
      (manifest.releaseVersion ?? null) !== edition.releaseVersion || map.releaseVersion !== edition.releaseVersion ||
      map.blocks.length !== blocks.length || blocks.some((b, i) =>
        b.id !== map.blocks[i].id || b.sha256 !== map.blocks[i].sha256 || b.section !== map.blocks[i].section)) {
    throw new Error('The PDF source, edition or revision does not match the EPUB.');
  }
  return map;
}

// A continuation of a paragraph or a table is not a confirmed page break.
// Keep the printed page labels, even if the first PDF page is a cover.
function pageStarts(map, warnings) {
  const starts = new Map();
  if (!map) return starts;
  const first = new Map();
  for (const block of map.blocks) {
    const visible = block.boxes.filter((box) => box.width > 0 && box.height > 0);
    const start = visible.reduce((page, box) => Math.min(page, box.page), Infinity);
    for (const box of visible) {
      if (!first.has(box.page) || box.y < first.get(box.page).y) first.set(box.page, { block, y: box.y, start });
    }
  }
  for (const [page, { block, start }] of [...first].sort(([a], [b]) => a - b)) {
    if (start !== page || !['heading', 'paragraph', 'code', 'blockquote', 'listItem'].includes(block.kind)) {
      warnings.push(`Skipped ambiguous PDF page ${page}.`);
      continue;
    }
    const label = map.pageLabels?.[page - 1] ?? String(page - map.coverPages);
    starts.set(block.id, { id: `page-${page}`, label, page });
  }
  return starts;
}

function packageDocument({ config, files, modified, identifier, edition, reference, visual }) {
  const { metadata: m } = config;
  const items = [], spine = [];
  for (const [href, { type, properties }] of files) {
    const id = `item-${items.length + 1}`;
    items.push(`<item id="${id}" href="${href}" media-type="${type}"${properties ? ` properties="${properties}"` : ''}/>`);
    if (type === 'application/xhtml+xml') spine.push(`<itemref idref="${id}"${href === 'fonts.xhtml' ? ' linear="no"' : ''}/>`);
  }
  const summary = /^fa\b/iu.test(m.language)
    ? 'اندازهٔ متن قابل تغییره. از فهرست می‌تونی مستقیم به هر فصل بری.'
    : 'You can change the text size and navigate to chapters from the contents.';
  const source = reference
    ? `<dc:source id="source">urn:sha256:${reference.pdfSha256}</dc:source><meta refines="#source" property="source-of">pagination</meta>`
    : '';
  return `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book" xml:lang="${attr(m.language)}" dir="${m.direction}">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="book">urn:sha256:${identifier}</dc:identifier>
<dc:title>${text(m.title)}</dc:title><dc:creator>${text(m.author)}</dc:creator>
<dc:language>${text(m.language)}</dc:language><dc:description>${text(m.subject || m.title)}</dc:description>
${m.license ? `<dc:rights>${text(m.license)}</dc:rights>` : ''}
<dc:relation>${text(edition.repository)}</dc:relation>
<meta property="schema:accessMode">textual</meta>
${visual ? '<meta property="schema:accessMode">visual</meta>' : ''}
<meta property="schema:accessModeSufficient">${visual ? 'textual,visual' : 'textual'}</meta>
<meta property="schema:accessibilityHazard">unknown</meta>
<meta property="schema:accessibilityFeature">tableOfContents</meta>
<meta property="schema:accessibilityFeature">displayTransformability</meta>
<meta property="schema:accessibilitySummary">${summary}</meta>
<meta property="dcterms:modified">${modified}</meta>${source}
</metadata><manifest>${items.join('')}</manifest>
<spine page-progression-direction="${m.direction}">${spine.join('')}</spine></package>`;
}

function encodeXml(value) {
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/u.test(value)) throw new Error('Invalid XML character in EPUB content.');
  return Buffer.from(value);
}

function includeFonts(files, config, add) {
  const dir = join(config.packageRoot, 'themes/lapis-rtl');
  const faces = [
    ['Vazirmatn', 'Vazirmatn-Variable'], ['Estedad', 'Estedad-Variable'], ['JetBrainsMono', 'JetBrainsMono-Regular'],
  ];
  const rules = [], notices = [];
  for (const [family, face] of faces) {
    const href = `fonts/${face}.woff2`;
    files.set(href, { bytes: readFileSync(join(dir, href)), type: 'font/woff2' });
    rules.push(`@font-face { font-family: ${family}; src: url("${href}") format("woff2"); }`);
    const license = readFileSync(join(dir, 'licenses', family + '-OFL.txt'), 'utf8');
    notices.push(`<h2>${family}</h2><pre>${text(license)}</pre>`);
  }
  add('fonts.xhtml', document({ language: 'en', direction: 'ltr' }, 'Font licenses',
    '<h1>Font licenses</h1>' + notices.join(''), 'backmatter'));
  return rules.join('\n') + `
    body { font-family: Vazirmatn, sans-serif; }
    h1,h2,h3,h4,h5,h6 { font-family: Estedad, sans-serif; }
    pre,code { font-family: JetBrainsMono, Vazirmatn, monospace; }`;
}

// Bind the archive to the public edition fields. Collection checks the value inside the OPF.
export function epubIdentifier({ title, edition, repository, releaseVersion, sourceCommit, sourceSha256 }) {
  return hash(JSON.stringify([title, edition, repository, releaseVersion, sourceCommit, sourceSha256]));
}

function archive(config, result, context, edition, modified, map) {
  const { metadata: m, labels } = config;
  const { coverImage, assets, pageStarts: markers } = context;
  const files = new Map();
  function add(name, xml, properties, type = 'application/xhtml+xml') {
    files.set(name, { bytes: encodeXml(xml), type, properties });
  }
  if (coverImage) {
    const cover = `<img src="${coverImage}" alt="${attr(m.title)}" />`;
    add('cover.xhtml', document(m, m.title, cover, 'cover'));
  }
  const fa = /^fa\b/iu.test(m.language);
  const title = `<h1>${text(m.title)}</h1>${m.subtitle ? `<p>${text(m.subtitle)}</p>` : ''}
    <p class="byline">${text(m.author)}</p><p>${text(m.edition)}</p>
    ${edition.releaseVersion ? `<p><bdi dir="ltr">${text(edition.releaseVersion)}</bdi></p>` : ''}
    ${m.license ? `<p>${text(m.license)}</p>` : ''}
    ${context.fonts ? `<p><a href="fonts.xhtml"${fa ? '>مجوز فونت‌ها' : ' lang="en">Font licenses'}</a></p>` : ''}
    <p><a dir="ltr" href="${attr(edition.repository)}">${text(config.repository.display)}</a></p>`;
  add('title.xhtml', document(m, m.title, `<div class="title">${title}</div>`, 'titlepage'));
  add('nav.xhtml', ''); // Reserve the spine position before the first chapter.
  const { links, contents, visual } = contentFiles(config, result.chapters, context, add);
  const pages = [];
  for (const marker of markers.values()) {
    if (!marker.href) edition.warnings.push(`No EPUB target for PDF page ${marker.page}.`);
    else pages.push(`<li><a href="${marker.href}">${text(marker.label)}</a></li>`);
  }
  const caption = fa ? 'صفحه‌های نسخهٔ مرجع' : 'Reference pages';
  const nav = `<nav epub:type="toc" id="toc" role="doc-toc"><h1>${text(labels.tocTitle)}</h1><ol>${contents}</ol></nav>`
    + (pages.length ? `<nav epub:type="page-list" role="doc-pagelist" hidden="hidden"><h2>${caption}</h2><ol>${pages.join('')}</ol></nav>` : '');
  add('nav.xhtml', document(m, labels.tocTitle, nav, 'frontmatter'), 'nav');
  const fonts = context.fonts ? includeFonts(files, config, add) : '';
  const numerals = m.numerals === 'persian' ? 'ol { list-style-type: persian; }\n' : '';
  add('style.css', stylesheet + numerals + fonts, '', 'text/css'); // The fonts win over the general names.
  for (const [href, image] of assets) files.set(href, { ...image, properties: href === coverImage ? 'cover-image' : '' });

  const identifier = epubIdentifier(edition);
  const opf = packageDocument({ config, files, modified, identifier, edition, visual, reference: pages.length ? map : null });
  const entries = {
    mimetype: [Buffer.from('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': encodeXml(container),
    'EPUB/book.opf': encodeXml(opf),
  };
  for (const [href, { bytes, type }] of files) {
    entries[`EPUB/${href}`] = type.startsWith('image/') ? [bytes, { level: 0 }] : bytes;
  }
  const bytes = zipSync(entries, { level: 6, mtime: new Date(1980, 0, 1) });
  return { bytes, pages: pages.length, assets: assets.size, links };
}

/** Publish exclusively. A parallel run or a failed export cannot replace a book. */
function publish(file, bytes) {
  mkdirSync(dirname(file), { recursive: true });
  const temp = join(dirname(file), `.epub-${randomUUID()}.tmp`);
  try {
    writeFileSync(temp, bytes, { flag: 'wx' });
    linkSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}

export async function runEpub(options = {}) {
  const { configFile, out, sourceCommit, releaseVersion, manifestPath, quality, math = 'mathml', cover } = options;
  if (typeof out !== 'string' || extname(out).toLowerCase() !== '.epub') throw new Error('Specify a new .epub file.');
  const file = resolve(out);
  if (lstatSync(file, { throwIfNoEntry: false })) throw new Error('The EPUB output already exists.');
  if (!['mathml', 'image'].includes(math)) throw new Error('Use mathml or image for EPUB equations.');
  if (quality && !manifestPath) throw new Error('Select a PDF manifest before its quality.');
  const config = await loadConfig(configFile);
  if (!['rtl', 'ltr'].includes(config.metadata.direction)) throw new Error('Use rtl or ltr for the EPUB direction.');
  const repo = new URL(config.repository.url);
  if (repo.username || repo.password || repo.search || repo.hash) throw new Error('Use a public repository URL without credentials.');
  const sources = readSources(config);
  const edition = {
    format: 'epub', file: basename(file), title: config.metadata.title, edition: config.metadata.edition,
    repository: config.repository.url, sourceCommit: sourceCommit ?? checkout(config),
    releaseVersion: releaseVersion ? normalizeReleaseVersion(releaseVersion) : null,
    sourceSha256: hash(sources.markdown), warnings: [],
  };
  if (edition.sourceCommit !== null && !/^[a-f0-9]{40}$/iu.test(edition.sourceCommit)) throw new Error('Specify a full source commit.');
  const epub = { math: math === 'mathml' ? 'mathml' : 'html', equations: [] };
  config.mermaid.mmdcPath = resolveMermaidCli();
  const result = await transformReadme(sources.markdown, { ...config, sourceMap: true }, {
    sources, sourceDir: dirname(config.sourcePath), sourceCommit: edition.sourceCommit, releaseVersion: edition.releaseVersion,
    network: { mode: 'deny', allowHosts: [] }, epub,
  });
  const diagnostics = normalizeDiagnostics([...config.validationDiagnostics, ...result.diagnostics], config.security.diagnostics);
  assertNoDiagnosticErrors(diagnostics);
  if (diagnostics.some((item) => item.code === 'UNRESOLVED_INTERNAL_LINK')) throw new Error('Unresolved internal EPUB link.');
  edition.warnings.push(...new Set(diagnostics.map((d) => d.code)));
  const map = readEdition(manifestPath, quality, edition, result.blocks);
  const markers = pageStarts(map, edition.warnings);
  const assets = await prepareAssets(config, result, cover, epub);
  const epoch = process.env.SOURCE_DATE_EPOCH;
  const timestamp = epoch === undefined ? Math.max(...sources.files.map(({ path }) => statSync(path).mtimeMs)) : Number(epoch) * 1000;
  const modified = new Date(timestamp).toISOString().replace(/\.\d+Z$/u, 'Z');
  const context = { ...assets, epub, pageStarts: markers, fonts: options.fonts };
  const output = archive(config, result, context, edition, modified, map);
  publish(file, output.bytes);
  return {
    ...edition, pages: output.pages, chapters: result.chapters.length, links: output.links,
    assets: output.assets, bytes: output.bytes.length, sha256: hash(output.bytes),
  };
}
