import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { unzipSync } from 'fflate';
import katex from 'katex';
import { parseCliArgs, runCli } from '../src/cli.mjs';
import { flowFormula } from '../src/epub-math.mjs';
import { runEpub } from '../src/epub.mjs';

function book(t, markdown, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'press-epub-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const configFile = join(dir, 'book.mjs');
  const source = Object.keys(markdown);
  for (const [name, body] of Object.entries(markdown)) writeFileSync(join(dir, name), body);
  const config = {
    source, metadata: { title: 'مثال & آزمایش', author: 'نویسنده', edition: '۱', language: 'fa' },
    repository: { url: 'https://example.org/book' }, ...options,
  };
  writeFileSync(configFile, `export default ${JSON.stringify(config)};`);
  return { configFile, out: join(dir, 'book.epub'), dir };
}

function open(file) {
  const bytes = readFileSync(file);
  assert.equal(bytes.readUInt32LE(), 0x04034b50);
  assert.equal(bytes.readUInt16LE(8), 0); // The first entry is uncompressed.
  assert.equal(bytes.readUInt16LE(28), 0); // No extra field.
  assert.equal(bytes.subarray(30, 58).toString(), 'mimetypeapplication/epub+zip');
  const entries = unzipSync(bytes);
  const xml = (name) => Buffer.from(entries['EPUB/' + name]).toString();
  const links = [];
  for (const name of Object.keys(entries).filter((f) => f.endsWith('.xhtml'))) {
    const doc = Buffer.from(entries[name]).toString();
    for (const [, href] of doc.matchAll(/(?:href|src)="([^"]+)"/gu)) {
      if (/^(?:https?:|mailto:)/u.test(href)) continue;
      const [target, id] = href.split('#');
      assert.ok(entries['EPUB/' + target], href);
      if (id) assert.ok(xml(target).includes(` id="${id}"`), href);
      links.push(href);
    }
  }
  return { xml, links };
}

test('EPUB uses a deterministic archive, local images, RTL chapters and distinct footnote returns', async (t) => {
  const options = book(t, {
    'a.md': '# یک\n\n[دو](b.md#second) متن[^x] باز[^x] آخر[^x-2].\n\n[^x]: اول\n\n[^x-2]: دوم',
    'b.md': '# دو\n\n<a id="second"></a>\n\n## مثال\n\n![شکل](chart.svg)\n\n```python\nif a < b:\n    run()\n```',
  });
  writeFileSync(join(options.dir, 'chart.svg'), '<svg width="5" height="8" xmlns="http://www.w3.org/2000/svg"><rect width="5" height="8"/></svg>');
  const result = await runEpub({ ...options, cover: 'chart.svg', fonts: true });
  const second = await runEpub({ ...options, cover: 'chart.svg', fonts: true, out: join(options.dir, 'copy.epub') });
  assert.equal(result.sha256, second.sha256);
  assert.equal(result.chapters, 2);
  assert.equal(result.assets, 1);
  assert.equal(result.file, 'book.epub');
  assert.ok(!JSON.stringify(result).includes(options.dir));
  const { xml, links } = open(options.out);
  assert.match(xml('book.opf'), /page-progression-direction="rtl"/u);
  assert.match(xml('book.opf'), /properties="cover-image"/u);
  assert.match(xml('book.opf'), /property="schema:accessMode">visual</u);
  assert.match(xml('book.opf'), /property="schema:accessModeSufficient">textual,visual</u);
  assert.match(xml('book.opf'), /font\/woff2/u);
  assert.match(xml('fonts.xhtml'), /SIL OPEN FONT LICENSE/iu);
  assert.match(xml('title.xhtml'), /مثال &amp; آزمایش/u);
  assert.ok(links.some((href) => href.startsWith('chapter-2.xhtml#')));
  const chapter = xml('chapter-1.xhtml');
  assert.equal((chapter.match(/epub:type="noteref"/gu) ?? []).length, 3);
  assert.equal((chapter.match(/role="doc-backlink"/gu) ?? []).length, 3);
  assert.equal((chapter.match(/epub:type="footnote"/gu) ?? []).length, 2);
  assert.match(xml('chapter-2.xhtml'), /<code dir="ltr">if a &lt; b:\n    run\(\)<\/code>/u);
  assert.match(xml('chapter-2.xhtml'), /<img src="images\/[0-9a-f]+\.png" alt="شکل"/u);
  await assert.rejects(runEpub(options), /already exists/u);
  assert.deepEqual(readFileSync(options.out), readFileSync(join(options.dir, 'copy.epub')));
});

