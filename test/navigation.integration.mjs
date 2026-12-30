import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PDFDocument, PDFName } from 'pdf-lib';
import { runBuild } from '../src/build.mjs';
import { runLocate } from '../src/navigation.mjs';
import { checkPageLabels } from '../src/navigation-pdf.mjs';
import { checkPdfLinks } from '../src/pdf-links.mjs';
import { runQa } from '../src/qa.mjs';

for (const cover of [true, false]) {
  test('real PDF labels, linked footers and local aliases ' + (cover ? 'with' : 'without') + ' a cover', async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'press-navigate-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const configFile = join(root, 'book.mjs');
    const settings = {
      source: ['a.md', 'part/b.md'], pageLabels: true, footer: { link: true }, cover: { enabled: cover },
      metadata: { title: 'A manual', author: 'A', edition: '1', language: cover ? 'fa' : 'en' },
      repository: { url: 'https://github.com/example/manual' },
    };
    mkdirSync(join(root, 'part'));
    writeFileSync(configFile, 'export default ' + JSON.stringify(settings));
    writeFileSync(join(root, 'a.md'), [
      '# First', '', '[Reading](part/b.md#old)', '', '## Quiz', '', 'A question.', '',
    ].join('\n'));
    writeFileSync(join(root, 'part/b.md'), [
      '# Second', '', '<a id="old"></a>', '', '## Quiz', '', '[Again](../a.md#quiz)', '',
      '| Column | Data |', '| --- | --- |', ...Array.from({ length: 100 }, (_, i) => '| ' + i + ' | Question |'),
    ].join('\n'));
    // The test directory has no checkout. Do not use a CI commit from a different project.
    const previous = process.env.GITHUB_SHA;
    delete process.env.GITHUB_SHA;
    t.after(() => { if (previous !== undefined) process.env.GITHUB_SHA = previous; });
    const options = { configFile, quality: 'normal', ...(cover ? { releaseVersion: 'v1.2.0' } : {}) };
    const manifest = await runBuild(options);
    await runQa(options);
    const manifestPath = join(root, 'dist', 'manifest.json');
    const output = manifest.outputs.normal;
    const map = JSON.parse(readFileSync(join(root, 'dist', output.sourceMap.file), 'utf8'));
    const pdf = join(root, 'dist', output.pdf);
    const doc = await PDFDocument.load(readFileSync(pdf));
    const pages = execFileSync('pdftotext', ['-layout', pdf, '-'], { encoding: 'utf8' })
      .replace(/\p{Cf}/gu, '').split('\f');
    const { locations } = await runLocate({ manifestPath });
    assert.equal(locations.length, doc.getPageCount());
    assert.equal(map.coverPages, Number(cover));
    if (cover) assert.equal(locations[0].printedPage, null);
    assert.equal(locations[Number(cover)].printedPage, cover ? '۱' : '1');
    const footers = map.links.filter((link) => link.footer);
    assert.equal(footers.length, locations.length - Number(cover));
    for (const [i, footer] of footers.entries()) {
      const n = i + Number(cover);
      assert.equal(footer.uri, settings.repository.url);
      assert.equal(footer.page, n + 1);
      assert.ok(pages[n].trimEnd().endsWith('github.com/example/manual'));
      assert.equal(map.pageLabels[n], locations[n].printedPage);
      if (locations[n].file) {
        const last = pages[n].trimEnd().split('\n').at(-2);
        assert.ok(last.includes(locations[n].printedPage), last);
      }
    }
    const locate = async (query) => (await runLocate({ manifestPath, ...query })).locations[0];
    const current = await locate({ source: 'part/b.md', anchor: 'quiz' });
    const alias = await locate({ source: './part/b.md', anchor: '#old' });
    const other = await locate({ source: 'a.md', anchor: 'quiz' });
    assert.equal(current.chapter, 'Second');
    assert.equal(current.line, 5);
    assert.deepEqual(current, alias);
    assert.notEqual(current.section, other.section);
    assert.equal((await locate({ printedPage: current.printedPage })).page, current.page);
    if (cover) {
      assert.equal(current.sourceUrl, settings.repository.url + '/blob/v1.2.0/part/b.md#L5');
      assert.ok(current.sectionUrl.endsWith('#old'));
    } else assert.ok(!current.sourceUrl && !current.sectionUrl);
    assert.ok(locations.some((l) => l.precision === 'continuation' && l.endLine === 110));
    assert.equal((await locate({ source: 'part/b.md', line: 106 })).line, 106);
    const first = doc.getPage(Number(cover)).node.Annots();
    const annotation = first.lookup(first.size() - 1);
    annotation.set(PDFName.of('Rect'), doc.context.obj([4, 4, 8, 8]));
    assert.throws(() => checkPdfLinks(doc, map.links), /link changed/u);
    doc.catalog.delete(PDFName.of('PageLabels'));
    assert.throws(() => checkPageLabels(doc, map.pageLabels), /label count/u);
    appendFileSync(pdf, '\n');
    await assert.rejects(locate({ page: 1 }), /PDF changed/u);
  });
}
