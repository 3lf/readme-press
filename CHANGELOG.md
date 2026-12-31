# Changelog

All notable changes to README Press are documented in this file. The format is
based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the
project follows semantic versioning within its pre-1.0 compatibility policy.

## [Unreleased]

Release-specific changes are added here by their release pull request.

## [0.5.0] - 2026-12-31

A 0.4.0 config still works with the default checks. Node.js 22 and 24, the PDF commands and the Action inputs stay the same.
Read the notes under "Changed" before you upgrade.

### Added

- Build a book from an ordered list of Markdown files. Optionally read that list from a README with `sourcesFromToc`.
- Map source blocks to PDF pages. Inspect a page or file with `inspect` and check the printed link targets.
- Compare two local PDF builds with `diff`. Review source changes, page movement and marked images in Markdown.
- Use trusted hooks to customize the layout and PDF. Set the QR colors, the PDF compression and the render timeout.
- Enable local KaTeX equations. Check code samples against named regions and link to a specific revision.
- Preview book covers and links with `showcase`. Use `--write` to update the marked section of a GitHub README.
- Export a separate EPUB 3 with reflowable text. Choose MathML or images for equations.
  Add a cover, the bundled fonts or the page numbers of a PDF edition if you need them.
- Check PDF text in its own page region with `proof`. Compare Poppler and PDFium results if necessary.
- Find a printed page or a source line with `locate`. Add PDF page labels and a repository link in the footer.
- Check local Markdown links, images and file sizes with `github`. Preview a split with updated links in a new directory.
- Inspect PDF layout problems with image crops. Compare a proposed style with the original build before you accept it.
- Check output excerpts against local JSON recordings. Attach explanations to specific code lines and keep them outside the code.
- Check exercise, hint and answer links with `study`. Generate a bilingual Markdown index with optional page numbers.
- Assemble local files for several volumes with `collection`. Check editions, file names and hashes before publication.

### Changed