test('a cover or decoration alone does not require visual access', async (t) => {
  const o = book(t, { 'a.md': '# A\n\n![](rule.svg)' });
  writeFileSync(join(o.dir, 'rule.svg'), '<svg width="40" height="2" xmlns="http://www.w3.org/2000/svg"><rect width="40" height="2"/></svg>');
  for (const markdown of ['# A', '# A\n\n![](rule.svg)']) {
    writeFileSync(join(o.dir, 'a.md'), markdown);
    const out = join(o.dir, markdown.length + '.epub');
    const result = await runEpub({ ...o, out, cover: 'rule.svg' });
    assert.equal(result.assets, 1);
    const { xml } = open(out);
    assert.doesNotMatch(xml('book.opf'), /property="schema:accessMode">visual</u);
    assert.match(xml('book.opf'), /property="schema:accessModeSufficient">textual</u);
    if (markdown.includes('!')) assert.match(xml('chapter-1.xhtml'), /<img [^>]*alt=""/u);
  }
  writeFileSync(join(o.dir, 'a.md'), '# A\n\n<img src="rule.svg">');
  await runEpub(o);
  assert.match(open(o.out).xml('chapter-1.xhtml'), /alt="تصویر"/u);
});

test('EPUB CLI exports local MathML and reports errors before publication', async (t) => {
  const o = book(t, { 'math.md': '# Math\n\n$`p_{\\max}`$\n\n```math\n\\frac{a}{b}\n```' }, { math: true });
  const args = ['epub', '--config', o.configFile, '--out', o.out, '--release-version', 'v1.2.3'];
  assert.equal(parseCliArgs(args).math, 'mathml');
  const logs = [];
  await runCli(args, { log(value) { logs.push(JSON.parse(value)); } });
  assert.equal(logs.length, 1);
  assert.equal(logs[0].releaseVersion, 'v1.2.3');
  const { xml } = open(o.out);
  assert.match(xml('book.opf'), /properties="mathml"/u);
  assert.doesNotMatch(xml('book.opf'), /property="schema:accessMode">visual</u);
  assert.match(xml('chapter-1.xhtml'), /<mfrac>/u);
  assert.match(xml('chapter-1.xhtml'), /<msub><mi>p<\/mi><mrow>/u);
  assert.doesNotMatch(xml('chapter-1.xhtml'), /<script|<style/iu);
});

test('a wide formula becomes complete MathML parts with the same elements in the same order', () => {
  const render = (tex, displayMode) => katex.renderToString(tex, { displayMode, output: 'mathml' })
    .replace(/^<span class="katex">|<\/span>$/gu, '');
  const elements = (markup) => markup.replaceAll('&#x3C;', '&lt;').replaceAll('&gt;', '>')
    .replace(/<\/?(?:math|semantics|mrow)\b[^>]*>|<annotation.*?<\/annotation>| form="infix"/gsu, '');
  const parts = (tex, display) => flowFormula(render(tex, display), display).markup.match(/<math.*?<\/math>/gsu);
  // Each ¦ is a cut. The fragments between the cuts are the expected parts.
  for (const [display, source] of [
    [true, String.raw`L(N, D) = E + \frac{A}{N^\alpha} + \frac{B}{D^\beta}`],
    [true, String.raw`\text{score} = |q|\,|k|\,\cos\big((\alpha + m) - (\beta + n)\big) ¦= |q|\,|k|\,\cos(\alpha - \beta)`],
    [true, String.raw`x = (-1)^s ¦\times 2^{e - 127} ¦\times \left(1 + \frac{f}{128}\right)`],
    [true, String.raw`-\text{the first part} ¦+ 2 \times 3 ¦+ \text{second} ¦= -\text{long result}`],
    [true, String.raw`w = \left(\text{one long part} + \text{another long part} + \text{the third part}\right)`],
    [true, String.raw`\text{some set} ¦\stackrel{\text{def}}{=} 1000! ¦+ \text{a long part} ¦+ \text{other}`],
    [false, String.raw`512 + 3 \times 1000 ¦= 3512`],
    [false, String.raw`[0.348, 0.246, ¦0.191, 0.130, ¦0.085]`],
  ]) {
    const found = parts(source.replaceAll('¦', ''), display);
    assert.deepEqual(found.map(elements), source.split('¦').map((tex) => elements(render(tex, display))), source);
    if (found.length === 1) assert.match(found[0], /<annotation encoding="application\/x-tex">/u);
  }
  // A sign keeps its space at the start of a part. The first sign of a formula has none.
  const signs = (tex, display) => parts(tex, display).join('').match(/<mo[^>]*>[−+=](?=<\/mo>)/gu);
  assert.deepEqual(signs(String.raw`-\text{the first part} + \text{second long part} = -\text{result}`, true),
    ['<mo>−', '<mo form="infix">+', '<mo form="infix">=', '<mo>−']);
  assert.deepEqual(signs('[-0.3333, +0.6667, -0.3333]', false), ['<mo>−', '<mo form="infix">+', '<mo form="infix">−']);
  // Two formulas in one block have a space that disappears at the end of a line.
  const { markup, style } = flowFormula(render(String.raw`\text{first} = 12.5 \qquad\Rightarrow\qquad \text{second} = 0.25`, true), true);
  assert.match(markup, /<\/math><\/bdi> <bdi dir="ltr"><math[^>]*><mo>⇒/u);
  assert.match(style, /^--width:[\d.]+;word-spacing:1.75em$/u);
});

