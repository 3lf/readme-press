import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { loadConfig } from '../src/config.mjs';
import { readSources, sourcesFromToc } from '../src/sources.mjs';
import { transformReadme } from '../src/transform.mjs';

async function setup(t, input, config = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'rp-source-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const put = (file, content) => {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), content);
  };
  for (const [file, text] of Object.entries(input)) put(file, text);
  const settings = {
    source: Object.keys(input),
    metadata: { title: 'Manual', author: 'A', edition: '1', language: 'en' },
    repository: { url: 'https://example.com/project' },
    ...config,
  };
  put('config.mjs', `export default ${JSON.stringify(settings)};`);
  const book = await loadConfig(join(dir, 'config.mjs'));
  return {
    dir, put, book,
    run() {
      const sources = readSources(book);
      return transformReadme(sources.markdown, book, { sources });
    },
  };
}

test('a collection resolves same-name images, aliases and definitions against each source', async (t) => {
  const { run, put } = await setup(t, {
    'ten/README.md': '# Ten\n\n[Read][more]\n\n![A](./chart.png)\n\n## Quiz\n\n## Quiz\n\n[more]: ../two/README.md#answer\n',
    'two/README.md': '# Two\n\n<a id="solution"></a>\n<a id="answer"></a>\n\n## Quiz\n\n[Read][more]\n\n![B](chart.png)\n\n[more]: ../ten/README.md#quiz-1\n',
  });
  put('ten/chart.png', 'first image');
  put('two/chart.png', 'second image');
  const { chapters, images, blocks, expectedLinks } = await run();
  assert.deepEqual(chapters.map((c) => c.title), ['Ten', 'Two']);
  assert.equal(images.size, 2);
  const [a, b] = [...images.values()];
  assert.ok(chapters[0].html.includes(a.normalUrl));
  assert.ok(chapters[1].html.includes(b.normalUrl));
  assert.notEqual(chapters[0].subheadings[0].slug, chapters[1].subheadings[0].slug);
  assert.equal(expectedLinks[0].target, '#' + chapters[1].subheadings[0].slug);
  assert.equal(expectedLinks[1].target, '#' + chapters[0].subheadings[1].slug);
  assert.deepEqual(blocks.filter((b) => b.kind === 'image').map((b) => [b.file, b.line]), [
    ['ten/README.md', 5], ['two/README.md', 10],
  ]);
});

test('web navigation can link to a generated contents page and code keeps literal markers', async (t) => {
  const { run } = await setup(t, {
    'index.md': '# Intro\n\n# Contents\n\n- [One](one.md)\n',
    'one.md': '<!-- web-only:start -->\n\n[hide](#missing)\n\n<!-- web-only:end -->\n\n# One\n\n[Contents](index.md#contents)\n\n```text\n<!-- web-only:start -->\n```',
  }, { structure: { introHeading: 'Intro', githubTocHeading: 'Contents', parts: [{ title: 'Part', startHeading: 'One' }] } });
  const { chapters, blocks, expectedLinks } = await run();
  assert.equal(chapters.length, 2);
  assert.match(chapters[1].html, /web-only:start/u);
  assert.doesNotMatch(chapters[1].html, /#missing/u);
  assert.equal(expectedLinks[0].target, '#rp-contents');
  assert.equal(blocks.find((b) => b.kind === 'code').line, 11);
});

test('duplicate targets, absent headings and unclosed regions fail with a source path', async (t) => {
  const { run, put } = await setup(t, { 'book.md': '# Title\n\n[Lost](#absent)' });
  await assert.rejects(run(), /book.md:3.*absent/u);
  put('book.md', '# Title\n\n<a id="title"></a>\n\n## Next');
  await assert.rejects(run(), /book.md:5.*Duplicate anchor/u);
  put('book.md', '# Title\n\n<!-- web-only:start -->\n');
  await assert.rejects(run(), /book.md.*web-only:end/u);
  put('book.md', 'Missing heading.');
  await assert.rejects(run(), /book.md.*level-one/u);
});

test('two source paths may not use the same file or escape through a symbolic link', async (t) => {
  const { dir, book, put, run } = await setup(t, { 'first.md': '# First', 'second.md': '# Second' });
  rmSync(join(dir, 'second.md'));
  symlinkSync('first.md', join(dir, 'second.md'));
  assert.throws(() => readSources(book), /Duplicate source/u);
  rmSync(join(dir, 'second.md'));
  symlinkSync(import.meta.filename, join(dir, 'second.md'));
  assert.throws(() => readSources(book), /project root/u);
  rmSync(join(dir, 'second.md'));
  put('second.md', '# Second\n\n![chart](../escape.png)');
  await assert.rejects(run(), /escapes the project root/u);
});

test('multi-file support does not require maps or change the caller Markdown', async (t) => {
  const { run } = await setup(t, {
    'README.md': '# First\n\n[Second](next.md#title)',
    'next.md': '# Title',
  }, { sourceMap: false });
  const { chapters, blocks } = await run();
  assert.equal(blocks, undefined);
  assert.ok(chapters[0].html.includes(`href="#${chapters[1].slug}"`));
  assert.ok(!chapters[0].html.includes('data-rp-block'));
});

test('the explicit README list keeps order, deduplicates files and checks containment', async (t) => {
  const { dir, put } = await setup(t, { 'ten.md': '# Ten', 'two.md': '# Two' });
  const toc = join(dir, 'chapters.md');
  put('chapters.md', [
    '[Ignore this prose](x.md)', '', '- [Ten][ten]', '  - [Two](two.md#first)',
    '- [Two again](two.md)', '- [External](https://example.org/x.md)', '', '[ten]: ten.md',
  ].join('\n'));
  assert.deepEqual(sourcesFromToc(toc), ['ten.md', 'two.md']);
  put('chapters.md', '- [No](missing.md)');
  assert.throws(() => sourcesFromToc(toc), /Missing chapter/u);
  put('chapters.md', '- [No](../outside.md)');
  assert.throws(() => sourcesFromToc(toc), /escapes the project root/u);
});
