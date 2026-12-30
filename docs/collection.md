# Prepare a collection

Use one list for all the files you promise to readers.
For example, a two-volume set can include four PDFs, an EPUB, an old download name and a model archive.
The command prepares a new local folder. You control publication.

## List the files

Save the list as `books.json` in your project.
Replace the example commit, hashes, edition names and page counts with the values from your review.
Use trusted manifests and receipts from the same revision.

```json
{
  "repository": "https://github.com/owner/books",
  "sourceCommit": "abcdef0123456789abcdef0123456789abcdef01",
  "version": "v2.0.0",
  "github": "github.json",
  "books": [
    {
      "id": "basics",
      "title": "Basics",
      "edition": "Second",
      "pdfs": [
        {
          "manifest": "dist/basics/manifest.json",
          "quality": "high",
          "expectedPages": 325,
          "name": "basics.pdf",
          "aliases": ["basics-high-quality.pdf"]
        },
        { "manifest": "dist/basics-print/manifest.json", "quality": "print", "name": "basics-print.pdf" }
      ],
      "epub": { "file": "basics.epub", "receipt": "basics.json" }
    },
    {
      "id": "engineering",
      "title": "Engineering",
      "edition": "First",
      "pdfs": [
        { "manifest": "dist/engineering/manifest.json", "quality": "high", "expectedPages": 774, "name": "engineering.pdf" },
        { "manifest": "dist/engineering-print/manifest.json", "quality": "print", "name": "engineering-print.pdf" }
      ],
      "code": [
        { "file": "examples/train.py", "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }
      ]
    }
  ],
  "extras": [
    {
      "file": "assets/models.zip",
      "name": "models-v2.0.0.zip",
      "sha256": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
    }
  ]
}
```

Use these rules for the list.

- All paths in the list start at its folder. Use relative paths and forward slashes.
- Each PDF path in a manifest starts at the manifest folder.
- Each book needs a unique lowercase ID, the exact title and edition, and at least one PDF.
- Use each quality once per book. You can select `normal`, `high` and `print` from one manifest or several.
- PDF and EPUB files use their source filenames by default. Use `name` to change a public filename.
- Each entry in `extras` requires a public filename in `name`.
- Use ASCII letters, digits, underscores, dots and hyphens in public filenames. Start with a letter, digit or underscore.
- Use `aliases` for old filenames. Each copy has the same bytes. Names must be unique even if the case changes.
- Omit optional fields only for files and checks outside your plan. All declared files are mandatory.
- Use `extras` for archives and other attachments. The command copies them without extraction.
- Use `code` to check source files against reviewed SHA-256 values. The files stay in the repository.
- Use [github.json](github.md) to check links across volumes. List the indexes and chapters of both books.
  Broken local links stop the command. Run the GitHub check separately for details about warnings.
- Set `expectedPages` to the count on the book card. Optional `expectedBytes` and `sha256` pin a specific PDF.
  The command checks declared numbers. It cannot read text in a card image.

For an unversioned local build, remove `version` and set `"preview": true`.
The manifests and EPUB receipts must then have `releaseVersion: null`.
If you specify a version, every record must match it, even in a preview.
Each book can have a different edition. They all need the same repository and full source commit.

## Include an EPUB

Save the [EPUB receipt](epub.md) from the CLI.

```sh
npx readme-press epub --config basics.mjs --release-version v2.0.0 --out basics.epub > basics.json
```

Use an array in `epub` for multiple files, such as MathML and image editions.
Each file needs its own receipt. Keep its original filename until the collection step.
If the EPUB has a page list, include its exact reference PDF.

The PDF variants of a book must have the same source digest, page count and chapter count.
You can pin the Markdown digest in the book's `sourceSha256`.
By default, the EPUB needs that same source digest.
Some projects prepare one Markdown file for print and use the original chapters for EPUB.
In that case, review both sources at the same commit.
Set `sourceSha256` on the EPUB entry to the digest of the original Markdown.
For multiple files, join their UTF-8 contents in source order with two LF characters between files.

## Create and check the folder

Choose a new output path relative to the current directory.

```sh
npx readme-press collection --config books.json --out dist/package
cd dist/package
shasum -a 256 -c SHA256SUMS.txt
```

The equivalent API call is `await runCollection({ configFile: 'books.json', out: 'dist/package' })`.

- `collection.json` contains public metadata, names, sizes and hashes. The CLI prints the same JSON.
- `REPORT.md` links to the local files and the exact source revision.
- `SHA256SUMS.txt` covers the files, the receipt and the report.
- Build paths, source maps and individual diagnostics stay in the project.

Press checks local files and records. It does not authenticate the build machine or check a remote revision.
Keep your build, QA and EPUB checks. Review all public names and attachments before publication.

## Distinguish release links

A preview has no download URLs.
A versioned package supplies candidate URLs for primary files.
Use `versionUrl` for the exact edition and `latestUrl` for a link that can change.
A URL alone does not confirm that a file exists online.

After publication, download the file from its versioned URL.
Compare its SHA-256 with the local file.
After a match, add `published` to that file's entry in your local list.

```json
{
  "published": {
    "verified": true,
    "url": "https://github.com/owner/books/releases/download/v2.0.0/basics.pdf",
    "sha256": "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"
  }
}
```

Prepare a separate verification folder.
Press accepts your confirmation only for the exact version, filename and SHA-256.
A moving `latest` URL cannot confirm an edition.
For a [showcase button](showcase.md), use the published PDF name from the build manifest.