test('an EPUB formula has a thin space beside a function name, but not before a bracket', () => {
  for (const [tex, expected, extra] of [
    [String.raw`\ln n`, 'ln_n', 1], [String.raw`2\ln 2`, '2_ln_2', 2], [String.raw`\ln\ln n`, 'ln_ln_n', 2], [String.raw`a = -\log_2 n`, 'a=−log2_n', 1],
    [String.raw`\max_i x_i`, 'maxi_xi', 1], [String.raw`\frac{\ln n}{2}`, 'ln_n2', 0.72], [String.raw`\operatorname*{arg\,max}_x f`, 'arg\u2009maxx_f', 1],
    [String.raw`(a)\ln\frac{(a)}{b}`, '(a)_ln_(a)b', 2], [String.raw`\min(a, b)`, 'min(a,b)', 0], [String.raw`\exp\left(x\right)`, 'exp(x)', 0],
    [String.raw`\min\,x`, 'min\u2009x', 0], ['x^2 + y', 'x2+y', 0],
  ]) {
    const markup = katex.renderToString(tex, { output: 'mathml', throwOnError: true }).replace(/^<span class="katex">|<\/span>$/gu, '');
    const { markup: result, width } = flowFormula(markup, false);
    const spaces = '<mspace width="0.17em"></mspace>';
    assert.equal(result.replace(/<annotation.*<\/annotation>/u, '').replaceAll(spaces, '_').replace(/<[^>]*>|[\u2061\u2063]/gu, ''), expected, tex);
    assert.equal(result.replaceAll(spaces, ''), markup, tex); // Nothing else changes.
    const plain = flowFormula(markup.replaceAll('\u2061', ''), false).width;
    assert.ok(Math.abs(width - plain - extra * 0.17) < 1e-9, tex); // The estimate counts the spaces.
  }
});

