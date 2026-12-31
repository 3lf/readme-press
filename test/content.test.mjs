import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, realpathSync, rmSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.mjs';
import { transformReadme } from '../src/transform.mjs';
import { prepareContentAssets, addContentStyles } from '../src/content.mjs';

const fixture = fileURLToPath(new URL('./fixtures/basic/readme-press.config.mjs', import.meta.url));
const prefix = '# Introduction\n\n# Contents\n\n# Building a reliable book\n\n';
const commit = 'abcde'.repeat(8);

function folder(t) {
  const root = mkdtempSync(join(tmpdir(), 'press-content-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

async function configFor(t) {
  const config = await loadConfig(fixture);
  config.configRoot = config.contentRoot = config.repositoryRoot = realpathSync(folder(t));
  config.sourcePath = join(config.contentRoot, 'guide.md');
  config.security.rawHtml = 'deny';
  return config;
}

test('GitHub math remains opt-in and preserves prices, code and RTL text', async (t) => {
  const config = await configFor(t);
  config.metadata.direction = 'rtl';
  const source = prefix + [
    'Price $100, $20 and $E=mc^2$. فارسی $`x_1`$ و `$unchanged$`.',
    '$$a+b$$', '$$\nx+y\n$$', '```math\n\\frac{a}{b}\n```', '```text\n$x$\n```',
  ].join('\n\n');
  const legacy = await transformReadme(source, config);
  assert.doesNotMatch(legacy.chapters[1].html, /rp-equation/);
  config.math = true;
  const result = await transformReadme(source, config);
  const { html } = result.chapters[1];
  assert.equal(html.match(/role="math"/gu).length, 5);
  assert.equal(html.match(/rp-display/gu).length, 3);
  assert.match(html, /dir="ltr" role="math" aria-label="x_1"/u);
  assert.match(html, /\$100/u);
  assert.match(html, /\$20/u);
  assert.match(html, /\$unchanged\$/u);
  assert.match(html, /\$x\$/u);
  const outputDir = folder(t);
  await prepareContentAssets({ outputDir, config, result });
  assert.ok(existsSync(join(outputDir, 'assets/katex/fonts/KaTeX_Main-Regular.woff2')));
  assert.ok(result.contentInputs.some((path) => path.endsWith('/katex.min.css')));
  assert.match(addContentStyles('<head></head>', config), /assets\/katex\/katex.min.css/u);
});

test('PowerShell commands get the same colored code panel as Bash commands', async (t) => {
  const config = await configFor(t);
  for (const [lang, code] of [['bash', 'export NAME="value"'], ['powershell', '$env:NAME = "value"']]) {
    const { chapters } = await transformReadme(prefix + '```' + lang + '\n' + code + '\n```', config);
    assert.match(chapters[1].html, new RegExp(`<div class="codeblock" dir="ltr" data-lang="${lang}">.*style="color:#`, 'su'));
  }
});

test('math errors identify their Markdown source and reject untrusted commands', async (t) => {
  const config = await configFor(t);
  config.math = true;
  for (const tex of ['\\unknown{x}', '\\href{https://example.com}{x}', '\\includegraphics{example.png}']) {
    await assert.rejects(transformReadme(prefix + `$${tex}$`, config), {
      code: 'ERR_MATH', details: { file: 'guide.md', line: 7 },
    });
  }
  await assert.rejects(transformReadme(prefix + '<script>alert(1)</script>', config), /Raw HTML is disabled/u);
});

const block = (code, marker = 'example.js#stuff') =>
  `<!-- src: ${marker} -->\n\n\x60\x60\x60js\n${code}\n\x60\x60\x60`;

async function examples(t) {
  const config = await configFor(t);
  config.examples = { root: 'examples' };
  const dir = join(config.contentRoot, 'examples');
  mkdirSync(dir);
  const code = 'throw new Error("Do not run");\nfn(1);\nfn(2);';
  const file = join(dir, 'example.js');
  writeFileSync(file, `// region stuff\n${code}\n// endregion\n`);
  const render = (markdown) => transformReadme(prefix + markdown, config, { sourceCommit: commit });
  return { config, render, file, code };
}

test('exact examples track the named region at the source commit without execution', async (t) => {
  const { config, render, file, code } = await examples(t);
  config.sourceMap = true;
  const result = await render(block(code));
  assert.equal(result.expectedLinks.find((link) => link.target.includes('example.js')).line, 7);
  const { html } = result.chapters[1];
  assert.ok(html.includes(`/blob/${commit}/examples/example.js#L2-L4`));
  assert.doesNotMatch(html, /<!-- src:/u);
  assert.ok(result.contentInputs.some((input) => input.endsWith('/examples/example.js')));
  writeFileSync(file, `\n\n// region stuff\n${code}\n// endregion\n`);
  assert.ok((await render(block(code))).chapters[1].html.includes('#L4-L6'));
  await assert.rejects(render(block(code.replace('1', '0'))), /guide\.md:7: .*differs/u);
  config.examples.ref = 'main';
  await assert.rejects(render(block(code)), /full commit ID/u);
  config.examples.ref = 'v1.2.3';
  assert.match((await render(block(code))).chapters[1].html, /blob\/v1\.2\.3\/examples/u);
});

test('exact examples and excerpts compare LF and CRLF independently in both files', async (t) => {
  const { render, file, code } = await examples(t);
  for (const fileEnd of ['\n', '\r\n']) {
    writeFileSync(file, `// region stuff\n${code}\n// endregion\n`.replaceAll('\n', fileEnd));
    for (const markdownEnd of ['\n', '\r\n']) {
      for (const mode of ['exact', 'excerpt']) {
        const sample = mode === 'exact' ? code : code.replace('fn(1);', '...');
        const markdown = block(sample, `example.js#stuff ${mode}`).replaceAll('\n', markdownEnd);
        const result = await render(markdown);
        assert.match(result.chapters[1].html, /example\.js#L2-L4/u);
        await assert.rejects(render(markdown.replace('fn(2);', 'fn(3);')), { code: 'ERR_EXAMPLE' });
      }
    }
  }
});

test('exact examples ignore shared indentation but keep relative indentation and printed lines', async (t) => {
  const { render, file } = await examples(t);
  const code = '    if (x) {\n        fn();\n    }';
  writeFileSync(file, `// region stuff\n\n${code}\n\n// endregion\n`);
  const result = await render(block(`\n${code}\n`));
  assert.match(result.chapters[1].html, /example\.js#L3-L5/u);
  await render(block('if (x) {\n    fn();\n}'));
  await assert.rejects(render(block(code.replace('        fn', '    fn'))), /differs/u);
});

test('excerpts preserve line order and teaching examples require a real destination', async (t) => {
  const { render, code } = await examples(t);
  const excerpt = (text) => render(block(text, 'example.js#stuff excerpt'));
  assert.match((await excerpt(code.replace('fn(1);', '...'))).chapters[1].html, /Excerpt/u);
  await assert.rejects(excerpt('fn(2);\n...\nfn(1);'), /in order/u);
  await assert.rejects(excerpt(code.replace('fn(1);\n', '')), /in order/u);
  await assert.rejects(excerpt('...'), /in order/u);
  const sample = await render(block('fn("sample");', 'example.js#stuff educational'));
  assert.match(sample.chapters[1].html, /Teaching example/u);
  await assert.rejects(render(block('fn()', 'example.js#missing educational')), /Missing region/u);
});

test('example paths stay in their folder and regions must be unique and complete', async (t) => {
  const { render, file, code } = await examples(t);
  const outside = join(folder(t), 'elsewhere.js');
  writeFileSync(outside, code);
  symlinkSync(outside, join(file, '..', 'alias.js'));
  for (const marker of ['../elsewhere.js', '%2e%2e/elsewhere.js', 'alias.js', outside]) {
    await assert.rejects(render(block(code, marker)), { code: 'ERR_EXAMPLE' });
  }
  await assert.rejects(render('<!-- src: example.js#stuff -->\n\nMissing'), /needs a code block/u);
  writeFileSync(file, '// region stuff\nfn(2);');
  await assert.rejects(render(block(code)), /Missing end/u);
  writeFileSync(file, '// region stuff\n// endregion\n// region stuff\n// endregion');
  await assert.rejects(render(block(code)), /Duplicate region/u);
});
