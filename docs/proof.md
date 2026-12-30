# Check text and page layout

A phrase in the contents can pass a full PDF search even if a reader cannot find the chapter title.
Use a proof to check each text region on its own page. The proof can also find layout defects.

## Build a private proof

Set `proof: true` in the book config. This option enables the source map.
Omit `sourceMap` or set it to `true`. Other builds do not store proof text.
If an older proof map has no `formulas` list, rebuild the book before a text check.
Layout checks still accept those maps.

Keep the proof maps, JSON, image crops and Markdown reports private. They can include book text and source paths.
Use Poppler from your system for text checks and crops.

```sh
npx readme-press build --config book.mjs --quality high
npx readme-press proof --manifest dist/manifest.json --quality high --out review --crops
```

Set `--out` to a new directory outside the build folder.
Open `review/README.md` or inspect `review/report.json`.
The Markdown report shows the PDF SHA-256. The JSON and the API return it as `pdfSha256`.
Match this value to the selected PDF in the build manifest or the collection.
Omit `--out` and `--crops` to get JSON on stdout only.
The CLI returns a nonzero status for errors or a failed style comparison. Warnings alone do not cause a failure.

The library returns the result without a process exit. It throws an error for invalid inputs.

```js
import { runProof } from 'readme-press';

const result = await runProof({ manifestPath: 'dist/manifest.json', checks: 'text' });
console.log(result.ok, result.findings);
```

## Understand the results

- Use `--checks text` to compare headings, prose and code. The default is `all`.
  The check compares the book HTML before the layout hooks with the printed fragments.
  This includes text directly inside list items. Nested items and paragraphs have separate checks.
  Poppler extracts each fragment from its own PDF rectangle. Many regions take longer to check.
  The API waits for each extraction and image crop in turn. Other requests can proceed while each tool runs.
  Prose permits line wraps and direction controls. The check retains joiners, Persian digits and punctuation.
  The `CODE_SPACING` warning identifies spacing changes in the layout or in the copied code.
  Check `actual.layout` for a layout change. A missing text layer causes an error.
  An inline formula in a paragraph or direct list text triggers a `MANUAL_TEXT` warning.
  The tool checks the layout text but skips extraction for that block.
  Check formulas and nearby text in the PDF. Check table cells manually. The text check skips them without a warning.
  Text inside images, formulas and diagrams needs visual inspection.
- Use `--pdfium` for an independent second extraction. Install `pypdfium2` in the active Python 3 environment first.
  Only this option needs Python. The check reports a warning if only one extractor matches.
  A difference can come from the PDF or the extractor. Check the actual reader before changing a font.
- Use `--checks layout` to skip text extraction.
  A clipped region or a block across the page edge causes an error.
  Check warnings for isolated headings, detached figures, short final pages, wide blocks and possible overlaps.
  A chapter can have intentional white space.
- Open the source file at the reported line. Page numbers include the cover.
  A block without a printed region can have no page number.
  Crops show the location at 72 dpi. The JSON includes short excerpts for text differences.

## Try a change on a copy

If the tool proposes a style, inspect `review/suggestions.css`. Keep only the rules you want to try.
The rules use block IDs from this build. Generate new rules after any source edit.
The tool never edits your source or config.

Add the following settings to a copy of your config beside the original. Keep the original build for comparison.
If you have a hook, add this step to your existing hook.

```js
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('./review/suggestions.css', import.meta.url), 'utf8');
const changes = {
  outputDir: 'candidate',
  hooks: {
    inputs: ['review/suggestions.css'],
    beforeLayout: ({ page }) => page.evaluate((value) => {
      const style = document.createElement('style');
      style.textContent = value;
      document.head.append(style);
    }, css),
  },
};
```

Include `...changes` in the exported config. Keep the style file inside the project root.

```sh
npx readme-press build --config candidate.mjs --quality high
npx readme-press proof --manifest candidate/manifest.json --quality high --compare dist/manifest.json --out second-review
```

Both builds need a proof map. The comparison includes the [page comparison](./diff.md).
It flags changes to source blocks, link targets or smaller measured text on matching blocks.
If blank lines move blocks without a change to their content or order, the tool still compares font sizes.
It cannot judge readability or artistic intent. Inspect the affected pages before you accept the change.
