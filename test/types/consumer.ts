import {
  ReadmePressError,
  defineConfig as defineBook,
  loadConfig,
  inspectSourceMap,
  normalizeReleaseVersion,
  runBuild,
  runCollection,
  runEpub,
  runGithub,
  runLocate,
  runStudy,
  runQa,
  runProof,
  selectBook,
  sourcesFromToc,
  transformReadme,
  validateConfig,
  type BuildManifest,
  type LoadedConfig,
} from 'readme-press';
import {
  defineConfig,
  loadConfig as loadBook,
  validateConfig as validateBook,
  type ReadmePressConfig,
} from 'readme-press/config';

const config = defineConfig({
  source: 'README.md',
  metadata: {
    title: 'Typed book',
    author: 'Author',
    edition: 'First edition',
  },
  repository: { url: 'https://github.com/example/typed-book' },
  structure: {
    introHeading: 'Introduction',
    githubTocHeading: 'Contents',
    parts: [{ title: 'Part one', startHeading: 'Chapter one' }],
  },
  security: {
    rawHtml: 'safe',
    network: { mode: 'allowlist', allowHosts: ['assets.example'] },
    diagnostics: 'warn',
  },
  qa: { projectSpecificGate: true },
  release: { providerSpecificCopy: 'value' },
}) satisfies ReadmePressConfig;

type LocalConfig = ReadmePressConfig & { label: string };
type LocalLoaded = LoadedConfig & { label: string };
declare const local: LocalConfig | LocalLoaded;
if (local.structure) selectBook({}, local.structure);

void inspectSourceMap({ manifestPath: 'dist/manifest.json', page: 1 }).then(({ links }) => {
  const anchors = new Set<number>();
  for (const link of links) if (link.anchor !== undefined) anchors.add(link.anchor);
});

const checked = validateConfig(config);
const root = new URL('file:///guide/');
const sources = sourcesFromToc(new URL('README.md', root), { configRoot: root, projectRoot: root });
const { metadata, repository } = config;
const defaults = { metadata, repository };
const chapters = defineConfig({ ...defaults, source: sources });
defineBook(chapters);
defineBook({ ...defaults, structure: config.structure });
// @ts-expect-error A string source requires a structure.
defineConfig({ ...defaults, source: 'README.md' });
// @ts-expect-error The default README requires a structure.
defineBook(defaults);

declare const tree: unknown;
declare const source: string | string[];
declare const raw: unknown;
const structured = { ...defaults, structure: config.structure };
const arrayBook = { ...structured, source: sources };
const hidden: typeof structured = arrayBook;
const dynamic: ReadmePressConfig = { ...structured, source };
for (const define of [defineConfig, defineBook]) {
  define({ ...structured, source });
  // @ts-expect-error The source could be a string.
  define({ ...defaults, source });
}
for (const validate of [validateConfig, validateBook]) {
  const result = validate(hidden).config;
  selectBook(tree, result.structure);
  // @ts-expect-error The input type hides the array.
  result.source?.toLowerCase();
  if (Array.isArray(result.source)) result.source.map((path) => path.toLowerCase());
  validate(config).config.source.toLowerCase();
  validate(arrayBook).config.source.map((path) => path.toLowerCase());
  selectBook(tree, validate(arrayBook).config.structure);
  selectBook(tree, validate(dynamic).config.structure);
  const unknownBook = validate(raw).config;
  // @ts-expect-error An unknown input can omit the structure.
  selectBook(tree, unknownBook.structure);
  if (unknownBook.structure) selectBook(tree, unknownBook.structure);
  // @ts-expect-error A raw input can contain an array.
  unknownBook.source?.toLowerCase();
  if (typeof unknownBook.source === 'string') unknownBook.source.toLowerCase();
}

