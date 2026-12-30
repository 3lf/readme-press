import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { zipSync } from 'fflate';
import { PDFDocument } from 'pdf-lib';
import { runCli } from '../src/cli.mjs';
import { runCollection } from '../src/collection.mjs';
import { runEpub } from '../src/epub.mjs';

const repository = 'https://github.com/owner/books';
const sourceCommit = 'a'.repeat(40);
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const json = (path) => JSON.parse(readFileSync(path, 'utf8'));
const save = (path, data) => writeFileSync(path, JSON.stringify(data));

async function fixture(t, version = 'v2.0.0') {
  const root = mkdtempSync(join(tmpdir(), 'press-collection-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, 'inputs');
  mkdirSync(dir);
  const options = { configFile: join(dir, 'books.json'), out: join(dir, 'package') };
  const config = { sourceCommit, repository, ...(version ? { version } : { preview: true }), books: [] };
  for (const [id, title, edition] of [['basics', 'One & more', '2'], ['engineering', 'Two', '1']]) {
    const source = '# ' + title + '\n';
    writeFileSync(join(dir, id + '.md'), source);
    const volume = { id, title, edition, pdfs: [] };
    config.books.push(volume);
    for (const quality of ['high', 'print']) {
      const doc = await PDFDocument.create();
      doc.addPage();
      doc.setTitle(title + ', ' + edition + (version ? ', ' + version : ''));
      doc.setSubject(quality);
      const data = await doc.save();
      const name = id + '-' + quality;
      writeFileSync(join(dir, name + '.pdf'), data);
      const output = {
        pdf: name + '.pdf', quality, bytes: data.length, sha256: sha(data), pageCount: 1, sourceMap: '/must-stay-private/map.json',
      };
      save(join(dir, name + '.json'), {
        engine: { name: 'readme-press' }, metadata: { title, edition }, sourceCommit, releaseVersion: version,
        sourceSha256: sha(source), repository: { url: repository }, chapters: [{ title }], pageCount: 1,
        configFile: options.configFile, outputs: { [quality]: output },
      });
      volume.pdfs.push({ manifest: name + '.json', quality, expectedPages: 1 });
    }
  }
  const run = () => {
    save(options.configFile, config);
    return runCollection(options);
  };
  const fail = async (message) => {
    await assert.rejects(run(), message);
    assert.equal(existsSync(options.out), false);
    assert.deepEqual(readdirSync(dir).filter((name) => name.startsWith('.collection-')), []);
  };
  return { dir, config, options, run, fail, root };
}

test('a two-volume preview includes four PDFs, the exact legacy copy and the promised attachment', async (t) => {
  const { config, options, dir, fail } = await fixture(t, null);
  const alias = 'llm-for-humans-book-high-quality.pdf';
  config.books[0].pdfs[0].aliases = [alias];
  const name = 'llmeng-models-v2.0.0.zip';
  const bytes = zipSync({ 'readme.txt': Buffer.from('Manual attachment') });
  config.extras = [{ name, file: name, sha256: sha(bytes) }];
  await fail(/Missing collection input: llmeng-models-v2.0.0.zip/u);
  writeFileSync(join(dir, name), 'stale');
  await fail(/SHA-256/u);
  writeFileSync(join(dir, name), bytes);
  let output;
  await runCli(['collection', '--config', options.configFile, '--out', options.out], { log: (s) => { output = s; } });
  const read = (file) => readFileSync(join(options.out, file));
  const report = JSON.parse(output);
  assert.deepEqual(report, json(join(options.out, 'collection.json')));
  assert.equal(report.files.length, 6);
  assert.equal(report.preview, true);
  assert.equal(report.version, null);
  assert.equal(report.sourceUrl, repository + '/tree/' + sourceCommit);
  assert.equal(report.files[1].aliasOf, 'basics-high.pdf');
  assert.deepEqual(read(alias), read('basics-high.pdf'));
  assert.ok(read(name).equals(bytes));
  assert.ok(!output.includes(dir));
  assert.doesNotMatch(output + read('REPORT.md'), /must-stay-private|sourceMap|manifest|releases\/|versionUrl/u);
  const lines = read('SHA256SUMS.txt').toString().trim().split('\n');
  assert.equal(lines.length, 8);
  for (const line of lines) {
    const [digest, file] = line.split('  ');
    assert.equal(sha(read(file)), digest);
  }
  await assert.rejects(runCollection(options), /new collection folder/u);
  assert.deepEqual(read(alias), read('basics-high.pdf'));
});

test('a preview is explicit and cannot disguise a different release version', async (t) => {
  const { config, fail } = await fixture(t, null);
  delete config.preview;
  await fail(/Specify a version/u);
  config.version = 'v2.0.0';
  await fail(/different repository, version/u);
  config.preview = true;
  await fail(/different repository, version/u);
  config.version = 'latest';
  await fail(/Invalid release version/u);
});

test('a public confirmation must identify this exact file and tag', async (t) => {
  const { config, dir, run, fail } = await fixture(t);
  const pdf = config.books[0].pdfs[0];
  const sha256 = json(join(dir, pdf.manifest)).outputs.high.sha256;
  const latest = repository + '/releases/latest/download/basics-high.pdf';
  const fixed = repository + '/releases/download/v2.0.0/basics-high.pdf';
  pdf.published = { url: latest, verified: true, sha256 };
  await fail(/published URL/u);
  pdf.published = { url: fixed, verified: true, sha256: 'f'.repeat(64) };
  await fail(/published URL/u);
  pdf.published.sha256 = sha256;
  const { files } = await run();
  assert.equal(files[0].confirmed, true);
  assert.equal(files[0].versionUrl, fixed);
  assert.equal(files[0].latestUrl, latest);
  assert.equal(files[1].confirmed, undefined);
});

test('a stale commit, edition, source digest or swapped volume stops the package', async (t) => {
  const { config, dir, fail } = await fixture(t);
  const spec = config.books[1].pdfs[1];
  const path = join(dir, spec.manifest);
  const original = json(path);
  for (const patch of [
    { sourceCommit: 'b'.repeat(40) }, { metadata: { title: 'Two', edition: '0' } },
    { releaseVersion: 'v1.0.0' }, { repository: { url: 'https://github.com/other/project' } },
  ]) {
    save(path, { ...original, ...patch });
    await fail(/different repository, version, source commit, title or edition/u);
  }
  save(path, { ...original, sourceSha256: sha('previous text') });
  await fail(/PDF sources/u);
  spec.manifest = config.books[0].pdfs[1].manifest;
  await fail(/different repository, version/u);
  const fake = json(join(dir, spec.manifest));
  fake.metadata = original.metadata;
  fake.sourceSha256 = original.sourceSha256;
  save(path, fake);
  spec.manifest = 'engineering-print.json';
  spec.name = 'different-name.pdf';
  await fail(/Two volumes use the same file/u);
});

test('PDF bytes, SHA-256, actual pages and declared card statistics must agree', async (t) => {
  const { config, dir, fail } = await fixture(t);
  const spec = config.books[0].pdfs[0];
  const path = join(dir, spec.manifest);
  const original = json(path);
  spec.expectedPages = 2;
  await fail(/page count/u);
  spec.expectedPages = 1;
  spec.expectedBytes = 1;
  await fail(/page count/u);
  delete spec.expectedBytes;
  const fake = structuredClone(original);
  fake.outputs.high.pageCount = fake.pageCount = spec.expectedPages = 2;
  save(path, fake);
  await fail(/page count/u);
  for (const patch of [{ bytes: 2 }, { sha256: sha('wrong') }]) {
    save(path, { ...original, outputs: { high: { ...original.outputs.high, ...patch } } });
    await fail(/size or SHA-256/u);
  }
});

test('portable output names cannot collide or write through a symbolic link', async (t) => {
  const { config, dir, root, fail, options, run } = await fixture(t);
  const pdf = config.books[0].pdfs[0];
  for (const name of ['BASICS-HIGH.PDF', 'basics-print.pdf', 'engineering-high.pdf']) {
    pdf.aliases = [name];
    await fail(/Duplicate collection filename/u);
  }
  for (const name of ['../escape.pdf', 'AUX.pdf', 'https://invalid/name.pdf', 'x.zip', '/tmp/no.pdf']) {
    pdf.aliases = [name];
    await fail(/Invalid collection filename/u);
  }
  delete pdf.aliases;
  config.extras = [{ file: 'basics.md', name: 'Collection.json', sha256: sha('anything') }];
  await fail(/Duplicate collection filename/u);
  config.extras[0].name = 'file.txt';
  symlinkSync(root, join(dir, 'outward'), 'dir');
  writeFileSync(join(root, 'outside.txt'), 'external');
  config.extras[0].file = 'outward/outside.txt';
  await fail(/escapes/u);
  delete config.extras;
  options.out = join(dir, 'outward', 'escape');
  await assert.rejects(run(), /escapes/u);
  assert.equal(existsSync(join(root, 'escape')), false);
});

test('cross-volume links and pinned code are mandatory when declared', async (t) => {
  const { config, dir, fail, run } = await fixture(t);
  config.github = 'github.json';
  save(join(dir, 'github.json'), { files: ['basics.md', 'engineering.md'] });
  const first = join(dir, 'basics.md');
  const second = join(dir, 'engineering.md');
  writeFileSync(first, '# Start\n[See next](engineering.md#missing)');
  writeFileSync(second, '# End\n[Start](basics.md#start)');
  await fail(/GitHub check failed/u);
  writeFileSync(first, '# Start\n[See next](engineering.md#end)');
  config.books[0].code = [{ file: 'example.py', sha256: sha('print(1)') }];
  writeFileSync(join(dir, 'example.py'), 'print(2)');
  await fail(/Code changed/u);
  writeFileSync(join(dir, 'example.py'), 'print(1)');
  const receipt = await run();
  assert.deepEqual(receipt.github, { files: 2, links: 2, warnings: 0 });
  assert.equal(receipt.books[0].codeFiles, 1);
  assert.ok(!JSON.stringify(receipt).includes('example.py'));
});

test('the EPUB archive itself identifies the edition even if a receipt has the right hash', async (t) => {
  const { config, dir, fail, run } = await fixture(t);
  const configFile = join(dir, 'guide.mjs');
  const out = join(dir, 'basics.epub');
  const volume = config.books[0];
  const source = ['basics.md'];
  const metadata = { title: volume.title, edition: volume.edition, author: 'Max', language: 'en' };
  writeFileSync(configFile, `export default ${JSON.stringify({ source, metadata, repository: { url: repository } })};`);
  const record = await runEpub({ configFile, sourceCommit, releaseVersion: config.version, out });
  volume.epub = { file: 'basics.epub', receipt: 'reader.json' };
  const receipt = join(dir, 'reader.json');
  save(receipt, { ...record, bytes: 1 });
  await fail(/size or SHA-256/u);
  save(receipt, { ...record, sourceSha256: sha('another source') });
  await fail(/EPUB receipt, sources and chapters/u);
  volume.epub.sourceSha256 = sha('another source');
  await fail(/EPUB package does not match/u);
  delete volume.epub.sourceSha256;
  save(receipt, { ...record, pages: 4 });
  await fail(/page list/u);
  save(receipt, record);
  const result = await run();
  const reader = result.files.find((f) => f.format === 'epub');
  assert.equal(reader.sha256, record.sha256);
  assert.equal(reader.pages, undefined);
});
