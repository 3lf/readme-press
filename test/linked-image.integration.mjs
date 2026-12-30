import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import { runBuild } from '../src/build.mjs';

// At 72 dpi, each pixel spans one PDF point. Only the test image is magenta.
async function printedBounds(pdf, page) {
  const png = execFileSync('pdftoppm', ['-r', '72', '-f', String(page), '-singlefile', '-png', pdf]);
  const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
  let left = info.width, top = info.height, right = 0, bottom = 0;
  for (let i = 0; i < data.length; i += info.channels) {
    if (data[i] < 200 || data[i + 1] > 50 || data[i + 2] < 100) continue;
    const pixel = i / info.channels;
    const x = pixel % info.width, y = Math.floor(pixel / info.width);
    left = Math.min(x, left);
    top = Math.min(y, top);
    right = Math.max(x, right);
    bottom = Math.max(y, bottom);
  }
  return { left, top, width: right - left + 1, height: bottom - top + 1 };
}

test('links with text keep wide and tall images inside the PDF column', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'press-linked-image-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const configFile = join(folder, 'book.mjs');
  const config = {
    source: ['wide.md', 'tall.md'],
    metadata: { title: 'Linked images', author: 'Lee', edition: '1', language: 'en' },
    repository: { url: 'https://example.org/project' },
    images: { classRules: [{ endsWith: 'tall.png', className: 'portrait' }] },
  };
  writeFileSync(configFile, `export default ${JSON.stringify(config)};`);
  for (const [name, width, height] of [['wide', 900, 540], ['tall', 450, 1350]]) {
    await sharp({ create: { width, height, channels: 3, background: '#ff0099' } })
      .png().toFile(join(folder, `${name}.png`));
    writeFileSync(join(folder, `${name}.md`),
      `# ${name}\n\n[See ![chart](${name}.png) here](https://example.org/${name})`);
  }

  const { outputs } = await runBuild({ configFile, quality: 'all' });
  const dist = join(folder, 'dist');
  for (const output of [outputs.normal, outputs.high]) {
    const { blocks, links } = JSON.parse(readFileSync(join(dist, output.sourceMap.file), 'utf8'));
    const html = readFileSync(join(dist, output.html), 'utf8');
    const classes = Array.from(html.matchAll(/<img [^>]*class="([^"]+)"/gu), (m) => m[1].split(/\s+/u));
    assert.ok(classes.some((names) => ['diagram', 'diagram--tall', 'portrait'].every((name) => names.includes(name))));
    for (const file of config.source) {
      const box = (kind) => blocks.find((b) => b.file === file && b.kind === kind).boxes[0];
      const column = box('paragraph');
      const image = box('image');
      const printed = await printedBounds(join(dist, output.pdf), image.page);
      assert.ok(printed.left >= column.x - 2);
      assert.ok(printed.left + printed.width <= column.x + column.width + 2);
      assert.ok(Math.abs(printed.width - image.width) < 2 && Math.abs(printed.height - image.height) < 2);
      if (file === 'wide.md') {
        assert.ok(Math.abs(printed.width - column.width) < 2);
        assert.ok(Math.abs(printed.height - printed.width * 540 / 900) < 2);
      } else {
        assert.ok(Math.abs(printed.height - 142 * 72 / 25.4) < 2);
        assert.ok(Math.abs(printed.width - printed.height / 3) < 2);
      }
      const targets = links.filter((link) => link.file === file);
      assert.equal(new Set(targets.map((link) => link.anchor)).size, 1);
      assert.ok(targets.some((link) => link.uri === `https://example.org/${file.slice(0, -3)}` &&
        link.page === image.page && Math.abs(link.x - printed.left) < 2 && Math.abs(link.y - printed.top) < 2 &&
        Math.abs(link.width - printed.width) < 2 && Math.abs(link.height - printed.height) < 2));
    }
  }
});
