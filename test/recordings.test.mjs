import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { toString } from 'mdast-util-to-string';
import rehypeParse from 'rehype-parse';
import { unified } from 'unified';
import { loadConfig } from '../src/config.mjs';
import { transformReadme } from '../src/transform.mjs';
import { validateConfig } from '../src/schema.mjs';
import { readSources } from '../src/sources.mjs';

const basic = {
  source: ['intro.md', 'chapter.md'],
  metadata: { title: 'Examples', author: 'Lee', edition: '1', language: 'en' },
  repository: { url: 'https://example.org/books' }, security: { rawHtml: 'deny' },
};
const output = (body, key = 'bench', lang = 'text') =>
  `<!-- out: ${key} -->\n\n\x60\x60\x60${lang}\n${body}\n\x60\x60\x60`;
const code = 'def area(w, h):\n    return w * h';
const snippet = (value = code, mode = '') =>
  `<!-- src: area.py#multiply${mode} -->\n\n\x60\x60\x60python\n${value}\n\x60\x60\x60`;
const note = ['return w * h', 'Area', 'Multiply the two values.'];

async function setup(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'press-output-')));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const write = (file, content) => writeFileSync(join(root, file), content);
  mkdirSync(join(root, 'examples'));
  write('examples/area.py', `# region multiply\n${code}\n# endregion\n`);
  write('examples/one.json', JSON.stringify({ bench: { text: ['Start', 'Wrong', 'Start', '', '  40.5% ', 'End'] } }));
  write('examples/two.json', JSON.stringify({ total: ['6'] }));
  write('intro.md', '# Introduction\n\nTry it.\n');
  write('chapter.md', '# Example\n');
  const examples = { root: 'examples', recordings: ['one.json', 'two.json'], ref: 'v1.0.0' };
  write('config.mjs', `export default ${JSON.stringify({ ...basic, examples })};`);
  const config = await loadConfig(join(root, 'config.mjs'));
  const render = (markdown) => {
    write('chapter.md', '# Example\n\n' + markdown);
    return transformReadme(readSources(config).markdown, config);
  };
  return { config, examples: config.examples, root, write, render };
}

test('output excerpts preserve indentation, order and the matching repeated header', async (t) => {
  const { render } = await setup(t);
  const result = await render(output('Start\n  40.5%\nEnd').replaceAll('\n', '\r\n') + '\n\n' + output('6', 'total'));
  const blocks = result.blocks.filter((block) => block.recording);
  assert.deepEqual(blocks.map((block) => block.recording), ['bench', 'total']);
  assert.equal(blocks[0].file, 'chapter.md');
  assert.equal(blocks[0].line, 5);
  assert.equal(result.contentInputs.filter((file) => file.endsWith('.json')).length, 2);
  assert.doesNotMatch(result.chapters[1].html, /<!-- out:/u);
  await assert.rejects(render(output('Wrong\nStart\n  4.05%')), {
    code: 'ERR_RECORDING',
    details: { file: 'chapter.md', line: 8, id: 'bench', actual: '  4.05%', expected: '  40.5%' },
  });
  await assert.rejects(render(output('Start\n40.5%')), /chapter.md:7/u);
});

test('a skipped output row needs an explicit gap or permission for that run', async (t) => {
  const { examples, render } = await setup(t);
  await assert.rejects(render(output('Start\nEnd')), /Mark a gap/u);
  await render(output('Start\n...\nEnd'));
  examples.selectedRows = ['bench'];
  await render(output('Start\nEnd'));
  await assert.rejects(render(output('End\nStart')), /line order/u);
  await assert.rejects(render(output('Start\n4.05%')), { code: 'ERR_RECORDING' });
  await assert.rejects(render(output('...')), /at least one/u);
  examples.selectedRows = ['absent'];
  await assert.rejects(render(output('Start')), /Unknown selectedRows/u);
});

test('a recording mismatch keeps both values in API details and out of CLI logs', async (t) => {
  const { root, write, render } = await setup(t);
  write('examples/one.json', JSON.stringify({ bench: ['Header', 'private record', 'End'] }));
  await assert.rejects(render(output('Header\nprivate draft')), {
    code: 'ERR_RECORDING',
    details: { file: 'chapter.md', line: 7, id: 'bench', actual: 'private draft', expected: 'private record' },
  });
  const cli = spawnSync(process.execPath, [
    'bin/readme-press.mjs', 'epub', '--config', join(root, 'config.mjs'), '--out', join(root, 'book.epub'),
  ], { encoding: 'utf8' });
  assert.equal(cli.status, 1);
  assert.match(cli.stderr, /chapter\.md:7: Recording bench differs\. Check the value and line order\./u);
  assert.doesNotMatch(cli.stderr + cli.stdout, /private record|private draft/u);
  await render(output('Header\n...\nEnd'));
});

