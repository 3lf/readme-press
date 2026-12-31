# Read a book on a small screen

The EPUB command uses the Markdown sources of your PDF project.
It creates a separate, reflowable EPUB 3 file. Keep your online edition in the README.
You can use this command without a PDF, a website, or a print stylesheet in the EPUB.

## Export the book

Run these commands from your project directory. Give each build a new output name.
The CLI writes a JSON receipt to standard output.

```sh
npx readme-press epub --config readme-press.config.mjs --out reader.epub
npx readme-press epub --out reader-fonts.epub --cover images/cover.webp --fonts
```

The default config is `readme-press.config.mjs`. The output path is relative to the current directory.
The cover path is relative to the config and must stay in the project.
Use a static PNG, JPEG, WebP, GIF or SVG. The exporter embeds PNG or JPEG pixels.
The cover image is optional. Each book includes a title page and a table of contents.
The optional font profile adds Vazirmatn, Estedad and JetBrains Mono with their licenses.
Readers can override the fonts.

- Use `metadata.language`, `metadata.direction` and `metadata.numerals` in the book config.
- Keep images local. The exporter rejects remote image sources even when the PDF permits them.
- Use a trusted config. A JavaScript config runs with the permissions of your account.
- Print hooks and PDF cover templates do not run for EPUB.
- The exporter adds no text to the cover image. Use an image that already shows the title and the author.
- Keep the text of your links and images meaningful. Decorative images can use empty alternative text.
- A picture with a `width` and with a `height` of not more than 16 keeps this size. Use it for the bars of a chart in a table.
- A higher picture with a `width` of not more than 64 is an icon. All icons have the same size.
  With `align="right"` or `align="left"`, the text starts beside the icon.
- The exporter keeps the original code indentation. Long lines can wrap on screen.
- In a Persian book, a block without a programming language can hold a prompt or a message. It has the font of the text.
  If such a block shows program output with Persian words, put it in `<div dir="ltr">`. Then its columns run from left to right.
- In a block without a programming language, three or more rows with wide spaces are a text table.
  If its rows do not fit on a narrow page, it gets a smaller font, but not below 9px at the default text size.
  A longer table keeps the normal size, and its rows wrap. Program code and Persian text do not change.

## Choose the format of equations

Set `math: true` in your config for Markdown equations.
The default `--math mathml` writes MathML. It needs no browser for plain prose, code and math.
For a reader without MathML support, export a second file.

```sh
npx readme-press epub --math image --out reader-images.epub
```

The image option uses the local KaTeX fonts and Chromium.
Each picture has its source expression as alternative text.
Add an explanation in the text for readers who cannot interpret the notation.
Mermaid diagrams also require Chromium. The EPUB does not run scripts.

With MathML, a wide formula wraps on a narrow page.
The exporter cuts it between two formulas, or before a relation, a sum or a product.
Each part is a complete MathML element, and the parts keep their order.
Fractions, roots and brackets with a flexible height stay whole.
If a part is still too wide, a reader with CSS container queries makes the formula smaller.
A formula never needs a sideways scroll. Some readers hide a block that scrolls in page mode.

A table does not scroll sideways, so its rows can continue on the next page.
Each column is as wide as its longest word or number. If the table does not fit, it gets a smaller font.
Below 60% of the normal font size, words can break. Very long words, for example file names, can always break.

## Link to the pages of a PDF edition

Enable `sourceMap` in the config. Use the same source revision, metadata and release version for both commands.

```sh
npx readme-press build --quality normal --release-version v1.0.0
npx readme-press epub --manifest dist/manifest.json --quality normal --release-version v1.0.0 --out guide-v1.epub
```

The exporter checks the PDF file, map, chapter blocks and revision.
If an older map lacks the cover count, rebuild the PDF and map before you request page links.
The PDF supplies the reference page labels. A cover does not shift the printed numbers.
Only visible blocks can start a page in the EPUB page list.
The exporter omits ambiguous breaks inside long blocks. Check the warnings in the receipt.
Generated front matter can have no corresponding source block.
Some readers show only the chapter list.

Use `--commit` with a full commit ID for an archive without Git metadata.
For reproducible timestamps, set `SOURCE_DATE_EPOCH` to the revision time in seconds.
Otherwise the exporter uses the latest source modification time.
The receipt has the file name, SHA-256, revision, size and chapter count.
The `pages` field counts mapped positions, not screens.

## Check a publication

Check the file with [EPUBCheck](https://www.w3.org/publishing/epubcheck/) and [Ace](https://daisy.github.io/ace/).
Read the book offline in your target apps. Check both light and dark modes.
Double the font size. Check long equations, wide tables, code indentation, footnote returns and links across chapters.
Automated checks cannot establish accessibility or correct presentation on all devices.
