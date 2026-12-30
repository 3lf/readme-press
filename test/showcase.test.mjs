import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PDFDocument } from 'pdf-lib';
import sharp from 'sharp';
import { runShowcase } from '../src/showcase.mjs';

const start = '<!-- readme-press:showcase:start -->';
const end = '<!-- readme-press:showcase:end -->';
const before = `# Books\r\n\r\n\x60\x60\x60md\r\n${start}\r\n${end}\r\n\x60\x60\x60\r\n\r\n${start}`;
const after = `${end}\r\n\r\n<a id="old"></a>\r\n## Manual notes\r\n`;
const original = `${before}\r\n\r\nreplace\r\n\r\n${after}`;

async function project(t) {
  const path = mkdtempSync(join(tmpdir(), 'readme-press-cards-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  const file = (name) => join(path, name);
  const write = (name, value) => writeFileSync(file(name), value);
  const pdf = await PDFDocument.create();
  pdf.addPage();
  const bytes = await pdf.save();
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const manifest = {
    engine: { name: 'readme-press' }, metadata: { title: 'Logic', author: 'A & B', language: 'en' },
    releaseVersion: 'v2.0.0', repository: { url: 'https://github.com/org/book' },
    primaryQuality: 'high',
    outputs: { high: { pdf: 'book.pdf', sha256, bytes: bytes.length, pageCount: 1 } },
    parts: [{ number: 1 }, { number: 2 }],
    chapters: [{ isIntroduction: true }, { partNumber: 1 }, { partNumber: 2 }],
  };
  const book = { manifest: 'build.json', read: 'book/one chapter.md', cover: 'cover.png' };
  const receipt = { verified: true, sha256, url: 'https://github.com/org/book/releases/download/v2.0.0/book.pdf' };
  const configFile = file('cards.json');
  const run = (books = [book], options = {}, writeFiles = false) => {
    write('cards.json', JSON.stringify({ books, ...options }));
    return runShowcase({ configFile, write: writeFiles });
  };
  mkdirSync(file('book'));
  write('book/one chapter.md', '# Chapter 1');
  write('book.pdf', bytes);
  write('cover.png', await sharp({ create: { width: 130, height: 180, channels: 3, background: '#243261' } }).png().toBuffer());
  write('README.md', original);
  write('build.json', JSON.stringify(manifest));
  return { book, manifest, file, write, receipt, run };
}

test('showcase preserves manual text, previews two volumes and regenerates identical artwork', async (t) => {
  const { file, write, run, book, receipt, manifest } = await project(t);
  const alt = { ...manifest, metadata: { title: 'فصل نمونه', author: 'نویسنده', language: 'fa' } };
  write('second.json', JSON.stringify(alt));
  const books = [
    { ...book, code: 'book', topics: ['A < B', 'C & D'], appendixParts: [2] },
    { ...book, manifest: 'second.json', prerequisite: 'پایتون پایه', release: receipt },
  ];
  const preview = await run(books, { share: true });
  assert.equal(preview.changed, true);
  assert.equal(preview.written, false);
  assert.equal(existsSync(file('images')), false);
  assert.equal(readFileSync(file('README.md'), 'utf8'), original);
  const result = await run(books, { share: true }, true);
  assert.equal(result.written, true);
  assert.equal(result.markdown, preview.markdown);
  const bytes = readFileSync(file('README.md'));
  assert.deepEqual(bytes, Buffer.from(`${before}\r\n\r\n${result.markdown}\r\n\r\n${after}`));
  const source = bytes.toString('utf8');
  assert.equal(result.assets.length, 10);
  assert.equal((source.match(/<img /gu) ?? []).length, 8);
  assert.match(source, /href="book\/one%20chapter.md"/u);
  assert.match(source, /href="book">Example code/u);
  assert.match(source, /href="#readme-press-pdf-1"/u);
  assert.match(source, /id="readme-press-pdf-1"/u);
  assert.match(source, /A &lt; B · C &amp; D · 1 chapter · 1 page/u);
  assert.match(source, /۲ فصل · ۱ صفحه/u);
  assert.match(source, /<details dir="rtl">/u);
  assert.ok(source.includes(`href="${receipt.url}"`));
  assert.ok(!source.includes('href="#readme-press-pdf-2"'));
  assert.ok(!source.includes('\n') || !/(?<!\r)\n/u.test(source));
  for (const asset of result.assets) {
    const image = await sharp(asset).metadata();
    if (asset.endsWith('.png')) assert.deepEqual([image.width, image.height], [1200, 630]);
    else assert.deepEqual([image.format, image.width], ['webp', 816]);
  }
  const repeat = await run(books, { share: true }, true);
  assert.deepEqual(repeat.assets, result.assets);
  assert.equal(repeat.changed, false);
  assert.equal(repeat.written, false);
  writeFileSync(result.assets[0], 'manual asset');
  await assert.rejects(run(books, { share: true }, true), /different file/u);
  assert.equal(readFileSync(result.assets[0], 'utf8'), 'manual asset');
  assert.equal(readFileSync(file('README.md'), 'utf8'), source);
});

test('showcase preserves the UTF-8 mark, both markers and manual bytes on repeat writes', async (t) => {
  const { file, write, run } = await project(t);
  const prefix = Buffer.from('\uFEFF# کتاب 📚\r\n\r\n' + start);
  const suffix = Buffer.from(end + '\r\n\r\nیادداشت');
  write('README.md', Buffer.concat([prefix, Buffer.from('\r\nold\r\n'), suffix]));
  const result = await run(undefined, {}, true);
  assert.equal(result.written, true);
  const expected = Buffer.concat([prefix, Buffer.from('\r\n\r\n' + result.markdown + '\r\n\r\n'), suffix]);
  assert.deepEqual(readFileSync(file('README.md')), expected);
  const repeat = await run(undefined, {}, true);
  assert.equal(repeat.changed, false);
  assert.equal(repeat.written, false);
  assert.deepEqual(readFileSync(file('README.md')), expected);
});

test('showcase rejects invalid UTF-8 before it writes the README or assets', async (t) => {
  const { file, write, run } = await project(t);
  const latin1 = Buffer.from('# Café\n\n' + original, 'latin1');
  write('README.md', latin1);
  await assert.rejects(run(undefined, {}, true), /UTF-8/u);
  assert.deepEqual(readFileSync(file('README.md')), latin1);
  assert.equal(existsSync(file('images')), false);
});

test('showcase detects a concurrent byte change even if a lossy decode hides it', async (t) => {
  const { file, write, run } = await project(t);
  write('README.md', original + '\uFFFD');
  const pending = run(undefined, {}, true);
  const edited = Buffer.concat([Buffer.from(original), Buffer.from([0xff])]);
  write('README.md', edited);
  await assert.rejects(pending, /README changed/u);
  assert.deepEqual(readFileSync(file('README.md')), edited);
});

test('showcase rejects missing, repeated, reversed and fenced markers', async (t) => {
  const { write, file, run } = await project(t);
  for (const md of ['', before, original + start, end + '\n' + start, original + '<a id="readme-press-pdf-1"></a>']) {
    write('README.md', md);
    await assert.rejects(run(undefined, {}, true), /standalone markers|conflicts/u);
    assert.equal(readFileSync(file('README.md'), 'utf8'), md);
  }
});

test('showcase rejects unsafe paths, symlinks and bad manifest data before writing', async (t) => {
  const { write, file, run, book, manifest } = await project(t);
  symlinkSync(file('book'), file('linked'));
  for (const options of [{ assets: '../escape' }, { assets: 'linked' }, { readme: 'book/../README.md' }]) {
    await assert.rejects(run([book], options, true), /Invalid showcase|symbolic link/u);
  }
  for (const changed of [{ read: '../etc.md' }, { code: 'missing' }, { cover: 'book/../missing.png' }, { quality: 'print' }]) {
    await assert.rejects(run([{ ...book, ...changed }], {}, true), /escapes|Missing|PDF/u);
  }
  const output = manifest.outputs.high;
  for (const changed of [{ sha256: '0'.repeat(64) }, { pageCount: 2 }, { bytes: 1 }, { pdf: '../book.pdf' }]) {
    write('build.json', JSON.stringify({ ...manifest, outputs: { high: { ...output, ...changed } } }));
    await assert.rejects(run(undefined, {}, true), /differs|escapes/u);
  }
  assert.equal(readFileSync(file('README.md'), 'utf8'), original);
  assert.equal(existsSync(file('images')), false);
});

test('showcase requires an explicit public asset receipt for this version and file', async (t) => {
  const { run, book, receipt } = await project(t);
  for (const changed of [
    { verified: false }, { sha256: 'f'.repeat(64) },
    { url: receipt.url.replace('v2.0.0', 'v1.0.0') }, { url: receipt.url.replace('org', 'someone') },
    { url: receipt.url.replace('book.pdf', 'other.pdf') },
  ]) await assert.rejects(run([{ ...book, release: { ...receipt, ...changed } }], {}, true), /verified/u);
});

test('showcase requires a canonical release tag even when the receipt matches', async (t) => {
  const { run, book, manifest, write, receipt } = await project(t);
  const preview = (releaseVersion) => {
    write('build.json', JSON.stringify({ ...manifest, releaseVersion }));
    const url = receipt.url.replace('v2.0.0', releaseVersion);
    return run([{ ...book, release: { ...receipt, url } }]);
  };
  for (const tag of ['v01.2.3', 'v2.0.0-rc.01', ' v2.0.0']) {
    await assert.rejects(preview(tag), /release version|version tag/u);
  }
  assert.match((await preview('v2.0.0-rc.1')).markdown, /download\/v2\.0\.0-rc\.1\/book\.pdf/u);
});
