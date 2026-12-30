import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import puppeteer from 'puppeteer';
import { runBuild } from '../src/build.mjs';
import { prepareLayout } from '../src/hooks.mjs';
import { runQa } from '../src/qa.mjs';

const config = {
  metadata: { title: 'Hooks', author: 'Author', edition: 'First', language: 'en', direction: 'ltr' },
  repository: { url: 'https://example.org', qr: { dark: '#151515', light: '#ffffff' } },
  recompress: true,
  structure: {
    introHeading: 'Introduction', githubTocHeading: 'Contents',
    parts: [{ title: 'Part', startHeading: 'First chapter' }],
  },
  cover: { enabled: false },
  renderTimeoutMs: 60_000,
};

function writeConfig(root, name, hooks) {
  const configFile = join(root, `${name}.mjs`);
  writeFileSync(configFile, `export default { ...${JSON.stringify(config)}, hooks: { ${hooks} } };`);
  return configFile;
}

test('each run owns its page and document, and a failed hook leaves prior artifacts intact', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'press-hooks-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const output = (name) => readFileSync(join(root, 'dist', name));
  writeFileSync(join(root, 'README.md'), '# Introduction\n\nShort introduction.\n\n# Contents\n\n# First chapter\n\nOriginal text.');
  writeFileSync(join(root, 'palette.txt'), 'orange');
  const styled = writeConfig(root, 'styled', `
    inputs: ['palette.txt'],
    async beforeLayout({ page, quality }) {
      await page.evaluate((label) => {
        document.querySelector('.chapter-body p').textContent = 'Custom text ' + label;
        window.testHook = 'first page';
      }, quality);
    },
    async beforeViewer({ page }) {
      await page.evaluateOnNewDocument(() => { window.testHook = 'second page'; });
    },
    async afterLayout({ page }) {
      const state = await page.evaluate(() => [
        window.testHook,
        document.querySelectorAll('[data-vivliostyle-page-container]').length,
      ]);
      if (state[0] !== 'second page' || !state[1]) throw new Error('Wrong layout step.');
    },
    bookmarkTitle({ title }) { return 'Guide ' + title; },
    beforePdfSave({ document }) { document.setSubject('Edition A'); },
    afterBuild({ manifest }) {
      if (!manifest.outputs.normal.sha256) throw new Error('No PDF.');
      manifest.outputs.normal.bytes = -1;
    },
  `);
  const plain = writeConfig(root, 'plain', `
    beforeLayout({ html }) { return html.replace('Original text', 'Edition B'); },
    async afterLayout({ page }) {
      if (await page.evaluate(() => window.testHook)) throw new Error('Unexpected viewer state.');
    },
  `);
  const build = async (configFile) => {
    const result = await runBuild({ configFile });
    const file = result.outputs.normal;
    const bytes = output(file.pdf);
    assert.equal(file.bytes, bytes.byteLength);
    const info = execFileSync('pdfinfo', [join(root, 'dist', file.pdf)], { encoding: 'utf8' });
    const subject = info.match(/^Subject:\s+(.+)$/mu)?.[1];
    return { subject, html: output(file.html).toString(), count: file.pageCount };
  };
  const first = await build(styled);
  assert.match(output('assets/repository-qr.svg').toString(), /#151515/u);
  const outlines = execFileSync('qpdf', ['--json', '--json-key=outlines', join(root, 'dist/book.pdf')]);
  assert.match(JSON.parse(outlines).outlines[0].title, /^Guide /u);
  assert.equal(first.subject, 'Edition A');
  assert.match(first.html, /Custom text normal/u);
  const second = await build(plain);
  assert.notEqual(second.subject, 'Edition A');
  assert.match(second.html, /Edition B/u);
  assert.doesNotMatch(second.html, /Custom text/u);
  assert.deepEqual(await build(styled), first);
  await runQa({ configFile: styled });
  writeFileSync(join(root, 'palette.txt'), 'blue');
  await assert.rejects(runQa({ configFile: styled }), /stale build/iu);
  const lastManifest = output('manifest.json');
  const lastPdf = output('book.pdf');
  for (const [name, hooks, message] of [
    ['invalid', 'beforeLayout() { return true; }', /beforeLayout/u],
    ['fail', 'afterBuild() { throw new Error("Stop publication"); }', /Stop publication/u],
    ['network', 'beforeLayout({ html }) { return html.replace("</body>", "<img src=\\"https://example.org/dead.png\\"></body>"); }',
      /blocked|browser error/iu],
  ]) {
    await assert.rejects(build(writeConfig(root, name, hooks)), message);
    assert.deepEqual(output('manifest.json'), lastManifest);
    assert.deepEqual(output('book.pdf'), lastPdf);
  }
});

test('beforeLayout waits for the fonts in use and respects the render timeout', { timeout: 30_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'press-fonts-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const htmlPath = join(root, 'book.html');
  const font = readFileSync(new URL('../themes/lapis-rtl/fonts/JetBrainsMono-Regular.woff2', import.meta.url));
  const requests = [];
  const server = createServer(({ url }, response) => {
    if (url.endsWith('.woff2')) {
      requests.push(url);
      // Keep the stalled font pending until the renderer closes the page.
      if (url === '/slow.woff2') setTimeout(() => response.end(font), 350);
      return;
    }
    if (!['/slow', '/stall'].includes(url)) return response.writeHead(404).end();
    response.writeHead(200, { 'Content-Type': 'text/html' }).end(`
      <style>
        @font-face { font-family: Book; src: url(${url}.woff2); }
        @font-face { font-family: Unused; src: url(/unused.woff2); }
      </style>
      <body onload="document.body.style.fontFamily = 'Book'">Measure this line.</body>`);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); server.closeAllConnections(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await puppeteer.launch({ args: process.env.CI ? ['--no-sandbox'] : [] });
  t.after(() => browser.close());
  const run = (path, timeout, beforeLayout) => prepareLayout({
    browser, base, sourceUrl: base + path, htmlPath, timeout, hooks: { beforeLayout },
  });
  let ready;
  await run('/slow', 10_000, async ({ page }) => {
    ready = await page.evaluate(() => document.fonts.check('16px Book'));
    return 'First layout';
  });
  assert.equal(ready, true);
  await assert.rejects(run('/stall', 2_000, () => 'Premature layout'), { name: 'TimeoutError' });
  assert.deepEqual(requests, ['/slow.woff2', '/stall.woff2']);
  assert.equal(readFileSync(htmlPath, 'utf8'), 'First layout');
});