- **Build your PDFs again after the upgrade.** `qa` and `release prepare` stop with `stale build` for PDFs from 0.4.0.
- **TypeScript:** `ReadmePressConfig` and `LoadedConfig` are now union types. JavaScript configs need no change.
  - Replace `interface MyConfig extends ReadmePressConfig` with an intersection (`&`).
  - `source` can be a list of files. Check that it is a string before you use string methods.
  - `structure` can be absent for a list of files. Check it before you read it or call `selectBook`.
  - See the [migration examples](./docs/programmatic-api.md#typescript-migration-for-single-files).
- **Custom themes:** An image and text in the same link now stay in one paragraph.
  Add `a > img.diagram { max-width: 100%; height: auto; }` to your own `book.css`.
- **Custom config keys:** `sourceMap`, `proof`, `pageLabels`, `math`, `examples`, `hooks`, `renderTimeoutMs` and `recompress` are now core settings.
  Rename your own keys with these names. This affects only configs with `security.strictConfig: false`.

### Fixed

- Footnotes work in a book with a source map. A list of files has a source map by default. For a single file, set `sourceMap: true`.
- A heading such as `Intro 1` no longer gets the same ID as a second `Intro`. Links reach the correct heading.
- A linked image has one link. The text beside it stays in the same paragraph.
- `qa` accepts a book that uses the same image more than once.
- Put the full stop of a Persian sentence on the correct side of a Latin word, also after a formula. English sentences and abbreviations such as U.S. stay whole.
- Read lists of Latin names from right to left in EPUB chapter titles and contents. Keep brackets beside the Persian text when a name wraps.
- Wrap wide MathML formulas on a narrow EPUB page, or make them smaller. Some readers did not show a formula that was wider than the page.
- Keep each line of a paragraph at an EPUB page break. In WebKit page mode, some lines were lost.
- Show all rows of a table in EPUB page mode. Readers with Chromium lost the rows after the first page. WebKit did not draw a table that was wider than the page.
- Keep words and numbers whole in the narrow columns of an EPUB table. A wide table gets a smaller font.

### Security

- Update `sharp`, `ws`, `zod`, `dompurify`, `parse5`, `es-toolkit`, `i18next`, `semver` and `katex` in the locked dependencies.
  On 2026-12-31, `npm audit` found 21 packages with known issues in a new 0.4.0 install and none in 0.5.0.

## [0.4.0] - 2026-10-01

### Added

- Explicit language, direction, and numeral settings for English, Persian, and
  mixed-script books, with locale-aware covers and generated contents.
- Render-input fingerprints that reject stale PDF QA and release preparation,
  and Mermaid cache keys that include renderer, configuration, and font inputs.
- A packaged starter book, matching GitHub Actions workflow, and English and
  Persian onboarding instructions for a first three-edition PDF build.
- A representative pagination-stress fixture and stronger PDF text, image,
  font, link, bookmark, and cross-edition checks.

### Fixed

- Update the transitive DOMPurify dependency to 3.4.16 to address
  [GHSA-p98j-92pf-mc4p](https://github.com/advisories/GHSA-p98j-92pf-mc4p).
- Mixed-script token order, Persian numeric ranges, and English heading wrapping
  and extraction.
- Custom themes without Mermaid no longer require unused Mermaid assets.
- Local cover dependencies outside the theme directory are fingerprinted,
  including linked CSS, fonts, and images used during normal and print capture.
  Input changes during a build stop publication and preserve the last good output.

## [0.3.0] - 2026-08-21

### Changed

- Raw author HTML is sanitized by default with `security.rawHtml: 'safe'`.
- External network access is denied by default in both transformation and
  Chromium body and cover rendering. Cover subresources remain governed for the
  complete capture lifecycle and are included in the manifest request inventory.
- Diagnostics are strict by default and stop publication on warnings that can
  affect the generated artifact.
- Unknown core configuration keys are rejected by default. The `qa` and
  `release` extension objects remain open to project-specific keys.

Explicit 0.2.x compatibility settings remain supported. See the
[migration guide](./docs/migration-0.3.md) before upgrading an existing book.

## [0.2.1] - 2026-08-21

### Added

- Filesystem containment for source images, generated assets, static-server
  requests, and nested PDF outputs, including canonical symlink checks.
- Safe and deny raw HTML modes, centralized context encoding, a sanitized cover
  note, Content Security Policy, and transform/browser network policies.
- Atomic staged builds, manifest-owned cleanup, structured diagnostics, and
  readable external-tool preflight failures.
- Zod configuration validation, a stable CLI error contract, public library
  documentation, JavaScript declarations, and TypeScript consumer tests.
- SHA-pinned Actions, Node.js 22/24 compatibility coverage, Dependabot, and
  documented contribution and test policies.

### Changed

- Generated figure names are content-addressed and edition image selection is
  performed on the document tree instead of global string replacement.
- Cover capture freezes CSS motion before sampling and records a non-blocking
  warning when a continuously changing cover requires the final-frame fallback.
- npm tarball smoke tests now verify the runtime API, TypeScript declarations,
  and all three PDF editions from a clean installation.

### Deprecated

- Omitting `security.rawHtml`, `security.network`, `security.diagnostics`, or
  `security.strictConfig` now emits a non-blocking migration warning. Version
  0.2.1 retains the 0.2.x defaults; version 0.3.0 changes them to `safe`, `deny`,
  `strict`, and `true` respectively.

## [0.2.0] - 2026-08-18

### Added

- Optional print-optimized PDF editions with white page backgrounds and
  lossless figures.
- English and Persian integration fixtures for normal, print, and high-quality
  output.
- A reusable composite GitHub Action and guarded release workflows.
- Clean-install npm package smoke testing and expanded PDF QA.

[Unreleased]: https://github.com/3lf/readme-press/compare/v0.5.0...HEAD
[0.5.0]: https://github.com/3lf/readme-press/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/3lf/readme-press/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/3lf/readme-press/compare/v0.2.1...v0.3.0
[0.2.1]: https://github.com/3lf/readme-press/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/3lf/readme-press/releases/tag/v0.2.0
