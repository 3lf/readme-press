# Give a book a custom layout

Start with a theme stylesheet. Use hooks if the design needs the browser or the PDF document.
You can add a chapter label, for example, or put an edition number in the PDF properties.
The hooks do not change your Markdown files.

Only use a JavaScript config that you trust. A config runs in Node.js with the permissions of your account.
Markdown cannot enable a hook. The HTML and network policies still apply to the book.
Those policies do not restrict the code in a trusted config.

## Start with the sample

Add this property to the object in [the starter config](../examples/starter/readme-press.config.mjs).

```js
hooks: {
  async beforeLayout({ page, quality }) {
    await page.evaluate((edition) => {
      for (const heading of document.querySelectorAll('.chapter-opener h1')) {
        heading.style.color = edition === 'print' ? '#111111' : '#903400';
      }
    }, quality);
  },
  beforePdfSave({ document }) {
    document.setKeywords(['guide', 'examples']);
  },
  afterBuild({ manifest }) {
    for (const file of Object.values(manifest.outputs)) {
      console.log(file.pdf, file.pageCount, file.bytes);
    }
  },
},
```

Run the usual build and QA commands. Remove the property to restore the default layout.

## Order of operations

Each edition has its own hooks. Each callback can return a promise.
They get the edition (`quality`), a temporary folder (`outputDir`) and the optional `releaseVersion`.

| Step | Additional values | What you can change |
| --- | --- | --- |
| `beforeLayout` | `html`, `page` | Edit the source document in a separate browser tab. Return nothing to keep the DOM, or return a complete HTML string. |
| `beforeViewer` | `page` | Set up the new viewer tab before navigation. Use `page.evaluateOnNewDocument` for a script that must run at startup. |
| `afterLayout` | `page` | Read the pages after pagination. Add headers or footers that do not change the flow of the text. |
| `bookmarkTitle` | `title`, `slug` | Return a nonempty title for each outline entry. The destination stays the same. |
| `beforePdfSave` | `document` | Edit the pdf-lib document after the cover, bookmarks and footer. Keep the page order and count. |
| `afterBuild` | `manifest`, `outputDir` only | Inspect the staged files once before publication. The manifest is a copy. Do not edit the files. |

The tab for `beforeLayout` uses only local assets from the renderer. The viewer follows the configured network policy.
Neither tab persists between editions. Keep your callbacks free of global state.
Use `page.evaluate(fn, data)` to pass data to the browser. The browser cannot access variables from the Node.js closure.

To stop the build, throw an error from a hook. No staged file replaces a previous output after a hook error.
The error includes the hook name and, where applicable, the edition.
The renderer captures page coordinates after `afterLayout`. Avoid changes to the number or order of pages after this point.

For a different QR palette, set `repository.qr` to `{ dark: '#151515', light: '#ffffff' }`.
Use two six-digit hex colors with high contrast. Test the printed QR code before publication.
To recompress PDF streams without a change in image quality, set the top-level `recompress` option to `true`.
This uses qpdf during linearization and can increase the build time.

## Track the files that affect the design

The render fingerprint includes the config file when you use hooks.
List any additional files that your hooks read under `hooks.inputs`.
Use paths relative to the config file and keep them within the project root.
For example, use `inputs: ['design.mjs', 'assets/palette.json']` inside `hooks`.
QA detects changes to these files after a build.

Use fixed data for your design. The fingerprint cannot detect undeclared external state such as a clock or an environment variable.
To give a large book more time, set the top-level `renderTimeoutMs` to a positive integer such as `900000`.
This controls browser operations and the protocol timeout. It does not impose a time limit on arbitrary JavaScript in your hooks.