const single: ReadmePressConfig = config;
const knownFile = config satisfies ReadmePressConfig;
knownFile.source.endsWith('.md');
// @ts-expect-error A broad annotation permits an array.
single.source?.endsWith('.md');
for (const validate of [validateConfig, validateBook]) {
  validate(knownFile).config.source.endsWith('.md');
  const value = validate(single).config.source;
  // @ts-expect-error Validation does not restore the original string type.
  value?.endsWith('.md');
  const paths: string[] = typeof value === 'string' ? [value] : value ?? ['README.md'];
}
selectBook(tree, single.structure);
selectBook(tree, checked.config.structure);
selectBook(tree, validateBook(single).config.structure);
validateConfig(chapters).config.source.map((path) => path.toUpperCase());
// @ts-expect-error Arrays can omit the structure.
selectBook(tree, validateConfig(chapters).config.structure);
for (const load of [loadConfig, loadBook]) {
  const loaded = await load();
  const mixed: LoadedConfig = { ...loaded, source, structure: config.structure };
  selectBook(tree, mixed.structure);
  const list: LoadedConfig = { ...loaded, source: sources, structure: undefined };
  // @ts-expect-error A normalized single-file book also requires a structure.
  const invalid: LoadedConfig = { ...list, source: 'README.md' };
  if (loaded.structure) selectBook(tree, loaded.structure);
}

const version: string = normalizeReleaseVersion('v1.0.0');
const error = new ReadmePressError('Example', { code: 'ERR_EXAMPLE', details: checked });

async function consume(): Promise<BuildManifest> {
  if (!error.code || !version) throw error;
  return runBuild({ configFile: 'readme-press.config.mjs', quality: 'all' });
}

async function consumeQa(): Promise<BuildManifest> {
  const result = await runQa({ configFile: 'readme-press.config.mjs', quality: 'normal' });
  const failures: 0 = result.failures;
  if (failures !== 0) throw new Error('unreachable');
  return result.manifest;
}

async function consumeTransform(): Promise<void> {
  await transformReadme('# Introduction\n\n# Contents\n\n# Chapter', {
    repository: { url: 'https://github.com/example/typed-book' },
    structure: config.structure,
    toc: {},
    images: { normalJpegQuality: 82, tallRatio: 1.4, classRules: [] },
    contentRules: {
      calloutClassRules: [],
      paragraphClassRules: [],
      chapterClassRules: [],
      treeAriaLabel: 'Document hierarchy',
    },
    mermaid: {},
    projectRoot: '.',
  });
}

// @ts-expect-error output quality names are closed
void runBuild({ quality: 'ultra' });

void consume;
void consumeQa;
void runLocate({ manifestPath: 'dist/manifest.json', printedPage: '۳' })
  .then(({ locations }) => locations.map((location) => location.sourceUrl));
// @ts-expect-error A source needs a line or a heading anchor.
void runLocate({ manifestPath: 'dist/manifest.json', source: 'guide.md' });
void runProof({ manifestPath: 'dist/manifest.json', checks: 'text', pdfium: true })
  .then((result) => result.findings.map(({ page, line }) => [page, line]));
// @ts-expect-error Select a single PDF for a proof.
void runProof({ manifestPath: 'dist/manifest.json', quality: 'all' });
void runGithub({ configFile: 'audit.json' }).then((report) => report.diagnostics.map((issue) => issue.line));
void runGithub({ configFile: 'audit.json', split: 'a.md', out: 'staged' });
// @ts-expect-error A split must have an output directory.
void runGithub({ configFile: 'audit.json', split: 'a.md' });
void runStudy({ configFile: 'study.json' }).then((report) => report.terms.map((entry) => entry.example.href));
void runEpub({ configFile: 'book.mjs', out: 'book.epub', math: 'image' })
  .then((book) => book.chapters + book.pages);
// @ts-expect-error The output path is mandatory.
void runEpub({ configFile: 'book.mjs' });
void runCollection({ configFile: 'books.json', out: 'dist/package' })
  .then(({ files }) => files.map((file) => file.sha256));
// @ts-expect-error The collection needs a new folder.
void runCollection({ configFile: 'books.json' });
void consumeTransform;
