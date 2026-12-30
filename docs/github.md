# Check a GitHub book

Use this check before you push a large book. It reads the Markdown that a GitHub reader sees.
A section marked `web-only` stays in the check. The command does not run the JavaScript build config.

Save this JSON as `github.json` in the repository root. List all chapters and index files with incoming links.

```json
{
  "files": ["README.md", "book/part-01.md", "book/part-02.md"],
  "maxBytes": 300000,
  "maxColumns": 6,
  "splitDepth": 1
}
```

Run the check.

```bash
npx readme-press github --config github.json
```

The API call is `await runGithub({ configFile: 'github.json' })`.
The result includes per-file counts, unique local image bytes, diagnostics and proposed cuts.
Each diagnostic identifies its file, line, severity and code. A CLI error gives a nonzero exit code.

## Read the report

- Paths start at `projectRoot`. It defaults to the config folder. A relative root starts at that folder.
- If you omit `files`, the check reads `README.md`. Use UTF-8 and forward slashes.
- The [GitHub README limit](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-readmes) is 500 KiB.
  The optional `maxBytes` sets your own limit for all files. It cannot increase the README limit.
  The report warns at 90 percent. It reports an error above the limit.
- A missing local image, broken local link or duplicate anchor gives an error.
  The check reads local Markdown targets to find fragments. It does not fetch external URLs.
  List a target in `files` to check its outgoing links too.
- More than `maxColumns` columns in a Markdown table gives a warning. The default is six.
  Other warnings flag some HTML filters, formula commands, wide images and image formats that need a mobile check.
- Use `"direction": "rtl"` to check code direction and punctuation in right-to-left text.
  The command also recognizes an RTL div. Use `"direction": "ltr"` to override it.
- An image button needs a text alternative. The check looks for a text link in the same file.
  It compares local destinations and fragments, or the URL text for external links.
  Alt text alone does not count. A text link inside a disclosure can provide the alternative.

These checks cannot simulate the GitHub app. Check the result on a phone with images on and off.

## Review a proposed split

A file near its limit gets a cut proposal. The tool prefers a balanced split before a top-level chapter.
Use `splitDepth` from 1 to 6 to allow lower headings.
The tool keeps reference definitions, footnotes and matching `-try`, `-hint` and `-answer` IDs together.
It skips headings inside a `web-only` region.
The byte estimates exclude new navigation and bookmark links.

To request a split, specify a listed path and a **new** output directory. Its parent must exist.

```bash
npx readme-press github --config github.json --split book/part-01.md --out proposed
```

The API accepts the same `split` and `out` values.
The command leaves the original files intact. It puts these items in the new folder.

- A copy of each changed Markdown file at its relative path.
- A second file beside the first, with a name such as `book/part-01-2.md`.
- A `split.json` report with the cut line, byte counts, old fragments and link edits.

The split adds previous and next links. Both halves retain their original image folder.
The new links and bookmarks stay in `web-only` regions. PDF and EPUB builds omit them in [array mode](sources.md).
The first file keeps a link for each old fragment that now belongs to the second file.
An external bookmark leads to that link. GitHub does not redirect the bookmark automatically.

The tool updates direct Markdown links and quoted HTML links in listed files.
It stops if it cannot safely edit a link or find a cut. It checks the resulting links and sizes before it writes.
A successful split can resolve the original size error. The report retains the original diagnostics.

Review the proposed files in a copy of your project. Only copy the approved Markdown files into place.
Update the chapter order in your book and check configs.
For a PDF or EPUB, each file in the array needs a level-one heading.
If you split at a lower level, add a chapter title to the second file before the build.
Check external references, unlisted files and book-specific navigation by hand. Run the check again.
