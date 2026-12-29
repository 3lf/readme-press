import {
  ReadmePressError,
  defineConfig as defineBook,
  loadConfig,
  normalizeReleaseVersion,
  runBuild,
  runQa,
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
const single: ReadmePressConfig = config;
selectBook(tree, single.structure);
selectBook(tree, checked.config.structure);
selectBook(tree, validateBook(single).config.structure);
validateConfig(chapters).config.source.map((path) => path.toUpperCase());
// @ts-expect-error Arrays can omit the structure.
selectBook(tree, validateConfig(chapters).config.structure);
for (const load of [loadConfig, loadBook]) {
  const loaded = await load();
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
void consumeTransform;
