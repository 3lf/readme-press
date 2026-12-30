import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runBuild } from '../src/build.mjs';
import { runCollection } from '../src/collection.mjs';
import { runEpub } from '../src/epub.mjs';

test('a collection accepts the matching PDF and EPUB page list from real builds', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'press-collection-build-'));
  const previous = process.env.GITHUB_SHA;
  t.after(() => {
    if (previous === undefined) delete process.env.GITHUB_SHA;
    else process.env.GITHUB_SHA = previous;
    rmSync(dir, { recursive: true, force: true });
  });
  const sourceCommit = 'a'.repeat(40);
  process.env.GITHUB_SHA = sourceCommit;
  const repository = 'https://github.com/owner/guide';
  const configFile = join(dir, 'guide.mjs');
  const metadata = { title: 'Guide', author: 'Lee', edition: 'First', language: 'en' };
  const config = { source: ['guide.md'], metadata, repository: { url: repository }, sourceMap: true };
  writeFileSync(configFile, `export default ${JSON.stringify(config)};`);
  writeFileSync(join(dir, 'guide.md'), '# Test\n\nA short example.\n\n# Answer\n\nRead the result.');
  const options = { configFile, quality: 'normal', releaseVersion: 'v1.0.0' };
  const pdf = await runBuild(options);
  const receipt = await runEpub({
    ...options, manifestPath: join(dir, 'dist/manifest.json'), out: join(dir, 'guide.epub'),
  });
  assert.ok(receipt.pages > 0);
  writeFileSync(join(dir, 'reader.json'), JSON.stringify(receipt));
  const settings = {
    version: options.releaseVersion, repository, sourceCommit,
    books: [{
      id: 'guide', title: metadata.title, edition: metadata.edition,
      pdfs: [{ manifest: 'dist/manifest.json', quality: 'normal', expectedPages: pdf.pageCount }],
      epub: { receipt: 'reader.json', file: 'guide.epub' },
    }],
  };
  const file = join(dir, 'books.json');
  writeFileSync(file, JSON.stringify(settings));
  const result = await runCollection({ configFile: file, out: join(dir, 'package') });
  assert.deepEqual(result.files.map((f) => f.sha256), [pdf.outputs.normal.sha256, receipt.sha256]);
});
