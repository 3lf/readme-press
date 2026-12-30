# Chapters, source maps and PDF links

## Build from separate files

Keep each chapter readable on GitHub. Set `source` to the files in reading order.
Each file starts with a level-one heading. It can contain more than one chapter.
The example assumes that the config and the `chapters` directory share a parent.

```javascript
export default {
  source: ['chapters/first/README.md', 'chapters/second/README.md'],
  metadata: { title: 'Lab manual', author: 'Lee', edition: '1', language: 'en' },
  repository: { url: 'https://github.com/example/lab-manual' },
};
```

With an array, README Press puts all chapters in one part by default.
To specify parts, use the existing `structure` fields for the introduction, contents and first chapter of each part.
Links to that contents heading then open the PDF contents.
The original single-file contract still requires `structure`.
A string selects that contract, even for a book with one chapter.
In single-file EPUB and mapped PDF output, links use the original GitHub heading names.
For example, if the contents heading and two sections all say `Quiz`, use `#quiz-1` and `#quiz-2` for the sections.
Headings in lists and quotes also count. A leading UTF-8 byte order mark stays in the file digest.

To take the order from a list in a README, import the helper in a trusted config.

```javascript
import { sourcesFromToc } from 'readme-press';

const source = sourcesFromToc(new URL('./README.md', import.meta.url));
// Use source in the config above.
```

The helper reads local Markdown links from lists in order. It skips external links, the index itself and duplicate files.
Each listed document appears in full. Fragments do not select parts of it.
By default the README directory is the config directory and the project root.
If they differ, pass `{ configRoot, projectRoot }` as the second argument.
Use absolute paths or file URLs for these directories. The helper returns paths relative to the config.
A change in the ordered input list invalidates an earlier build.

The local manifest keeps the absolute path of the first input in `source`.
For an array, `sources` lists all absolute paths in book order.
To reproduce `sourceSha256`, read each file as UTF-8 and join the strings with two LF characters.
Keep the original line endings and any initial byte order marks. Hash the resulting UTF-8 bytes with SHA-256.
Do not publish this manifest. It contains local paths.

## Keep links and images local to each chapter

- Resolve a path from the file that contains it. Two chapters can each use `images/chart.png`.
- Use a local fragment such as `#quiz` or a link such as `../second/README.md#quiz`.
- Keep each footnote definition in the same chapter as its references. Different chapters can reuse a footnote number.
- To link a figure to a chapter, use `[![Diagram](chart.png)](next.md#details)`.
- Put an optional alias such as `<a id="old-quiz"></a>` on a separate line before a heading.
  Leave a blank line before the heading. Aliases require a raw HTML policy that permits them.
- Keep files under `projectRoot`. Source paths default to the config directory for arrays.
  Paths through symbolic links must also stay within the root.
- Other local files become repository links. The target uses the release version, source commit or configured branch, in that order.
  In a checkout, paths start at the nearest folder with a `.git` entry.
  A link to `book.yml` in `examples/starter/` keeps the full path `examples/starter/book.yml`.
  This rule does not grant access to files outside `projectRoot`.
  For an archive without Git, set `projectRoot` to the archive root.
- With a source map, a link such as `//example.org/x` uses the HTTP or HTTPS protocol from `repository.url`.
- Put navigation that only belongs on GitHub between `<!-- web-only:start -->` and `<!-- web-only:end -->`.
  Use separate top-level comment blocks. The array mode also skips HTML before the first heading of each file.
  Put printable content below the first heading.
  A hidden heading keeps its place in the GitHub fragment sequence.
  If you hide the first of two `Intro` headings, use `#intro-1` for the second.
  A link to the hidden `#intro` stops the build.

## Inspect an edition

Arrays enable `sourceMap` by default. Set it to `false` to skip the map and its extra link checks.
For a single file, set `sourceMap: true` to enable both features.

```bash
npx readme-press build --quality high
npx readme-press qa --quality high
npx readme-press inspect --manifest dist/manifest.json --page 3 --quality high
npx readme-press inspect --manifest dist/manifest.json --source chapters/first/README.md
```

Each edition has a separate `book-<quality>.map.json` file. Keep it with its manifest and PDF.
The inspector checks the file hashes. It uses the primary edition unless you select a quality.
File paths use forward slashes and start at the project root. Page and line numbers start at one.
PDF page numbers include the cover. A generated page can have links without source blocks.

`blocks` identifies headings, paragraphs, tables, rows, list items, block quotes, images, code and display math.
Each block has its source lines, a content hash, a section ID and the pages where it appears.
A box uses points from the top left of the page. A table can have boxes on several pages.
Inline content usually belongs to a paragraph. Raw HTML does not always have a corresponding Markdown block.
An empty page list means that the renderer did not report a box for the block.

The builder checks a source link against the print layout.
Then it matches the PDF click areas by page and position and checks their destinations.
A long link can produce several rectangles. QA checks those rectangles and destinations again.
The check covers the generated body contents and source links. It does not send requests to external sites.
If the Markdown points to the wrong exercise, an identical PDF target still passes.
Keep the map private if the document's link URLs or relative file paths are private.

Use [the comparison report](diff.md) to review changes between two local builds.
