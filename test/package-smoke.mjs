import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const temporary = mkdtempSync(join(tmpdir(), 'readme-press-package-'));
const packageDirectory = join(temporary, 'package');
const consumer = join(temporary, 'empty-project');
const puppeteerCache = join(temporary, 'puppeteer-cache');
const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

function run(command, args, cwd = consumer, options = {}) {
  return execFileSync(command, args, {
    cwd,
    encoding: 'utf8',
    stdio: options.capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
    maxBuffer: 64 * 1024 * 1024,
    env: {
      ...process.env,
      PUPPETEER_CACHE_DIR: puppeteerCache,
    },
  });
}

function requireFile(condition, message) {
  if (!condition) throw new Error(message);
}

// npm gets _hasShrinkwrap from registry metadata. A file: install can omit it.
async function installPackage(packed) {
  const bytes = readFileSync(join(packageDirectory, packed.filename));
  const path = `/${packed.name}/-/${packed.filename}`;
  const registry = createServer((request, response) => {
    if (request.url === path) {
      response.writeHead(200, { 'content-type': 'application/octet-stream' }).end(bytes);
    } else if (request.url === `/${packed.name}`) {
      const version = {
        ...packageJson,
        _hasShrinkwrap: packed.files.some((entry) => entry.path === 'npm-shrinkwrap.json'),
        dist: { integrity: packed.integrity, tarball: origin + path },
      };
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        name: packed.name, 'dist-tags': { latest: packed.version }, versions: { [packed.version]: version },
      }));
    } else {
      response.writeHead(307, { location: 'https://registry.npmjs.org' + request.url }).end();
    }
  });
  registry.listen(0, '127.0.0.1');
  await once(registry, 'listening');
  const origin = `http://127.0.0.1:${registry.address().port}`;
  try {
    const child = spawn(npm, [
      'install', '--dry-run=false', '--package-lock=true', '--registry', origin, `${packed.name}@${packed.version}`,
    ], {
      cwd: consumer, stdio: 'inherit', env: { ...process.env, PUPPETEER_CACHE_DIR: puppeteerCache },
    });
    const [status] = await once(child, 'close');
    requireFile(status === 0, 'npm could not install the packed package.');
  } finally {
    registry.closeAllConnections();
    registry.close();
  }
  const lock = JSON.parse(readFileSync(join(consumer, 'package-lock.json'), 'utf8'));
  const installed = lock.packages[`node_modules/${packed.name}`];
  requireFile(installed.integrity === packed.integrity && installed.hasShrinkwrap,
    'The consumer must use the exact tarball and its shrinkwrap.');
}

function requirePackedBuild(outputDir) {
  for (const file of [
    'clean-install.pdf',
    'clean-install-print.pdf',
    'clean-install-high-quality.pdf',
    'assets/twemoji/1f4da.svg',
    'assets/twemoji/1f9ea.svg',
  ]) {
    requireFile(existsSync(join(consumer, outputDir, file)),
      `${file} was not created in the ${outputDir} packed-package build.`);
  }
}

