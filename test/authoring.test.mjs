import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { runGithub, runStudy } from '../src/index.mjs';
import { loadConfig } from '../src/config.mjs';
import { readSources } from '../src/sources.mjs';
import { transformReadme } from '../src/transform.mjs';

function project(t, entries) {
  const root = mkdtempSync(join(tmpdir(), 'press-author-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = (name) => join(root, name);
  const read = (name) => readFileSync(path(name), 'utf8');
  function put(file, value) {
    mkdirSync(dirname(path(file)), { recursive: true });
    writeFileSync(path(file), typeof value === 'string' ? value : JSON.stringify(value));
    return path(file);
  }
  for (const [name, body] of Object.entries(entries)) put(name, body);
  const files = Object.keys(entries).filter((name) => name.endsWith('.md'));
  const config = (settings = {}) => ({ configFile: put('settings.json', { files, ...settings }) });
  return { path, read, put, config };
}

test('preflight counts UTF-8 and keeps the README hard limit separate from project budgets', async (t) => {
  const text = '# One\n\n' + 'پ'.repeat(256_000);
  const p = project(t, { 'README.md': text, 'guide.md': text });
  const report = await runGithub(p.config({ maxBytes: 600_000 }));
  assert.equal(report.ok, false);
  assert.equal(report.files[0].remaining, -7);
  assert.equal(report.files[1].remaining, 87_993);
  assert.deepEqual(report.diagnostics.map((d) => d.code), ['BYTE_LIMIT', 'NO_CUT']);
  const near = await runGithub(p.config({ files: ['guide.md'], maxBytes: 530_000 }));
  assert.equal(near.ok, true);
  assert.equal(near.diagnostics[0].code, 'NEAR_LIMIT');
});

test('preflight checks GitHub-only text, encoded links, image fallbacks and duplicate heading suffixes', async (t) => {
  const p = project(t, {
    'README.md': [
      '# Index', '', '<!-- web-only:start -->', '',
      '<a href="a.md#intro-2"><img src="a%20b.png" alt="Read"></a>',
      '', '[Read](./a.md#intro-2)', '', '[Old](a.md#old)', '',
      '[![Read](a%20b.png)](a.md#intro-1)', '', '<a href="a.md#intro-1">Text</a>',
      '', '<!-- web-only:end -->', '', '[Icon](a.md#icons-🅰️‍🅱️)',
      '', '```html', '<img src="missing.png">', '```',
    ].join('\n'),
    'a.md': '# Intro\n\n# Intro 1\n\n<a id="old"></a>\n\n# Intro\n\n# Icons 🅰️‍🅱️',
    'a b.png': 'image',
  });
  const report = await runGithub(p.config());
  assert.deepEqual(report.diagnostics, []);
  assert.equal(report.assetBytes, 5);
  assert.equal(report.files[0].images, 2);
  p.put('a.md', '# Intro');
  const wrong = await runGithub(p.config());
  assert.equal(wrong.ok, false);
  assert.ok(wrong.diagnostics.some((d) => d.line === 5 && d.code === 'LINK'));
});

test('links and images cannot traverse a symlink, and code samples do not trigger HTML checks', async (t) => {
  const p = project(t, { 'book/README.md': [
    '# One', '', '[Invalid](outside/elsewhere.md)', '', '![Missing](../secret)', '',
    '[Bookmark](#bad%2)', '', '<a id="one"></a>', '', '<a id="one"></a>', '',
    '<img src="bad.png">', '', '```html', '<iframe src="missing"></iframe>', '```',
  ].join('\n') });
  p.put('elsewhere.md', '# Not in book');
  symlinkSync(p.path('.'), p.path('book/outside'));
  const report = await runGithub(p.config({ projectRoot: 'book', files: ['README.md'] }));
  assert.equal(report.ok, false);
  assert.ok(report.diagnostics.some((d) => d.code === 'DUPLICATE_ANCHOR'));
  assert.equal(report.diagnostics.filter((d) => d.message.includes('escapes')).length, 2);
  assert.ok(!report.diagnostics.some((d) => d.code === 'FILTERED_HTML'));
  await assert.rejects(runGithub(p.config({ projectRoot: 'book', files: ['outside/elsewhere.md'] })), /escapes/u);
});

test('preflight flags narrow-screen, formula, bidi and image risks without a network request', async (t) => {
  const p = project(t, { 'README.md': [
    '# Guide', '', '<picture><source srcset="a.png 1x, b.png 2x"><img src="a.png" width="1200"></picture>',
    '', '<a href="https://example.invalid/"><sup><img src="a.png" alt="Read"></sup></a>', '',
    '<div style="color:red">Title</div>', '', 'a | b | c', '---|---|---', 'x|y|z',
    '', 'مثال `code()`', '', '```math', '\\href{test}{label}', '```',
    '', '```python', 'پ = 1', '```', '', '![Remote](https://example.invalid/photo.png)',
  ].join('\n'), 'a.png': 'a', 'b.png': 'b' });
  const result = await runGithub(p.config({ direction: 'rtl', maxColumns: 2 }));
  assert.equal(result.ok, true);
  assert.equal(result.assetBytes, 2);
  for (const code of ['WIDE_TABLE', 'RTL_INLINE', 'RTL_CODE', 'IMAGE_ONLY_LINK', 'IMAGE_ALT', 'PICTURE',
    'FILTERED_HTML', 'IMAGE_WIDTH', 'MATH', 'REMOTE_IMAGE']) {
    assert.ok(result.diagnostics.some((item) => item.code === code && item.line > 1), code);
  }
});

test('a staged split keeps old anchors and updates both halves and incoming HTML links', async (t) => {
  const source = [
    '<div dir="rtl">', '', '# Intro', '', '[Jump](#intro-1)', '', '~~~md', '# False', '[Old](#intro-1)', '~~~',
    '', '<a id="label"></a>', '', '# Intro', '', '[Back](#intro)', '', '![Picture](pic.png)', '', '</div>', '',
  ].join('\r\n');
  const p = project(t, {
    'guide/book.md': source,
    'guide/pic.png': 'image',
    'README.md': '<a title="x" href="guide/book.md#intro-1">See</a>\n\n[Label](guide/book.md#label)',
  });
  const config = { ...p.config(), split: 'guide/book.md', out: p.path('result') };
  const result = await runGithub(config);
  assert.equal(result.ok, true);
  assert.equal(result.staged.files.length, 3);
  assert.equal(p.read('guide/book.md'), source);
  const old = p.read('result/guide/book.md'), next = p.read('result/guide/book-2.md');
  assert.match(old, /\[Jump\]\(book-2.md#intro\)/u);
  assert.match(old, /\[Old\]\(#intro-1\)/u);
  assert.match(old, /<a id="intro-1"><\/a><a href="book-2.md#intro">/u);
  assert.match(next, /<a id="label"><\/a>\r\n\r\n# Intro/u);
  assert.match(next, /\[Back\]\(book.md#intro\)/u);
  assert.ok(next.includes('![Picture](pic.png)'));
  assert.ok(!/(^|[^\r])\n/u.test(old + next));
  assert.match(p.read('result/README.md'), /href="guide\/book-2.md#intro"/u);
  assert.match(p.read('result/README.md'), /\[Label\]\(guide\/book-2.md#label\)/u);
  await assert.rejects(runGithub(config), /EEXIST/u);
  assert.equal(p.read('result/guide/book.md'), old);
});

test('both split files load as chapters and keep all web navigation out of print', async (t) => {
  const p = project(t, { 'book.md': [
    '# One', '', '<!-- web-only:start -->', '', '# Hidden', '', '<!-- web-only:end -->', '',
    '# Two', '', 'Body.', '', '```md', '<!-- web-only:start -->', '```',
  ].join('\n') });
  const report = await runGithub({ ...p.config(), split: 'book.md', out: p.path('out') });
  assert.equal(report.plans[0].line, 9);
  assert.match(p.read('out/book.md'), /Old bookmarks/u);
  assert.match(p.read('out/book-2.md'), /Previous/u);
  const config = await loadConfig(p.put('out/book.mjs', 'export default ' + JSON.stringify({
    source: ['book.md', 'book-2.md'],
    repository: { url: 'https://example.org/book' },
    metadata: { title: 'Guide', author: 'Jo', edition: '1', language: 'en' },
  })));
  const sources = readSources(config);
  const { chapters, diagnostics, expectedLinks } = await transformReadme(sources.markdown, config, { sources });
  assert.deepEqual(chapters.map((c) => c.title), ['One', 'Two']);
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(expectedLinks, []);
  assert.doesNotMatch(chapters.map((c) => c.html).join(''), /Previous|Continue|Old bookmarks/u);
});

test('a split keeps a manual alias with its heading across a web-only block', async (t) => {
  const p = project(t, { 'book.md': [
    '# One', '', '[Next](#stable)', '', '<a id="stable"></a>', '',
    '<!-- web-only:start -->', '', '[Web](#one)', '', '<!-- web-only:end -->', '', '# Two',
  ].join('\n') });
  const report = await runGithub({ ...p.config(), split: 'book.md', out: p.path('out') });
  assert.equal(report.plans[0].line, 5);
  assert.match(p.read('out/book.md'), /\[Next\]\(book-2.md#stable\)/u);
  assert.match(p.read('out/book-2.md'), /<a id="stable"><\/a>/u);
});

test('unsafe splits never write files', async (t) => {
  const p = project(t, { 'README.md': '# One' });
  const config = { ...p.config(), split: 'README.md', out: p.path('out') };
  for (const source of [
    '# Start\n\n<a id="pair-try"></a>\n\nQuestion. [Answer](#pair-answer)\n\n# Next\n\n<a id="pair-answer"></a>',
    '# Start\n\n<a id="pair-try"></a>\n\nQuestion.\n\n# Next\n\n<a id="pair-hint"></a>',
    '# Start\n\n[Other][id]\n\n# Next\n\n[id]: https://example.org',
    '# Start\n\n<details>\n\n# Next\n\n</details>',
    '# Start\n\n<!-- web-only:start -->\n\n# Next\n\n<!-- web-only:end -->',
    '<!-- web-only:start -->\n\n# Hidden\n\n<!-- web-only:end -->\n\n# Only',
    '# Start\n\nTest[^x]\n\n# Next\n\n[^x]: Note.',
  ]) {
    p.put('README.md', source);
    await assert.rejects(runGithub(config), /safe heading/u);
    assert.equal(existsSync(config.out), false);
  }
  p.put('README.md', '# One\n\n# Two');
  await assert.rejects(runGithub({ ...config, ...p.config({ maxBytes: 10 }) }), /exceed the limit/u);
  assert.equal(existsSync(config.out), false);
});

test('study detects swapped answers and independent broken returns on valid anchors', async (t) => {
  const p = project(t, {
    'q.md': '# One\n\n[Answer](a.md#b) [Tip](#hint)\n\n## Hint\n\nTry again.\n\n# Two\n\n[Answer](a.md#a)',
    'a.md': '# A\n\n[Return](q.md#two)\n\n# B\n\n[Return](q.md#one)',
  });
  const config = p.config({ exercises: [
    { question: 'q.md#one', answer: 'a.md#a', hint: 'q.md#hint' },
    { question: 'q.md#two', answer: 'a.md#b' },
  ] });
  const bad = await runStudy(config);
  assert.equal(bad.ok, false);
  assert.equal(bad.markdown, '');
  assert.deepEqual(bad.diagnostics.map((d) => d.code), ['ANSWER', 'RETURN', 'ANSWER', 'RETURN']);
  p.put('q.md', '# One\n\n[Answer](a.md#a) [Tip](#hint)\n\n## Hint\n\n# Two\n\n[Answer](a.md#b)');
  p.put('a.md', '# A\n\n[Return](q.md#one)\n\n# B\n\n[Return](q.md#two)');
  const result = await runStudy(config);
  assert.equal(result.ok, true);
  assert.match(result.markdown, /\[Hint\]\(q.md#hint\)/u);
});

test('study rejects two names for one section but permits the same line across files', async (t) => {
  const p = project(t, { 'one.md': [
    '# Book', '', '<a id="q-try"></a>', '', '<a id="q-answer"></a>', '', '## Question', '',
    '[Answer](#q-answer) [Back](#q-try)',
  ].join('\n') });
  for (const settings of [{ harvest: true }, { exercises: [{ question: 'one.md#q-try', answer: 'one.md#q-answer' }] }]) {
    const result = await runStudy(p.config(settings));
    assert.equal(result.ok, false);
    assert.equal(result.diagnostics[0].code, 'EXERCISE');
    assert.equal(result.markdown, '');
  }
  p.put('one.md', '# Question\n\n[Answer](two.md#answer)');
  p.put('two.md', '# Answer\n\n[Back](one.md#question)');
  const result = await runStudy(p.config({
    files: ['one.md', 'two.md'], exercises: [{ question: 'one.md#question', answer: 'two.md#answer' }],
  }));
  assert.equal(result.ok, true);
});

test('study harvests Persian glossary rows and question pairs without a second source', async (t) => {
  const p = project(t, { 'README.md': [
    '# متن', '', '<a id="b01-try"></a>', '', '## تمرین', '', '[جواب](#b01-answer)', '',
    '<a id="b01-answer"></a>', '', '## پاسخ', '', '[برگشت](#b01-try)', '',
    'نام | شرح', '---|---', '**دما**<br>Temperature | برای تنوع<br><sub>[توضیح](#b01-try) · [مثال](#b01-answer)</sub>',
  ].join('\n') });
  const options = p.config({ language: 'fa', harvest: true });
  const result = await runStudy(options);
  assert.equal(result.ok, true);
  assert.equal(result.exercises.length, 1);
  assert.equal(result.terms.length, 1);
  assert.equal(result.terms[0].explanation.line, 5);
  assert.equal(result.terms[0].example.line, 11);
  assert.match(result.markdown, /دما<br>Temperature/u);
  assert.match(result.markdown, /\[تمرین ۱\]/u);
  assert.match(result.markdown, /برای تنوع<br>\[توضیح\]/u);
  const cli = spawnSync(process.execPath, ['bin/readme-press.mjs', 'study', '--config', options.configFile, '--markdown'], { encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(cli.stdout.trim(), result.markdown.trim());
});

test('study checks declared terms, source hashes and the selected PDF before it prints pages', async (t) => {
  const source = '\uFEFF# One\n\n# Two';
  const p = project(t, { 'book.md': source });
  const digest = (value) => createHash('sha256').update(value).digest('hex');
  const pdf = 'example PDF';
  const map = JSON.stringify({
    version: 1, pdfSha256: digest(pdf), pageCount: 3, pageLabels: ['Cover', '۱', '۲'],
    blocks: [
      { file: 'book.md', line: 1, kind: 'heading', pages: [2] },
      { file: 'book.md', line: 3, kind: 'heading', pages: [2, 3],
        boxes: [{ page: 2, width: 30, height: 0 }, { page: 3, width: 30, height: 10 }] },
    ],
  });
  p.put('dist/map.json', map);
  p.put('dist/book.pdf', pdf);
  p.put('dist/manifest.json', {
    sourceSha256: digest(source), primaryQuality: 'normal',
    outputs: { normal: { pdf: 'book.pdf', sha256: digest(pdf), pageCount: 3, sourceMap: { file: 'map.json', sha256: digest(map) } } },
  });
  const options = p.config({
    manifest: 'dist/manifest.json',
    terms: [{ term: '<em>x</em>|', aliases: ['X'], explanation: 'book.md#one', example: 'book.md#two' }],
  });
  const report = await runStudy(options);
  assert.equal(report.terms[0].explanation.page, 2);
  assert.match(report.markdown, /&lt;em&gt;x&lt;\/em&gt;\\\|/u);
  assert.match(report.markdown, /\[Example \(۲\)\]/u);
  p.put('dist/book.pdf', 'changed');
  await assert.rejects(runStudy(options), /does not match/u);
  p.put('book.md', '# New');
  await assert.rejects(runStudy(options), /Study files do not match/u);
});

test('CLI emits a structured report and exits with failure for broken links', (t) => {
  const p = project(t, { 'README.md': '[Broken](#missing)' });
  const { configFile } = p.config();
  const cli = spawnSync(process.execPath, ['bin/readme-press.mjs', 'github', '--config', configFile], { encoding: 'utf8' });
  assert.equal(cli.status, 1);
  assert.equal(JSON.parse(cli.stdout).diagnostics[0].line, 1);
  assert.match(cli.stderr, /Missing anchor/u);
});

test('a split preserves initial BOMs, exact byte counts and edited links', async (t) => {
  const first = '\uFEFF# Intro\r\n\r\n[Next](#next)\r\n\r\n';
  const p = project(t, { 'book.md': first + '# Next', 'index.md': '\uFEFF[Next](book.md#next)' });
  const report = await runGithub({ ...p.config(), split: 'book.md', out: p.path('out') });
  assert.equal(report.plans[0].firstBytes, Buffer.byteLength(first));
  assert.equal(report.plans[0].remainingBytes, 6);
  assert.ok(p.read('out/book.md').startsWith(first.replace('#next', 'book-2.md#next')));
  assert.equal(p.read('out/index.md'), '\uFEFF[Next](book-2.md#next)');
});

test('study resolves alias links but cannot reuse an answer as a hint or share hints', async (t) => {
  const p = project(t, { 'lesson.md': [
    '# Question', '', '[Answer](#a) [Hint](#h)', '',
    '<a id="h"></a>', '', '# Hint', '', 'Read the guide.', '',
    '<a id="a"></a>', '', '# Answer', '', '[Back](#question)', '',
    '# Second', '', '[Answer](#solution) [Hint](#h)', '', '# Solution', '', '[Back](#second)',
  ].join('\n') });
  const exercise = { question: 'lesson.md#question', answer: 'lesson.md#answer', hint: 'lesson.md#hint' };
  const ok = await runStudy(p.config({ exercises: [exercise] }));
  assert.equal(ok.ok, true);
  assert.equal(ok.exercises[0].answer.href, exercise.answer);
  for (const exercises of [
    [{ ...exercise, hint: 'lesson.md#a' }],
    [exercise, { question: 'lesson.md#second', answer: 'lesson.md#solution', hint: 'lesson.md#h' }],
  ]) {
    const result = await runStudy(p.config({ exercises }));
    assert.deepEqual(result.diagnostics.map((issue) => issue.code), ['EXERCISE']);
    assert.equal(result.markdown, '');
  }
});
