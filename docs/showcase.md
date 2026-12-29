# Book cards in a GitHub README

Keep the online book in Markdown. This command prepares a README section and local images from existing PDF builds.
It does not upload files, publish a release, or request a remote URL.

## Prepare a card

Put this pair of comments on separate lines in the target README. Keep a blank line above and below the pair.

```markdown
<!-- readme-press:showcase:start -->
<!-- readme-press:showcase:end -->
```

Save a JSON file such as `showcase.json` at the root of the project.
All paths in the file are relative to its folder. Keep input and output files inside that folder.

```json
{
  "readme": "README.md",
  "assets": "images/readme-press",
  "style": "series",
  "share": true,
  "books": [
    {
      "manifest": "dist/manifest.json",
      "read": "guide/README.md",
      "code": "examples",
      "topics": ["Functions", "Loops", "Tests"],
      "prerequisite": "Python"
    }
  ]
}
```

Use the actual manifest and paths of your project. Each book requires only `manifest` and `read`.
Omit `code` if you do not have a folder or file with examples.
Use the same defaults as the example for `readme`, `assets` and `style`. The default for `share` is false.

Run a preview first. It prints the proposed section and asset paths as JSON. It does not change project files.

```bash
npx readme-press showcase --config showcase.json
```

Apply the proposal only after review.

```bash
npx readme-press showcase --config showcase.json --write
```

Save the README as UTF-8. The command rejects invalid UTF-8 before it writes any files.
It updates only the section between the comments and keeps the optional byte order mark.
A missing or duplicate marker stops the update. Fenced code samples do not count as markers.
The tool reserves the IDs `readme-press-pdf-1`, `readme-press-pdf-2` and so on.
Every asset name includes part of its content hash. The command keeps old files for earlier links.
Review unused images separately. Commit the README and the current images together.

## Select the artwork

| Option | Effect |
|---|---|
| `style` | Use `minimal` for a flat cover or `editorial` for large type and a tilted book. |
| `style` | Use `series` for alternate palettes, `developer` for a grid or `academic` for ruled pages. |
| `share` | Add a separate 1200 × 630 PNG per volume for manual use. |
| `books[].quality` | Select `normal`, `print` or `high`. The default is the primary edition in the manifest. |
| `books[].cover` | Supply a local PNG, JPEG or WebP image. Otherwise Poppler's `pdftoppm` reads the first PDF page. |
| `books[].title` | Supply a short title if the full title does not fit. |
| `books[].topics` | Give up to three short topic names. |
| `books[].prerequisite` | Add a short label next to the chapter and page counts. |
| `books[].appendixParts` | Exclude the specified part numbers from the chapter count. For example, use `[8]` for an appendix in part eight. |

Add more items to `books` for a series. Each card uses its own manifest and Markdown source.
The default count excludes the introduction. Persian books use Persian labels and digits. Other books use English labels.
Press checks the PDF size, hash and page count against the selected output.
The manifest supplies the chapter list and metadata. Use the manifest from the same build.
The browser renders local artwork with bundled fonts. The four image links wrap into one column on narrow screens.
The details section retains text links if the images do not load.

## Switch to a verified public release

By default, the PDF button links to the status of the corresponding volume in the README.
After publication, download the exact asset from its versioned public URL.
Compare its SHA-256 digest with the selected local PDF.
Only after a match, add the following fields to that book's object. Replace the placeholders with the actual URL and digest.

```json
{
  "release": {
    "verified": true,
    "url": "https://github.com/OWNER/REPO/releases/download/v1.2.3/guide.pdf",
    "sha256": "SHA256_OF_DOWNLOADED_PDF"
  }
}
```

Press checks your confirmation against the repository, release tag, file name and SHA-256 in the manifest.
It cannot check remote availability offline. A branch or a moving `latest` URL does not qualify.
After the update, the button and the text link use the verified URL. The button shows the size of the file.

## Programmatic use

```js
import { runShowcase } from 'readme-press';

const result = await runShowcase({ configFile: 'showcase.json', write: false });
console.log(result.markdown);
```

The result includes the proposed `markdown`, the target `readme` path, absolute `assets` paths, `changed` and `written`.
A second run with the same files, fonts and renderer leaves identical images and the README intact.