try {
  mkdirSync(packageDirectory);
  mkdirSync(consumer);
  const packOutput = run(
    npm,
    ['pack', '--json', '--dry-run=false', '--pack-destination', packageDirectory],
    root,
    { capture: true },
  );
  const [packed] = JSON.parse(packOutput);
  const paths = packed.files.map(({ path }) => path);
  for (const required of [
    'LICENSE',
    'README.md',
    'README.fa.md',
    'bin/readme-press.mjs',
    'docs/migration-0.3.md',
    'docs/programmatic-api.md',
    'examples/starter/README.md',
    'examples/starter/readme-press.config.mjs',
    'examples/starter/book.yml',
    'src/config.d.ts',
    'src/index.d.ts',
    'src/render.mjs',
    'themes/lapis-rtl/book.css',
    'npm-shrinkwrap.json',
  ]) {
    requireFile(paths.includes(required), `Published package is missing ${required}.`);
  }
  for (const forbidden of ['test/', '.github/', 'NPM_PUBLISHING.md']) {
    requireFile(!paths.some((path) => path.startsWith(forbidden)),
      `Published package unexpectedly contains ${forbidden}.`);
  }
  requireFile(packed.size < 5 * 1024 * 1024,
    `Published package is unexpectedly large: ${packed.size} bytes.`);

  writeFileSync(join(consumer, 'package.json'), `${JSON.stringify({
    name: 'readme-press-empty-project',
    version: '1.0.0',
    private: true,
    type: 'module',
  }, null, 2)}\n`);
  await installPackage(packed);
  run(npm, ['audit', '--dry-run=false', '--package-lock=true', '--audit-level=low']);

  const cli = join(consumer, 'node_modules/readme-press/bin/readme-press.mjs');
  const installedVersion = run(process.execPath, [cli, 'version'], consumer, { capture: true }).trim();
  requireFile(installedVersion === packageJson.version,
    `Installed CLI reports ${installedVersion}; expected ${packageJson.version}.`);

  writeFileSync(join(consumer, 'api-smoke.mjs'), `import {
  ReadmePressError,
  runBuild,
  validateConfig,
} from 'readme-press';
import { defineConfig } from 'readme-press/config';
if (typeof runBuild !== 'function' || typeof validateConfig !== 'function') throw new Error('Missing API export');
if (defineConfig({ value: true }).value !== true) throw new Error('Config helper changed value');
if (new ReadmePressError('x', { code: 'ERR_TEST' }).code !== 'ERR_TEST') throw new Error('Error contract failed');
`);
  run(process.execPath, ['api-smoke.mjs']);

  writeFileSync(join(consumer, 'consumer.ts'), `import { runBuild, sourcesFromToc, validateConfig, type BuildManifest } from 'readme-press';
import { defineConfig, type ReadmePressConfig } from 'readme-press/config';
const config = defineConfig({
  metadata: { title: 'Typed', author: 'Author', edition: 'First' },
  repository: { url: 'https://github.com/example/typed' },
  structure: {
    introHeading: 'Introduction',
    githubTocHeading: 'Contents',
    parts: [{ title: 'Part', startHeading: 'Chapter' }],
  },
}) satisfies ReadmePressConfig;
validateConfig(config);
sourcesFromToc('README.md', { configRoot: '.', projectRoot: '.' });
const result: Promise<BuildManifest> = runBuild({ quality: 'normal' });
void result;
`);
  writeFileSync(join(consumer, 'tsconfig.json'), `${JSON.stringify({
    compilerOptions: {
      target: 'ES2022',
      lib: ['ES2022'],
      types: [],
      module: 'NodeNext',
      moduleResolution: 'NodeNext',
      strict: true,
      noEmit: true,
      skipLibCheck: false,
    },
    include: ['consumer.ts'],
  }, null, 2)}\n`);
  run(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '-p', 'tsconfig.json']);

  writeFileSync(join(consumer, 'README.md'), `<div dir="ltr">

# Introduction 📚

This is a clean consumer project built from the packed README Press artifact.

Emoji asset coverage: 📚 🧪 📚.

# Contents

- [Introduction](#introduction-)
- [First chapter](#first-chapter-)

# First chapter 🧪

## Verify the installed package

The generated PDF must preserve searchable text, links, bookmarks, and exact page geometry.

</div>
`);
  writeFileSync(join(consumer, 'readme-press.config.mjs'), `import { defineConfig } from 'readme-press/config';

export default defineConfig({
  source: 'README.md',
  outputDir: 'dist',
  metadata: {
    title: 'Clean install',
    subtitle: 'Packed-package smoke test',
    author: 'README Press',
    edition: 'Test edition',
    language: 'en',
    direction: 'ltr',
    numerals: 'latin',
    license: 'MIT',
  },
  repository: {
    url: 'https://github.com/3lf/readme-press',
  },
  structure: {
    introHeading: 'Introduction',
    githubTocHeading: 'Contents',
    parts: [
      { title: 'Smoke test', startHeading: 'First chapter' },
    ],
  },
  outputs: {
    normal: 'clean-install.pdf',
    print: 'clean-install-print.pdf',
    high: 'clean-install-high-quality.pdf',
  },
  qa: {
    minPages: 2,
    minimumDestinations: 2,
    minimumOutlines: 2,
    extractablePhrases: ['Clean install', 'Verify the installed package'],
    expectedLinks: ['https://github.com/3lf/readme-press'],
  },
});
`);

  const version = `v${packageJson.version}`;
  run(process.execPath, [
    cli,
    'build',
    '--config',
    'readme-press.config.mjs',
    '--quality',
    'all',
    '--release-version',
    version,
  ]);
  run(process.execPath, [
    cli,
    'qa',
    '--config',
    'readme-press.config.mjs',
    '--quality',
    'all',
    '--release-version',
    version,
    '--render-all',
  ]);
  requirePackedBuild('dist');

  const starter = join(temporary, 'starter-book');
  const installedStarter = join(consumer, 'node_modules/readme-press/examples/starter');
  const starterWorkflow = readFileSync(join(installedStarter, 'book.yml'), 'utf8');
  requireFile(starterWorkflow.includes(`uses: 3lf/readme-press@v${packageJson.version}`),
    'Starter Action pin must match the package version.');
  mkdirSync(starter);
  for (const file of ['README.md', 'readme-press.config.mjs']) {
    writeFileSync(join(starter, file), readFileSync(join(installedStarter, file)));
  }
  run(process.execPath, [
    cli, 'build', '--config', 'readme-press.config.mjs', '--quality', 'all',
  ], starter);
  run(process.execPath, [
    cli, 'qa', '--config', 'readme-press.config.mjs', '--quality', 'all', '--render-all',
  ], starter);
  for (const file of [
    'starter-book.pdf',
    'starter-book-print.pdf',
    'starter-book-high-quality.pdf',
  ]) {
    requireFile(existsSync(join(starter, 'dist', file)), `Packaged starter did not build ${file}.`);
  }

  console.log(`Package smoke test passed: ${packed.entryCount} files, ${packed.size} packed bytes.`);
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
