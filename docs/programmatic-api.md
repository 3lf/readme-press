# Programmatic API

README Press is an ESM package for Node.js 22 or 24. The package root exposes the build, QA, release, transform, validation, and error contracts. The `readme-press/config` entry point exposes the config helper, loader, and validator without requiring consumers to import the rest of the API.

```js
import { runBuild, validateConfig, ReadmePressError } from 'readme-press';
import { defineConfig } from 'readme-press/config';
```

## Configuration

`defineConfig(config)` is an identity helper with TypeScript inference. `validateConfig(value, { strict })` validates the exported object with Zod and returns `{ config, diagnostics }`. Validation is strict by default in 0.3.x: unknown core keys raise `ERR_CONFIG_UNKNOWN_KEYS`. Pass `{ strict: false }` to receive `UNKNOWN_CONFIG_KEY` warnings instead. Unknown `security` keys always fail closed with `ERR_CONFIG_UNKNOWN_SECURITY_KEYS`. The `qa`, `release`, and `labels` objects intentionally allow project-specific extensions.

`loadConfig(configFile?, cwd?)` executes the trusted JavaScript config, validates it, resolves paths, applies the safe HTML, denied network, strict diagnostic, and strict core-key defaults, and returns the normalized config. Config files are trusted executable code; validation is not a JavaScript sandbox.

## Build and QA

`runBuild({ configFile, quality, releaseVersion })` resolves to the published build manifest. `quality` is `normal`, `print`, `high`, or `all`.

`runQa({ configFile, quality, releaseVersion, renderAll })` verifies the current manifest and artifacts and resolves to `{ failures: 0, manifest }`. It rejects when any QA gate fails.

## Unreleased source features

The published package and Action at `v0.4.0` do not include this section's features.
The package root exports the functions below. See [the source guide](./sources.md) for the map format.

```js
import { inspectSourceMap, runDiff, runShowcase, sourcesFromToc } from 'readme-press';

const chapters = sourcesFromToc(new URL('./README.md', import.meta.url));
const page = await inspectSourceMap({ manifestPath: 'dist/manifest.json', page: 3 });
const review = await runDiff({
  from: 'old/manifest.json',
  to: 'dist/manifest.json',
  out: 'review',
  quality: 'high',
});
const preview = await runShowcase({ configFile: 'showcase.json' });
```

- Use `chapters` as the config's `source` array. Each file starts with a level-one heading.
  Arrays enable source maps by default. Set `sourceMap: true` for a single file.
- Set `source` instead of `page` in `inspectSourceMap` to see the pages for one project-relative file.
  The result includes the matching blocks and link rectangles.
- [Compare the same quality](./diff.md) in two build directories. The result includes `report`, `summary` and `pages`.
  Use a new or empty directory for `out`.
- [Preview README changes](./showcase.md) with a local JSON file. Set `write: true` only to apply the changes.
- Set `math: true` or provide `examples.root` in the config for [equations and code samples](./content.md).
- Use [hooks](./hooks.md) only in trusted configs. List extra files in `hooks.inputs` to include them in the build fingerprint.

### TypeScript migration for single files

With `const book: ReadmePressConfig = …`, TypeScript now allows an array in `book.source`.
String methods can cause TS2339 even after validation.
For a known file, use `satisfies` on the object to keep the string type.

```ts
import { validateConfig, type ReadmePressConfig } from 'readme-press/config';

const book = {
  source: 'guide.md',
  metadata: { title: 'Guide', author: 'Lee', edition: '1' },
  repository: { url: 'https://github.com/example/guide' },
  structure: {
    introHeading: 'Introduction',
    githubTocHeading: 'Contents',
    parts: [{ title: 'Basics', startHeading: 'First steps' }],
  },
} satisfies ReadmePressConfig;

const isMarkdown = validateConfig(book).config.source.endsWith('.md');
```

For a general config, check the source type first. An omitted source defaults to `README.md`.

```ts
function sourceFiles(config: ReadmePressConfig): string[] {
  const { source } = validateConfig(config).config;
  if (typeof source === 'string') return [source];
  return source ?? ['README.md'];
}
```

## Release helpers

- `normalizeReleaseVersion(value)` validates a `vMAJOR.MINOR.PATCH` release identifier.
- `prepareRelease(options)` verifies manifest-owned PDFs and writes checksums and Markdown-safe release notes.
- `verifyRenderedPages(options)` checks Poppler page inventories against a manifest.

## Transform helpers

`transformReadme`, `selectBook`, `GithubSlugger`, `looseAnchor`, and `wrapLatinHtml` are stable exports for integrations that need README Press's document model without running the PDF pipeline.

Direct `transformReadme` calls sanitize raw HTML and deny remote assets when
`security` is omitted. The pipeline's internal body and cover renderers use the
same deny-by-default network policy. Pass an explicit trusted or allowlisted
policy only for inputs and hosts the caller has already approved.

## Errors

Public failures may use `ReadmePressError`. It extends `Error` with stable `code`, `details`, `cause`, and `exitCode` fields. The CLI prints only the message by default; pass `--debug` to include the stack trace.
