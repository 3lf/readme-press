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

test('a hidden heading reserves its GitHub fragment without a printed target', async (t) => {
  const { run, put } = await setup(t, {
    'a.md': '# See also\n\n[Read](b.md#intro-1)',
    'b.md': '# Title\n\n<!-- web-only:start -->\n\n## Intro\n\n<!-- web-only:end -->\n\n## Intro',
  });
  const { chapters, expectedLinks } = await run();
  const [intro] = chapters[1].subheadings;
  assert.match(intro.slug, /-intro-1$/u);
  assert.equal(expectedLinks[0].target, '#' + intro.slug);
  put('a.md', '# See also\n\n[Read](b.md#intro)');
  await assert.rejects(run(), /a.md:3: No printed target for b.md#intro/u);
});

test('literal and generated heading suffixes reserve their final names in source order', async (t) => {
  const { run, put } = await setup(t, {
    'a.md': '# Links\n\n[One](b.md#intro-1) [Two](b.md#intro-2) [Three](b.md#intro-2-1)',
    'b.md': [
      '# Title', '', '<!-- web-only:start -->', '', '## Intro', '', '<!-- web-only:end -->', '',
      '## Intro 1', '', '## Intro', '', '## Intro 2',
    ].join('\n'),
  });
  const { chapters, expectedLinks } = await run();
  const headings = chapters[1].subheadings.map((heading) => heading.slug);
  assert.deepEqual(headings.map((slug) => slug.slice(slug.indexOf('intro'))), ['intro-1', 'intro-2', 'intro-2-1']);
  assert.deepEqual(expectedLinks.map((link) => link.target), headings.map((slug) => '#' + slug));
  put('a.md', '# Links\n\n[Hidden](b.md#intro)');
  await assert.rejects(run(), /No printed target for b.md#intro/u);
});

test('a linked image has one source occurrence and keeps its title and variants', async (t) => {
  const { run, put } = await setup(t, {
    'a.md': '# One\n\n[![Diagram](plot.png)](b.md "Read more")',
    'b.md': '# Two',
  });
  put('plot.png', 'test image');
  const { chapters, expectedLinks } = await run();
  assert.deepEqual(expectedLinks, [{ target: '#' + chapters[1].slug, file: 'a.md', line: 3 }]);
  const { normal, high } = chapters[0].htmlByQuality;
  assert.match(normal, /<figure [^>]*><a [^>]*title="Read more"[^>]*><img [^>]*\.jpg"[^>]*><\/a><\/figure>/u);
  assert.match(high, /<img [^>]*\.png"/u);
});

test('two chapters can reuse a footnote label and link back to each reference', async (t) => {
  const { run } = await setup(t, {
    'one.md': '# One\n\nA[^آزمون] and B[^آزمون].\n\n[^آزمون]: First.',
    'two.md': '# Two\n\nC[^آزمون].\n\n[^آزمون]: Second.',
  });
  const { chapters, expectedLinks } = await run();
  const seen = new Set();
  for (const [i, file] of ['one.md', 'two.md'].entries()) {
    const ids = [...chapters[i].html.matchAll(/ id="([^"]+)"/gu)].map((m) => m[1]);
    for (const id of ids) {
      assert.ok(!seen.has(id), id);
      seen.add(id);
    }
    const targets = expectedLinks.filter((link) => link.file === file).map((link) => link.target.slice(1));
    const references = [...chapters[i].html.matchAll(/<a [^>]*id="([^"]+)"[^>]*data-footnote-ref/gu)].map((m) => m[1]);
    const note = chapters[i].html.match(/<li id="([^"]+)"/u)[1];
    assert.equal(references.length, i === 0 ? 2 : 1);
    assert.deepEqual(targets, [...references.map(() => note), ...references]);
  }
});

test('ordinary heading links do not select footnote definitions or return anchors', async (t) => {
  const { run, put } = await setup(t, {
    'one.md': [
      '# One', '', '[Topic](#user-content-fn-1) [Back](#user-content-fnref-1) A[^1].', '',
      '## User content fn 1', '', '<a id="user-content-fnref-1"></a>', '', '## Return topic', '', '[^1]: Note.',
    ].join('\n'),
  });
  const { chapters: [chapter], expectedLinks } = await run();
  const [topic, back, note, reference] = expectedLinks;
  assert.equal(topic.target, '#' + chapter.subheadings[0].slug);
  assert.equal(back.target, '#' + chapter.subheadings[1].slug);
  assert.equal(note.target, '#' + chapter.html.match(/<li id="([^"]+)"/u)[1]);
  assert.equal(reference.target, '#' + chapter.html.match(/<a [^>]*id="([^"]+)"[^>]*data-footnote-ref/u)[1]);
  put('one.md', '# One\n\n[Missing](#user-content-fn-1) A[^1].\n\n[^1]: Note.');
  await assert.rejects(run(), /No printed target for #user-content-fn-1/u);
});

test('a numbered footnote label cannot overwrite the second reference to a shorter label', async (t) => {
  const { run } = await setup(t, {
    'one.md': '# One\n\nA[^x] B[^x] C[^x-2]\n\n[^x]: First.\n\n[^x-2]: Second.',
  });
  const { chapters: [chapter], expectedLinks } = await run();
  const refs = [...chapter.html.matchAll(/<a [^>]*id="([^"]+)"[^>]*data-footnote-ref/gu)].map((m) => m[1]);
  const notes = [...chapter.html.matchAll(/<li id="([^"]+)"/gu)].map((m) => m[1]);
  assert.equal(new Set([...refs, ...notes]).size, 5);
  assert.deepEqual(expectedLinks.map((link) => link.target.slice(1)), [notes[0], notes[0], notes[1], ...refs]);
});

for (const rawHtml of ['trusted', 'safe']) {
  test(`${rawHtml} HTML lists keep their IDs separate from generated footnotes`, async (t) => {
    const prefix = rawHtml === 'trusted' ? 'user-content-' : '';
    const manual = `<ol><li id="${prefix}fn-1">Manual</li></ol>`;
    const section = rawHtml === 'trusted' ? `<section data-footnotes>${manual}</section>` : manual;
    const { run, put } = await setup(t, { 'one.md': '# One' }, { security: { rawHtml, diagnostics: 'warn' } });
    for (const before of [true, false]) {
      const source = ['A[^x] B[^x] C[^y].', '[^x]: First note.', '[^y]: Second note.'];
      source.splice(before ? 0 : source.length, 0, section);
      put('one.md', ['# One', ...source].join('\n\n'));
      const { chapters: [{ html }], expectedLinks } = await run();
      assert.match(html, /<li id="user-content-fn-1">/u);
      const refs = [...html.matchAll(/<a [^>]*id="([^"]+)"[^>]*data-footnote-ref/gu)].map((m) => m[1]);
      const notes = [...html.matchAll(/<li id="([^"]+)">\s*<p [^>]*><bdi [^>]*>([^<]+)<\/bdi>/gu)];
      assert.deepEqual(notes.map((match) => match[2]), ['First note.', 'Second note.']);
      const [first, second] = notes.map((match) => match[1]);
      assert.equal(new Set([...refs, first, second]).size, 5);
      assert.deepEqual(expectedLinks.map((link) => link.target.slice(1)), [first, first, second, ...refs]);
    }
  });
}

test('a single-file book keeps the original heading IDs when a footnote requests the same names', async (t) => {
  const { run } = await setup(t, {
    'one.md': [
      '# Hello', '', '# Index', '', '# One', '', '[Topic](#rp-footnotes-2-1) A[^1].', '',
      '## RP footnotes 2', '', '## RP footnotes 2 1', '', '## RP footnotes 2 1 note', '', '[^1]: Note.',
    ].join('\n'),
  }, {
    source: 'one.md', sourceMap: true,
    structure: { introHeading: 'Hello', githubTocHeading: 'Index', parts: [{ title: 'Book', startHeading: 'One' }] },
  });
  const { chapters, expectedLinks } = await run();
  const ids = [...chapters[1].html.matchAll(/ id="([^"]+)"/gu)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(expectedLinks[0].target, '#rp-footnotes-2-1');
  for (const link of expectedLinks) assert.ok(ids.includes(link.target.slice(1)));
});

test('web fragments include the skipped contents and retain joiners independently of the PDF IDs', async (t) => {
  const markdown = [
    '# Hello', '', 'Intro.', '', '# Contents', '', '# One', '', '## Contents', '',
    '<a id="old"></a>', '', '## Icons 🅰️‍🅱️',
  ].join('\n');
  const structure = { introHeading: 'Hello', githubTocHeading: 'Contents', parts: [{ title: 'Book', startHeading: 'One' }] };
  for (const source of ['a.md', ['a.md']]) {
    const { run } = await setup(t, { 'a.md': markdown }, { source, structure, sourceMap: true });
    const { blocks } = await run();
    const headings = blocks.filter((item) => item.kind === 'heading');
    const visible = headings.find((item) => item.line === 9);
    assert.deepEqual(visible.anchors, ['contents-1']);
    assert.deepEqual(headings.find((item) => item.line === 13).anchors, ['old', 'icons-🅰️‍🅱️']);
    assert.ok(!headings.some((item) => item.anchors.includes('contents')));
    if (typeof source === 'string') assert.equal(visible.section, 'contents');
  }
});

test('the web index reserves HTML headings and a printed alias survives hidden navigation', async (t) => {
  const { run, put, book } = await setup(t, { 'part.md': [
    '# One', '', '<!-- web-only:start -->', '', '<h2>Contents</h2>', '', '<!-- web-only:end -->', '',
    '## Contents', '', '[Read](#contents-1)',
  ].join('\n') });
  const { blocks, expectedLinks } = await run();
  const contents = blocks.find((block) => block.line === 9);
  assert.deepEqual(contents.anchors, ['contents-1']);
  assert.equal(expectedLinks[0].target, '#' + contents.section);
  book.sourceMap = false;
  assert.ok((await run()).chapters[0].html.includes(`href="#${contents.section}"`));
  book.sourceMap = true;
  put('part.md', [
    '# One', '', '<a id="stable"></a>', '', '<!-- web-only:start -->', '',
    '[Navigation](#one)', '', '<!-- web-only:end -->', '', '## Intro', '', '[Read](#stable)',
  ].join('\n'));
  const result = await run();
  const intro = result.blocks.find((block) => block.line === 11);
  assert.deepEqual(intro.anchors, ['stable', 'intro']);
  assert.equal(result.expectedLinks[0].target, '#' + intro.section);
  put('part.md', [
    '# One', '', '<!-- web-only:start -->', '', '<a id="hidden"></a>', '',
    '<!-- web-only:end -->', '', '## Intro',
  ].join('\n'));
  const visible = (await run()).blocks.find((block) => block.line === 9);
  assert.deepEqual(visible.anchors, ['intro']);
});

test('only mapped links inherit the repository protocol for sources in both modes', async (t) => {
  const text = '# Hello\n\n# Index\n\n# One\n\n[More](//example.org/x)';
  const structure = { introHeading: 'Hello', githubTocHeading: 'Index', parts: [{ title: 'Book', startHeading: 'One' }] };
  for (const source of ['a.md', ['a.md']]) {
    const { run, book } = await setup(t, { 'a.md': text }, {
      source, structure, sourceMap: true, repository: { url: 'http://example.org/book' },
    });
    assert.equal((await run()).expectedLinks[0].target, 'http://example.org/x');
    book.sourceMap = false;
    assert.match((await run()).chapters[1].html, /href="\/\/example.org\/x"/u);
  }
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

test('repository links keep nested folders without widening access to local files', async (t) => {
  const { dir, put } = await setup(t, { 'README.md': '# Root\n\n[File](book.yml)' });
  const folder = 'examples/starter';
  put('book.yml', 'root');
  put(folder + '/book.yml', 'nested');
  put(folder + '/README.md', [
    '# Starter', '', '[File](book.yml)', '', '<!-- src: sum.py -->', '```python', 'print(42)', '```',
  ].join('\n'));
  put(folder + '/sum.py', 'print(42)\n');
  const base = 'https://example.org/repo';
  const settings = {
    source: ['README.md'], metadata: { title: 'Manual', author: 'A', edition: '1' },
    repository: { url: base },
  };
  const render = async (root, extra) => {
    const entry = extra?.projectRoot ? 'archive.mjs' : 'entry.mjs';
    put(root + '/' + entry, 'export default ' + JSON.stringify({ ...settings, ...extra }));
    const config = await loadConfig(join(dir, root, entry));
    const sources = readSources(config);
    return transformReadme(sources.markdown, config, { sources, releaseVersion: 'v0.4.0' });
  };
  const examples = { root: '.', ref: 'a'.repeat(40) };
  const checkNested = (result) => assert.deepEqual(result.expectedLinks.map((link) => link.target), [
    base + '/blob/v0.4.0/examples/starter/book.yml',
    base + '/blob/' + examples.ref + '/examples/starter/sum.py#L1-L1',
  ]);
  // A source archive defines its root explicitly.
  checkNested(await render(folder, { examples, projectRoot: '../..' }));
  mkdirSync(join(dir, '.git'));
  checkNested(await render(folder, { examples }));
  assert.equal((await render('.')).expectedLinks[0].target, base + '/blob/v0.4.0/book.yml');
  put(folder + '/README.md', '# Starter\n\n[Outside](../../book.yml)');
  await assert.rejects(render(folder), /escapes the project root/u);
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

test('nested headings reserve their names and resolve across files in document order', async (t) => {
  const { run } = await setup(t, {
    'a.md': '# One\n\n[Quote](b.md#section) [List](b.md#section-1) [Last](b.md#section-2)',
    'b.md': '# Two\n\n> ## Section\n\n- ## Section\n\n## Section',
  });
  const { blocks, expectedLinks } = await run();
  const names = blocks.filter((b) => b.file === 'b.md' && b.line > 1 && b.kind === 'heading');
  assert.deepEqual(names.map((b) => b.line), [3, 5, 7]);
  assert.deepEqual(expectedLinks.map((link) => link.target), names.map((b) => '#' + b.section));
  assert.equal(new Set(names.map((b) => b.section)).size, 3);
});

test('a mapped single file uses source-relative paths and preserves print IDs for duplicate web headings', async (t) => {
  const { book, put } = await setup(t, {
    'manual/chapter.md': '# Intro\n\n# Quiz\n\n# One\n\n[File](book.yml) [First](#quiz-1) [Last](#quiz-2)\n\n## Quiz\n\n## Quiz',
  }, {
    source: 'manual/chapter.md', projectRoot: '.', sourceMap: true,
    structure: { introHeading: 'Intro', githubTocHeading: 'Quiz', parts: [{ title: 'Part', startHeading: 'One' }] },
  });
  put('manual/book.yml', 'test');
  const sources = readSources(book);
  const result = await transformReadme(sources.markdown, book, { sources, releaseVersion: 'v1.2.3' });
  assert.deepEqual(result.expectedLinks.map((link) => link.target), [
    'https://example.com/project/blob/v1.2.3/manual/book.yml', '#quiz', '#quiz-1',
  ]);
});

test('a BOM cannot hide the last character from a block digest or move a manual alias', async (t) => {
  const body = '\uFEFF# One\n\n<a id="old"></a>\n\n## Value\n\n10';
  const { book, run, put } = await setup(t, { 'a.md': body });
  assert.equal(readSources(book).markdown, body);
  const first = await run();
  assert.deepEqual(first.blocks.find((b) => b.line === 5).anchors, ['old', 'value']);
  put('a.md', body.slice(0, -1) + '1');
  assert.notEqual(first.blocks.at(-1).sha256, (await run()).blocks.at(-1).sha256);
});