test('EPUB records the longest word of each table column, also below a title above all columns', async (t) => {
  const o = book(t, { 'a.md': ['# Tables',
    '| Model | Size |\n|---|---|\n| gpt-oss-20b | 131,072 |\n| `a_long_file_name.py` | $`1024 \\times 768`$ |',
    '<table><tr><td colspan="2">A long title</td></tr><tr><td>One</td><td>131,072 GiB</td></tr></table>',
    '<table><tr><td rowspan="2">Two rows</td><td>One</td></tr><tr><td>Two</td></tr></table>',
    '<table><tr><td>One <table><tr><td>inside</td></tr></table></td></tr></table>',
  ].join('\n\n') }, { math: true });
  await runEpub(o);
  const doc = open(o.out).xml('chapter-1.xhtml');
  const cells = [...doc.matchAll(/<(table|t[dh])\b(?:[^>]* style="([^"]*)")?/gu)];
  assert.deepEqual(cells.map(([, tag, style = '']) => `${tag} ${style}`.trim()), [
    'table --width:13.8', 'th --column:8.8', 'th --column:5.9', 'td', 'td', 'td', 'td', // The file name counts as 8em.
    'table --width:9.4', 'td', 'td --column:2.8', 'td --column:7.2', // An amount and its unit count as one word.
    'table', 'td', 'td', 'td',
    'table --width:3.8', 'td --column:4.1', 'table', 'td',
  ]);
  assert.doesNotMatch(doc, /tabindex/u);
});

test('a small picture in an EPUB table keeps its size, and an icon has one size', async (t) => {
  const o = book(t, { 'a.md': ['# A', '| Name | Speed |', '|---|---|',
    '| One | 67<br><img src="chart.svg" width="4" height="7" alt=""> |',
    '| Two | 794<br><img src="chart.svg" width="98" height="7" alt=""> |',
    '| <img src="chart.svg" width="36" height="36" alt=""> | <img src="chart.svg" width="13" height="13" alt=""><img src="chart.svg" width="13" height="13" alt=""> |',
    '', '<table><tr><td><img align="right" src="chart.svg" width="36" height="36" alt=""> Text</td></tr></table>',
  ].join('\n') });
  writeFileSync(join(o.dir, 'chart.svg'), '<svg width="8" height="8" xmlns="http://www.w3.org/2000/svg"><rect width="8" height="8"/></svg>');
  await runEpub(o);
  const doc = open(o.out).xml('chapter-1.xhtml');
  const pictures = [...doc.matchAll(/<img src="[^"]+" alt="" ([^>]+) \/>/gu)].map(([, attributes]) => attributes);
  const dot = 'style="width:0.8125em;height:0.8125em"';
  assert.deepEqual(pictures, ['style="width:0.25em;height:0.4375em"', 'style="width:6.125em;height:0.4375em"', 'class="small"', dot, dot, 'class="small right"']);
  assert.match(doc, /--column:6\.9">/u); // The second column has room for its longest bar.
  assert.match(doc, /<td style="--column:5\.6" class="box"><img[^>]*class="small right"/u); // An icon and the first word stand on one line.
});

test('EPUB records the width of a text table, but not of code, Persian text or two rows', async (t) => {
  const table = ['model     loss    time', 'small     2.31    10 s', 'large     1.87    95 s'];
  const code = ['a = 1  # one', 'b = 2  # two', 'c = 3  # three'];
  const persian = ['مدل  خطا', 'کوچک  ۲', 'بزرگ  ۱'];
  const fences = [['', table], ['text', ['A title above the table', ...table]], ['python', code], ['text', persian], ['text', table.slice(1)]];
  const o = book(t, { 'a.md': ['# A', ...fences.map(([lang, lines]) => `\`\`\`${lang}\n${lines.join('\n')}\n\`\`\``)].join('\n\n') });
  await runEpub(o);
  const blocks = [...open(o.out).xml('chapter-1.xhtml').matchAll(/<pre dir="\w+"([^>]*)>/gu)].map(([, attributes]) => attributes);
  const marked = ' style="--width:13.2" class="columns"';
  assert.deepEqual(blocks, [marked, marked, '', '', '']);
});

test('EPUB keeps relative links for a single source on the requested revision', async (t) => {
  const o = book(t, {
    'guide.md': '# Intro\n\n# Contents\n\n# Start\n\n[Data](values.txt)',
  }, {
    source: 'guide.md', metadata: { title: 'Guide', language: 'en', author: 'Lee', edition: '1' },
    structure: { introHeading: 'Intro', githubTocHeading: 'Contents', parts: [{ title: 'Part', startHeading: 'Start' }] },
  });
  writeFileSync(join(o.dir, 'values.txt'), '1');
  const sha = 'a'.repeat(40);
  await runEpub({ ...o, sourceCommit: sha });
  const { xml } = open(o.out);
  assert.match(xml('book.opf'), /page-progression-direction="ltr"/u);
  assert.ok(xml('chapter-2.xhtml').includes(`https://example.org/book/blob/${sha}/values.txt`));
});

test('EPUB cannot load remote images, expose arbitrary local bytes or overwrite a symlink', async (t) => {
  for (const [value, error] of [
    ['![photo](https://example.org/photo.png)', /blocked by security/u],
    ['![photo](../private.png)', /escapes/u],
    ['![photo](a.md)', /image format/u],
    ['[dead](#missing)', /No printed target/u],
  ]) {
    const opts = book(t, { 'a.md': '# Start\n\n' + value }, { security: { network: 'trusted' } });
    await assert.rejects(runEpub(opts), error);
    assert.equal(existsSync(opts.out), false);
  }
  const o = book(t, { 'a.md': '# Start' });
  symlinkSync(o.configFile, o.out);
  await assert.rejects(runEpub(o), /already exists/u);
  assert.match(readFileSync(o.configFile, 'utf8'), /^export default/u);
});

test('trusted author HTML cannot transfer active content into the EPUB', async (t) => {
  const o = book(t, {
    'one.md': '# One\n\n<script>window.fail()</script>\n\n<p onclick="unsafe()">Keep this</p>',
  }, { security: { rawHtml: 'trusted' } });
  await runEpub(o);
  const { xml } = open(o.out);
  assert.match(xml('chapter-1.xhtml'), /Keep this/u);
  assert.doesNotMatch(xml('chapter-1.xhtml'), /script|onclick|window\.fail|unsafe\(\)/iu);
});

test('EPUB titles, contents and sentences keep the order of Latin words in Persian text', async (t) => {
  const title = 'بلوک Transformer؛ Attention، RMSNorm و SwiGLU';
  const o = book(t, { 'a.md': [
    `# ${title}`, '', '## روش Muon، muP و FP8', '', 'می‌شه $`2 + 3`$ KiB. توی کارت جا داره.', '',
    'Read the guide. Then run the tests.', '', '## وقتی مدل خراب می‌شه (Model Collapse)', '',
    'خطا (Loss = 2) و تابع `f(x)` و get(x) بمونه.',
  ].join('\n') }, { math: true });
  await runEpub(o);
  const { xml } = open(o.out);
  const marked = (value) => value.replace(/[A-Za-z][A-Za-z0-9]*/gu, (word) => `<bdi>${word}</bdi>`);
  const plain = (value) => value.replace(/<bdi [^>]*>/gu, '<bdi>');
  const chapter = plain(xml('chapter-1.xhtml')), nav = plain(xml('nav.xhtml'));
  assert.ok(chapter.includes(`<title>${title}</title>`));
  assert.ok(chapter.includes(`>${marked(title)}</h1>`));
  assert.ok(nav.includes(`>${marked(title)}</a>`));
  assert.ok(nav.includes(`>${marked('روش Muon، muP و FP8')}</a>`));
  assert.ok(chapter.includes(' <bdi>KiB</bdi>. توی کارت'));
  assert.ok(chapter.includes('<p><bdi>Read the guide. Then run the tests.</bdi></p>'));
  assert.match(chapter, /خراب می‌شه \(<bdi>Model Collapse<\/bdi>\)<.*<\/h2>/u);
  assert.ok(nav.includes('خراب می‌شه (<bdi>Model Collapse</bdi>)</a>'));
  assert.match(chapter, /خطا \(<bdi>Loss = 2<\/bdi>\) و تابع .*f\(x\)<\/code> و <bdi>get\(x\)<\/bdi> بمونه/u);
});

test('an EPUB keeps each Persian piece of code and output in its place, and a copy is equal to the source', async (t) => {
  const python = 'DAYS = ["دوشنبه", "سه‌شنبه"]\nprint("نرخ نداریم.")  # a < b';
  const output = 'توکن  سلام\nطول   2';
  const prompt = ['', 'به پوشه `legacy/` دست نزن.', '', 'python -m pytest -q', 'به «Hi, where’s my order?» جواب بده.'].join('\n');
  const o = book(t, { 'a.md': ['# A', '```python', python, '```', '', '<div dir="ltr">', '', '```', output, '```', '', '</div>', '',
    '```text', prompt, '```', '', 'بگو `کار دیر می‌شه.` و `x = "سلام."` و `f(x)`.'].join('\n') });
  await runEpub(o);
  const chapter = open(o.out).xml('chapter-1.xhtml');
  const fences = [...chapter.matchAll(/<pre [^]*?<\/pre>/gu)].map(([html]) => html);
  const text = (html) => html.replace(/<[^>]*>/gu, '').replaceAll('&lt;', '<').replaceAll('&#x3C;', '<');
  assert.deepEqual(fences.map(text), [python, output, prompt]);
  const pieces = (html) => [...html.matchAll(/<bdi dir="(\w+)"[^>]*>([^<]*)<\/bdi>/gu)].map(([, direction, value]) => `${direction} ${value}`);
  assert.deepEqual(fences.map(pieces), [
    ['rtl دوشنبه', 'rtl سه‌شنبه', 'rtl نرخ نداریم.'],
    ['rtl توکن', 'rtl سلام', 'rtl طول'],
    ['ltr `legacy/`', 'ltr python -m pytest -q', 'ltr Hi, where’s my order?'],
  ]);
  assert.deepEqual(fences.map((html) => html.match(/<pre dir="(\w+)">(<code dir="ltr">)?/u).slice(1)), [
    ['ltr', '<code dir="ltr">'], ['ltr', '<code dir="ltr">'], ['rtl', undefined], // A prompt is text, not code.
  ]);
  assert.match(chapter, /بگو <code dir="rtl">کار دیر می‌شه\.<\/code> و <code dir="ltr">x = "<bdi dir="rtl">سلام\.<\/bdi>"<\/code> و <code dir="ltr">f\(x\)</u);
});

test('an English line, a Latin term or a phrase with an apostrophe is one run in a Persian EPUB page', async (t) => {
  const o = book(t, { 'a.md': ["# متن Let's build GPT",
    'It is with the courier, and we expect it [tomorrow](https://example.org).',
    'مدل LLM (Large Language Model) و تقطیر (Distillation) رو ببین.',
    '| اصطلاح | حافظه |\n|---|---|\n| LLM (Large Language Model)<br>مدل زبانی | ۲۴ GiB |',
  ].join('\n\n') });
  await runEpub(o);
  const { xml } = open(o.out);
  const marked = (html) => html.replace(/<bdi dir="ltr"[^>]*>/gu, '⟨').replaceAll('</bdi>', '⟩');
  const chapter = marked(xml('chapter-1.xhtml'));
  for (const expected of [
    "متن ⟨Let's build GPT⟩</h1>",
    '<p>⟨It is with the courier, and we expect it <a href="https://example.org/">tomorrow</a>.⟩</p>',
    '<p>مدل ⟨LLM (Large Language Model)⟩ و تقطیر (⟨Distillation⟩) رو ببین.</p>',
    '<td>⟨LLM (Large Language Model)⟩<br />مدل زبانی</td>',
    '<td>⟨۲۴⟩<span class="keep"> </span>⟨GiB⟩</td>', // A Persian amount reads from right to left.
  ]) assert.ok(chapter.includes(expected), expected);
  assert.ok(marked(xml('nav.xhtml')).includes("متن ⟨Let's build GPT⟩</a>"));
});

test('an EPUB gives a code line and its note the same number, and the link shows only the file name', async (t) => {
  const code = ['def area(w, h):', '    return w * h', '', 'print("سطح", area(2, 3))'].join('\n');
  const ref = 'a'.repeat(40);
  const notes = { 'area.py#sample': [['print("سطح", area(2, 3))', 'خروجی', 'عدد ۶.'], ['return w * h', 'ضرب', 'دو ضلع.']] };
  const o = book(t, { 'a.md': `# A\n\n<!-- src: area.py#sample -->\n\`\`\`python\n${code}\n\`\`\`` }, { examples: { root: '.', ref, notes } });
  writeFileSync(join(o.dir, 'area.py'), `# region sample\n${code}\n# endregion sample\n`);
  await runEpub(o);
  const chapter = open(o.out).xml('chapter-1.xhtml');
  assert.ok(chapter.includes(`href="https://example.org/book/blob/${ref}/area.py#L2-L5">area.py</a>`));
  const [fence] = chapter.match(/<pre [^]*?<\/pre>/u);
  assert.equal(fence.replace(/<[^>]*>/gu, ''), code); // The numbers come from the style sheet.
  const marks = fence.split('\n').map((line) => line.match(/<span data-note="([^"]+)"><\/span>(?:<\/code><\/pre>)?$/u)?.[1]);
  assert.deepEqual(marks, [undefined, '۱', undefined, '۲']);
  const text = [...chapter.matchAll(/<p data-note="([^"]+)">(.*?)<\/p>/gu)].map(([, number, note]) => [number, note.replace(/<(?!\/?span)[^>]*>/gu, '')]);
  assert.deepEqual(text, [ // A reader without the style sheet still sees the line number.
    ['۱', '<span class="rp-line">خط ۲ · </span>ضرب دو ضلع.'], ['۲', '<span class="rp-line">خط ۴ · </span>خروجی عدد ۶.'],
  ]);
});

test('an EPUB uses the numerals of the book in lists, and short pairs stay on one line', async (t) => {
  const fence = '```sh\nvllm --max-num-seqs 8\n```';
  const text = 'یعنی $`x = 2`$. بعد « توکن» و « the» با `vllm --max-num-seqs 8` و ۲۴ GiB و ۳ GPU.\n\n| چی | کجا |\n|---|---|\n| ۱۴٫۹۶ GiB | فصل\u00a0۱ |';
  for (const language of ['fa', 'en']) {
    const o = book(t, { 'a.md': `# با ۲۴ GiB\n\n1. One\n\n${text}\n\n${fence}` }, { math: true, metadata: { title: 'A', author: 'Lee', edition: '1', language } });
    await runEpub({ ...o, fonts: true, releaseVersion: 'v1.0.0' });
    const { xml } = open(o.out), persian = language === 'fa';
    assert.equal(/^ol \{ list-style-type: persian; \}$/mu.test(xml('style.css')), persian);
    assert.ok(xml('title.xhtml').includes(persian ? '<p><a href="fonts.xhtml">مجوز فونت‌ها</a></p>' : '<p><a href="fonts.xhtml" lang="en">Font licenses</a></p>'));
    assert.ok(xml('title.xhtml').includes('<p><bdi dir="ltr">v1.0.0</bdi></p>')); // The version starts at the side of the other lines.
    const chapter = xml('chapter-1.xhtml');
    const space = '<span class="keep"> </span>';
    assert.doesNotMatch(xml('nav.xhtml'), /class="keep"/u); // An empty span is not valid there.
    for (const part of [`بعد «${space}توکن» و «${space}<bdi`, '<code dir="ltr">vllm <span class="keep">--m</span>ax-num-seqs 8</code> و']) assert.ok(chapter.includes(part), part);
    assert.equal(chapter.match(new RegExp(`[۴۶]</bdi>${space}<bdi [^>]*>GiB</bdi>`, 'gu')).length, 3);
    assert.match(chapter, /<bdi [^>]*>۳<\/bdi> <bdi [^>]*>GPU<\/bdi>/u); // This is not a unit.
    assert.match(chapter, /<span class="stop"><bdi class="formula"(?:(?!<\/math>).)*<\/math><\/bdi>\.<\/span> بعد/u);
    assert.ok(chapter.includes('<code dir="ltr">vllm --max-num-seqs 8</code></pre>')); // A block of code does not change.
    assert.match(chapter, /<th scope="col" style="--column:6\.0">چی<\/th>\s*<th scope="col" style="--column:3\.9">کجا/u); // Both pairs count as one word.
  }
});

test('single-file EPUB maps duplicate web names to the correct text and the contents', async (t) => {
  const o = book(t, { 'guide.md': [
    '# Intro', '', '[Contents](#quiz) [First](#quiz-1) [Last](#quiz-2) [Title](#rp-contents)', '',
    '# Quiz', '', '# Start', '', '## Quiz', '', 'First topic.', '', '## Quiz', '', 'Last topic.', '', '## RP Contents',
  ].join('\n') }, {
    source: 'guide.md',
    structure: { introHeading: 'Intro', githubTocHeading: 'Quiz', parts: [{ title: 'Part', startHeading: 'Start' }] },
  });
  await runEpub(o);
  const { xml } = open(o.out);
  const targets = [...xml('chapter-2.xhtml').matchAll(/<h2 id="([^"]+)"/gu)].map((m) => 'chapter-2.xhtml#' + m[1]);
  assert.equal(targets.length, 3);
  assert.deepEqual([...xml('chapter-1.xhtml').matchAll(/<a href="([^"]+)"/gu)].map((m) => m[1]), ['nav.xhtml#toc', ...targets]);
});