test('JSON validation covers unreferenced runs, wrong types, duplicate IDs and malformed markers', async (t) => {
  const { render, write, examples } = await setup(t);
  await assert.rejects(render(output('Start', 'absent')), /chapter.md:3: .*Unknown recording/u);
  await assert.rejects(render(output('Start', 'bench', 'js')), /before a text block/u);
  await assert.rejects(render('<!-- out: bench -->\n\nNo fence.'), /before a text block/u);
  for (const content of ['{', '[]', '{"bad":["a\\nb"]}', '{"bad":[1]}', '{"bad":{}}', Buffer.from([0xff])]) {
    write('examples/two.json', content);
    await assert.rejects(render('No output excerpt.'), { code: 'ERR_RECORDING', message: /two.json/u });
  }
  write('examples/two.json', '{"bench":["Start"]}');
  await assert.rejects(render(output('Start')), /Duplicate recording ID/u);
  examples.recordings = 'one.json';
  await render(output('Start'));
});

test('recordings cannot read absolute paths or escape through links or encoded paths', async (t) => {
  const { root, write, examples, render } = await setup(t);
  write('outside.json', '{"bench":["Start"]}');
  symlinkSync(join(root, 'outside.json'), join(root, 'examples', 'alias.json'));
  for (const path of ['alias.json', '../outside.json', '%2e%2e/outside.json', join(root, 'outside.json'), 'missing.json']) {
    examples.recordings = path;
    await assert.rejects(render(output('Start')), { code: 'ERR_RECORDING' });
  }
});

test('line notes remain separate from code, use the book language and escape HTML', async (t) => {
  const { config, render, examples } = await setup(t);
  delete examples.recordings;
  const ordinary = await render(snippet());
  const pre = (result) => result.chapters[1].html.match(/<pre\b[^>]*>[\s\S]*?<\/pre>/u)[0];
  assert.equal(ordinary.blocks.some((item) => 'recording' in item || 'noteLines' in item), false);
  examples.notes = { 'area.py#multiply': [note, ['def area(w, h):', '<title>', '<img src=x> & text']] };
  const annotated = await render(snippet());
  assert.deepEqual(annotated.blocks.find((item) => item.kind === 'code').noteLines, [1, 2]);
  assert.equal(pre(annotated), pre(ordinary));
  const html = annotated.chapters[1].html;
  assert.match(html, /<\/pre>[\s\S]*rp-line-notes[\s\S]*Line 1[\s\S]*Line 2/u);
  assert.doesNotMatch(html, /<img|<title>/u);
  const text = (markup) => toString(unified().use(rehypeParse, { fragment: true }).parse(markup));
  assert.match(text(html), /<img src=x> & text/u);
  config.metadata.language = 'fa-IR';
  config.metadata.direction = 'rtl';
  const rtl = (await render(snippet())).chapters[1].html;
  assert.match(rtl, /rp-line-notes" dir="rtl"/u);
  assert.match(text(rtl), /خط ۲/u);
});

test('a missing, stale, repeated or ambiguous code note stops the build', async (t) => {
  const { examples, write, render } = await setup(t);
  examples.notes = { 'area.py#multiply': [note] };
  await assert.rejects(render('No excerpt.'), /No excerpt uses/u);
  await assert.rejects(render(snippet() + '\n\n' + snippet()), /Multiple excerpts/u);
  await assert.rejects(render(snippet('def area(w, h):', ' excerpt')), /exactly one/u);
  examples.notes['area.py#multiply'] = [note, note];
  await assert.rejects(render(snippet()), /exactly one/u);
  examples.notes['area.py#multiply'] = [note];
  write('examples/area.py', '# region multiply\npass\n# endregion');
  await assert.rejects(render(snippet(code, ' educational')), /exactly one/u);
  write('examples/area.py', `# region multiply\n${code}\n${code}\n# endregion`);
  await assert.rejects(render(snippet(code + '\n' + code)), /exactly one/u);
});

test('invalid recording and note settings fail configuration validation', () => {
  for (const options of [
    { recordings: [] }, { recordings: ' ' }, { selectedRows: ['abc'] },
    { notes: { key: [['one', 'two']] } }, { notes: { key: [[' ', 'two', 'three']] } },
  ]) {
    assert.throws(() => validateConfig({ ...basic, examples: { root: 'examples', ...options } }), { code: 'ERR_CONFIG_VALIDATION' });
  }
});
