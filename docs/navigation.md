# Find the same place in a PDF and its source

A book can have a cover before its first numbered page.
Use `locate` to find a printed number, a file, a heading or a line in one edition.

## Build the reference PDF

Add these options to your book config.

```js
export default {
  // Keep your existing book settings.
  pageLabels: true,
  footer: { link: true },
};
```

Both options are off by default. Either option enables the [source map](./sources.md).
Use `sourceMap: true` alone for a lookup without a change to the PDF.

- `pageLabels` adds the PDF page labels. The cover has a separate label.
  The first body page has number 1. The count includes the contents and other front matter.
  A page still counts if the theme hides its number.
  The labels use the default page sequence and `metadata.numerals`.
  Custom CSS that resets the page counter needs a separate check.
- `footer.link` makes the footer text a link to `repository.url`.
  The link covers the visible text on each body page. The cover keeps its own links.
  QA checks the page labels, footer count, link areas and targets against the final PDF.

```sh
npx readme-press build --config book.mjs --quality normal
npx readme-press qa --config book.mjs --quality normal
npx readme-press locate --manifest dist/manifest.json --printed-page ۴
npx readme-press locate --manifest dist/manifest.json --page 5
npx readme-press locate --manifest dist/manifest.json --source part/one.md --line 12
npx readme-press locate --manifest dist/manifest.json --source part/one.md --anchor intro
```

A physical PDF page starts at 1 and includes the cover.
For a printed number, use Latin, Persian or Arabic digits.
Use a source path from the map or a path from the repository root.
Use the GitHub fragment or a manual alias for a heading. The PDF section ID can differ.
For example, a manual contents heading can reserve `#contents` on GitHub.
Use `--anchor contents-1` for the next heading with that name, even if the PDF omits the first.
Use one query at a time. Omit the query for the full table in page order.

## Read the result

The JSON includes the title, edition, revision and selected quality.
Each location includes the PDF page, printed number and precision.
A source location also includes the file, line range and chapter if available.

| Precision | Meaning |
| --- | --- |
| `cover` | The cover has no printed number. |
| `generated` | The page has no visible source block. |
| `block` | The source block fits on one page. |
| `range` | The block starts here and continues on another page. |
| `continuation` | This page starts inside a block. Use the section link for context. |

A page query returns the first visible block.
A line query can return several pages for a single paragraph.
Use [inspect](./sources.md) for all the blocks on a page.

```js
import { runLocate } from 'readme-press';

const { locations } = await runLocate({
  manifestPath: 'dist/manifest.json',
  edition: '2',
  printedPage: '۴',
});
console.log(locations[0]);
```

Use the manifest for the correct volume and `--quality` for the PDF variant.
Use `--edition`, `--commit` or `--release-version` to reject a different edition or revision.
The library accepts `edition`, `sourceCommit` and `releaseVersion`.
The check uses the manifest, map and PDF bytes. Rebuild old maps before the first lookup.

For a GitHub repository, `sourceUrl` links to source lines and `sectionUrl` links to a heading.
These links use the recorded commit or, if absent, a release tag.
A local build without either value omits the links.
Build from a clean checkout for a public reference.
The command does not contact GitHub to check the remote files.

Some readers ignore PDF page labels. Keep the printed number with the chapter name.
For an EPUB, use the same manifest to add a page list.
The EPUB omits uncertain page breaks, for example in the middle of a table.
