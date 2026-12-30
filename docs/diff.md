# Compare two PDF editions

Keep the two build directories separate. Each needs its own manifest, PDF and any source map that the manifest names.
The comparison reads local files only. It does not check out a tag or download a release.

```bash
npx readme-press diff --from old/manifest.json --to new/manifest.json --out review --quality high
```

Use a new or empty directory for `--out`. Without `--quality`, both builds use the primary edition of the first manifest.
Use the same fonts, renderer, Poppler version and operating system for a visual review.

Open `review/README.md`. Select a thumbnail to see the old page, the marked changes and the new page.
The center panel marks changed pixels in red. A blank side indicates an added or removed page.
The report also includes `report.json` and full-size PNG panels.
These files can contain book text and link targets. Review them before you share them.

## How to read the results

- With [source maps](sources.md), the comparison pairs blocks by file, section, type and Markdown hash.
  A second pass pairs equal blocks that moved between sections of the same file.
  Each occurrence can match only once. Equal repeated text can still make the pairing ambiguous.
- Matching blocks vote for page pairs. The report uses page numbers for the remaining pairs where possible.
  A changed block appears as an old block and a new block with source lines.
- **Content** marks paired pages with new or removed source blocks.
  **Reflow** marks a different arrangement of matching blocks across pages.
  **Moved** marks pages with the same sequence of blocks at another page number.
- **Visual** flags pixel changes without a known content change or reflow.
  A moved page can also appear here. Page numbers and running heads can change its pixels.
  Check the images before you decide whether a change is a defect.
- The report compares link targets by occurrence in each file. A new link can shift later occurrences.
  The image list compares generated figure and diagram files in the two manifests.
- Without maps on both sides, the report compares page numbers and pixels only.
  For a content-aware report, enable `sourceMap: true` in both builds.

The command checks PDF and map hashes. It renders all pages with Poppler at 96 dpi in small batches.
A successful comparison means that the report is ready. It does not mean that all changes are acceptable.
