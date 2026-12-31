import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { unzipSync } from 'fflate';
import puppeteer from 'puppeteer';
import sharp from 'sharp';
import { stylesheet } from '../src/epub-style.mjs';
import { runBuild } from '../src/build.mjs';
import { runEpub } from '../src/epub.mjs';
import { mathAssets } from '../src/math.mjs';

test('EPUB links to confirmed PDF page starts and rejects a stale reference', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'press-reading-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const configFile = join(dir, 'guide.mjs');
  const manifestPath = join(dir, 'dist/manifest.json');
  const book = {
    metadata: { title: 'Examples', author: 'Lee', edition: '2', language: 'en' },
    source: ['a.md', 'b.md'], math: true, repository: { url: 'https://example.com/guide' },
  };
  writeFileSync(configFile, `export default ${JSON.stringify(book)};`);
  writeFileSync(join(dir, 'a.md'), '# Example\n\nTry $x_2$.[^1] Repeat.[^1]\n\n[^1]: A note.');
  writeFileSync(join(dir, 'b.md'), '# Answer\n\n[Back](a.md#example)');
  const options = { configFile, releaseVersion: 'v2.0.0', quality: 'normal' };
  const manifest = await runBuild(options);
  const out = join(dir, 'reader.epub');
  const receipt = await runEpub({ ...options, out, manifestPath, math: 'image' });
  const archive = unzipSync(readFileSync(out));
  const read = (name) => Buffer.from(archive['EPUB/' + name]).toString();
  const nav = read('nav.xhtml');
  assert.match(nav, /<nav epub:type="page-list"[^>]* hidden="hidden"/u);
  assert.doesNotMatch(nav, /<nav epub:type="toc"[^>]* hidden/u);
  const refs = [...nav.matchAll(/href="(chapter-\d+.xhtml)#page-(\d+)">(\d+)<\/a>/gu)];
  assert.equal(receipt.pages, refs.length);
  assert.ok(refs.length >= 2);
  for (const [, chapter, page, label] of refs) {
    assert.equal(Number(page) - 1, Number(label)); // Skip the cover.
    assert.ok(read(chapter).includes(`id="page-${page}"`));
    assert.match(read(chapter), /role="doc-pagebreak"/u);
  }
  assert.match(read('book.opf'), /property="source-of">pagination/u);
  assert.ok(read('book.opf').includes(manifest.outputs.normal.sha256));
  assert.doesNotMatch(read('book.opf'), /properties="mathml"/u);
  assert.match(read('book.opf'), /property="schema:accessMode">visual</u);
  assert.match(read('book.opf'), /property="schema:accessModeSufficient">textual,visual</u);
  const [, image] = read('chapter-1.xhtml').match(/<img src="([^"]+\.png)" alt="x_2"/u);
  assert.equal(Buffer.from(archive['EPUB/' + image]).readUInt32BE(), 0x89504E47);
  const next = { ...options, manifestPath, out: join(dir, 'stale.epub') };
  await assert.rejects(runEpub({ ...next, releaseVersion: 'v1.0.0' }), /does not match/u);
  appendFileSync(join(dir, 'b.md'), '\n\nA new sentence.');
  await assert.rejects(runEpub(next), /does not match/u);
  appendFileSync(join(dir, 'dist', manifest.outputs.normal.pdf), 'changed');
  await assert.rejects(runEpub(next), /reference PDF changed/u);
  assert.equal(existsSync(next.out), false);
});

test('EPUB page links ignore invisible fragments and require a known cover count', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'press-pages-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const configFile = join(dir, 'book.mjs');
  const manifestPath = join(dir, 'dist/manifest.json');
  const book = {
    metadata: { title: 'Pages', author: 'Lee', edition: '1', language: 'en' },
    source: ['a.md', 'b.md'], cover: { enabled: false }, repository: { url: 'https://example.com/guide' },
  };
  writeFileSync(configFile, 'export default ' + JSON.stringify(book));
  writeFileSync(join(dir, 'a.md'), '# First\n\nOne.');
  writeFileSync(join(dir, 'b.md'), '# Second\n\nTwo.');
  const manifest = await runBuild({ configFile, quality: 'normal' });
  const info = manifest.outputs.normal.sourceMap;
  const mapPath = join(dir, 'dist', info.file);
  const map = JSON.parse(readFileSync(mapPath));
  const save = () => {
    const json = JSON.stringify(map);
    writeFileSync(mapPath, json);
    info.sha256 = createHash('sha256').update(json).digest('hex');
    writeFileSync(manifestPath, JSON.stringify(manifest));
  };
  const [first, second] = map.blocks.filter((block) => block.kind === 'heading');
  const page = first.pages[0];
  const nextPage = second.pages[0];
  assert.ok(nextPage > page);
  // Layout can leave an empty copy of the next heading on the preceding page.
  second.pages.unshift(page);
  second.boxes.unshift({ ...second.boxes[0], page, y: 0, height: 0 });
  save();
  const out = join(dir, 'book.epub');
  await runEpub({ configFile, manifestPath, out });
  const nav = Buffer.from(unzipSync(readFileSync(out))['EPUB/nav.xhtml']).toString();
  assert.ok(nav.includes('href="chapter-1.xhtml#page-' + page + '">' + page + '</a>'));
  assert.ok(nav.includes('href="chapter-2.xhtml#page-' + nextPage + '">' + nextPage + '</a>'));
  delete map.coverPages;
  save();
  const stale = join(dir, 'old.epub');
  await assert.rejects(runEpub({ configFile, manifestPath, out: stale }), /Rebuild.*cover/u);
  assert.equal(existsSync(stale), false);
});

test('EPUB covers keep their proportions when a reader starts with a short frame', async (t) => {
  const browser = await puppeteer.launch({ args: process.env.CI ? ['--no-sandbox'] : [] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const art = '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="1600"></svg>';
  await page.setContent(`<!doctype html><style>${stylesheet}</style>
    <body class="cover"><img src="data:image/svg+xml,${encodeURIComponent(art)}" alt="Cover"></body>`);
  for (const width of [390, 1280]) {
    // A reader in scroll mode measures the content before it sets the frame height.
    await page.setViewport({ width, height: 30 });
    const [w, h] = await page.evaluate(async () => {
      const image = document.images[0];
      await image.decode();
      return [image.width, image.height];
    });
    assert.ok(w >= 300 && w <= width, `Cover width ${w} at ${width}px`);
    assert.ok(h <= 780);
    assert.ok(Math.abs(w - 0.75 * h) <= 1);
  }
});

// Open the first chapter of a new EPUB as a reader does: the real XHTML with its style sheet.
async function openChapter(t, markdown, { language = 'en', config = {}, files = {}, ...options } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'press-page-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const configFile = join(dir, 'book.mjs');
  writeFileSync(configFile, 'export default ' + JSON.stringify({
    metadata: { title: 'Pages', author: 'Lee', edition: '1', language },
    source: ['a.md'], math: true, repository: { url: 'https://example.com/guide' }, ...config,
  }));
  for (const [name, text] of Object.entries({ ...files, 'a.md': '# A\n\n' + markdown })) writeFileSync(join(dir, name), text);
  const out = join(dir, 'book.epub');
  await runEpub({ configFile, out, ...options });
  for (const [name, bytes] of Object.entries(unzipSync(readFileSync(out)))) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), bytes);
  }
  const browser = await puppeteer.launch({ args: process.env.CI ? ['--no-sandbox'] : [] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(pathToFileURL(join(dir, 'EPUB/chapter-1.xhtml')).href);
  // Use one font, so that the widths are the same on each computer.
  await page.evaluate(async (data) => {
    document.fonts.add(await new FontFace('Test', `url(data:font/woff2;base64,${data})`).load());
    document.head.insertAdjacentHTML('beforeend', '<style id="page"></style>');
  }, readFileSync(mathAssets().get('fonts/KaTeX_Main-Regular.woff2')).toString('base64'));
  return page;
}

// Set the page width and the text size as a reader does. Use CSS columns as pages.
async function setPage(page, width, size, columns) {
  await page.setViewport({ width, height: 600 });
  await page.evaluate((css) => { document.getElementById('page').textContent = css; },
    `math, table { font-family: Test; } html { font-size: ${size}%; } body { margin: 0; }`
      + (columns ? `body { height: 600px; columns: ${width}px; column-gap: 0; column-fill: auto; }` : ''));
}

test('EPUB formulas fit a narrow page at each text size without a sideways scroll', async (t) => {
  const formulas = [
    String.raw`\text{cache} = 2 \times 32 \times 8 \times 128 \times 2 = 131{,}072\ \text{bytes} = 128\ \text{KiB}`,
    String.raw`\text{first} = 12.5 \times 4096 \qquad \text{second} = 0.25 \times 65536 \qquad \text{third} = 1024`,
    String.raw`\frac{4.74 \times 10^9\ \text{tokens}}{5000\ \text{tokens per second} \times 86400\ \text{seconds per day}} = 11\ \text{days}`,
    String.raw`\left(\frac{1.5 \times 10^9 + 2.5 \times 10^9 + 3.5 \times 10^9}{4096 \times 4096}\right)^2`,
  ];
  const page = await openChapter(t, [...formulas.map((tex) => `\`\`\`math\n${tex}\n\`\`\``),
    'The sum $`512 \\times 4.5 / 8 + 128 \\times 4.25 / 8 = 288 + 68 = 356`$ is in the text.',
    '> The ratio $`(10.2 - 1) / (32 - 1) \\approx 0.3`$ is in a box.',
    '| A long column title | Result | A second long title |\n|---|---|---|\n| Some words in a cell | $`1024 \\times 768`$ | More words in a cell |',
  ].join('\n\n'));
  // Return the formulas with content outside their block, and the lines of the first formula.
  const layout = () => page.evaluate(() => {
    const outside = [...document.querySelectorAll('.formula')].filter((formula) => {
      const pages = [...formula.closest('.equation, p, td').getClientRects()];
      return [...formula.querySelectorAll('mn, mo, mtext, mfrac')].some((node) => {
        const { left, right, top, bottom } = node.getBoundingClientRect();
        return !pages.some((r) => left >= r.left - 1 && right <= r.right + 1 && top >= r.top - 1 && bottom <= r.bottom + 1);
      });
    });
    const signs = [...document.querySelector('.equation').querySelectorAll('mo')].filter((node) => node.textContent === '=');
    return { outside: outside.map((formula) => formula.textContent), lines: new Set(signs.map((node) => node.getBoundingClientRect().top)).size };
  });
  for (const columns of [false, true]) {
    for (const size of [100, 150, 200]) {
      for (const width of [306, 390, 744]) {
        await setPage(page, width, size, columns);
        const { outside, lines } = await layout();
        assert.deepEqual(outside, [], `${width}px at ${size}%, ${columns ? 'pages' : 'scroll'}`);
        if (width === 306) assert.ok(lines > 1);
        if (width === 744 && size === 100) assert.equal(lines, 1);
      }
    }
  }
});

test('EPUB tables continue on the next page, and a narrow page keeps their words and numbers whole', async (t) => {
  const row = '| SimPO | 1,048,576 | Compress each value of the cache | [long_context_benchmark.py](https://example.com) | 163,840 |\n';
  const page = await openChapter(t, '| Method | Context | What changes | Script | Limit |\n|---|---|---|---|---|\n' + row.repeat(16));
  // Some readers use this rule. Then a browser does not make a column narrower than a long link.
  await page.evaluate(() => document.head.insertAdjacentHTML('afterbegin', '<style>a { overflow-wrap: break-word; }</style>'));
  for (const columns of [false, true]) {
    for (const size of [100, 150, 200]) {
      for (const width of [306, 390, 744]) {
        await setPage(page, width, size, columns);
        const { words, outside, broken } = await page.evaluate((width, columns) => {
          const range = document.createRange(), outside = new Set(), broken = new Set();
          const cells = document.createTreeWalker(document.querySelector('table'), NodeFilter.SHOW_TEXT);
          let words = 0;
          while (cells.nextNode()) {
            for (const { index, 0: word } of cells.currentNode.data.matchAll(/\S+/gu)) {
              range.setStart(cells.currentNode, index);
              range.setEnd(cells.currentNode, index + word.length);
              const boxes = [...range.getClientRects()];
              words += 1;
              if (new Set(boxes.map(({ top }) => top)).size > 1) broken.add(word);
              if (boxes.some(({ left, right, top, bottom }) => {
                const start = columns ? Math.floor((left + right) / 2 / width) * width : 0;
                return left < start - 1 || right > start + width + 1 || (columns && (top < 0 || bottom > 600));
              })) outside.add(word);
            }
          }
          return { words, outside: [...outside], broken: [...broken] };
        }, width, columns);
        assert.equal(words, 6 + 16 * 10);
        const label = `${width}px at ${size}%, ${columns ? 'pages' : 'scroll'}`;
        assert.deepEqual(outside, [], label);
        if (size === 100) assert.deepEqual(broken.filter((word) => !word.includes('_')), [], label);
      }
    }
  }
});

test('EPUB text tables get a smaller font on a phone only if their rows then fit, and code does not change', async (t) => {
  const table = (cells) => [1, 2, 3].map((n) => `row ${n}` + `${n}.25`.padStart(9).repeat(cells)).join('\n');
  const code = 'first = 1  # one\nsecond = 2  # two\nthird = 3  # three';
  const markdown = ['```text', table(6), '```', '', '```text', table(10), '```', '', '```python', code, '```'].join('\n');
  for (const fonts of [false, true]) {
    const page = await openChapter(t, markdown, { fonts });
    const blocks = async (width, size) => {
      await page.setViewport({ width, height: 700 });
      return page.evaluate((size) => {
        document.documentElement.style.fontSize = size + '%';
        document.body.style.margin = 0;
        return [...document.querySelectorAll('pre > code')].map((node) => {
          const text = node.firstChild;
          const edge = node.parentElement.getBoundingClientRect().right;
          const range = document.createRange();
          const boxes = ({ index, 0: part }) => {
            range.setStart(text, index);
            range.setEnd(text, index + part.length);
            return [...range.getClientRects()];
          };
          const lines = [...text.data.matchAll(/.+/gu)].map(boxes); // One box for each line on the screen.
          const words = [...text.data.matchAll(/\S+/gu)].flatMap(boxes);
          return {
            size: Math.round(10 * Number.parseFloat(getComputedStyle(node).fontSize)) / 10,
            padding: getComputedStyle(node.parentElement).paddingLeft,
            rows: Math.max(...lines.map((boxes) => boxes.length)),
            inside: words.every((box) => box.right <= edge),
          };
        });
      }, size);
    };
    const [short, long, python] = await blocks(347, 100);
    assert.equal(short.rows, 1); // 59 characters do not fit at the normal size.
    assert.ok(short.size >= 9 && short.size < 11);
    assert.equal(long.size, 11.6); // 95 characters do not fit at 9px, too.
    assert.ok(long.rows > 1);
    assert.deepEqual([python.size, python.padding], [11.6, '12.8px']); // The padding is .8em.
    assert.deepEqual((await blocks(744, 100)).map(({ size, rows }) => [size, rows]), [[11.6, 1], [11.6, 1], [11.6, 1]]);
    for (const { size, inside } of [short, long, python, ...await blocks(347, 200)]) assert.ok(size >= 9 && inside);
  }
});

test('EPUB code, output and English lines keep their reading order, and a Persian prompt has the font of the text', async (t) => {
  const page = await openChapter(t, [
    '```python', 'days = ["دوشنبه", "سه‌شنبه"]', 'print("نرخ نداریم.")', 'day = "پنجشنبه 2027-03-21"', '```', '',
    '<div dir="ltr">', '', '```', 'توکن  سلام  7', '```', '', '</div>', '',
    '```text', 'به پوشه `legacy/` دست نزن.', 'بعد صبر کن.', '```', '',
    'The box is with the courier, and we expect it.',
  ].join('\n'), { language: 'fa' });
  // Return the place of each text on the page.
  const places = (texts) => page.evaluate((texts) => texts.map((text) => {
    const range = document.createRange(), nodes = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (nodes.nextNode()) {
      const start = nodes.currentNode.data.indexOf(text);
      if (start < 0) continue;
      range.setStart(nodes.currentNode, start);
      range.setEnd(nodes.currentNode, start + text.length);
      const { left, right, top } = range.getBoundingClientRect();
      return { left, right, top };
    }
    throw new Error(`No text: ${text}`);
  }), texts);
  const leftToRight = async (...texts) => {
    const found = await places(texts);
    for (let i = 1; i < found.length; i += 1) assert.ok(found[i - 1].right <= found[i].left + 1, `${texts[i - 1]} before ${texts[i]}`);
  };
  for (const width of [306, 744]) {
    await setPage(page, width, 100, false);
    await leftToRight('days', 'دوشنبه', 'سه‌شنبه', ']');
    await leftToRight('print', '.', 'نداریم', 'نرخ'); // The full stop is at the end of the Persian sentence.
    await leftToRight('day = ', '2027', '-03', '-21', 'پنجشنبه');
    await leftToRight('توکن', 'سلام', '7');
    await leftToRight('legacy', '/`', 'پوشه');
    await leftToRight('box', 'courier', 'and');
  }
  const [prompt, text] = await page.evaluate(() => ['pre[dir="rtl"]', 'p'].map((selector) => {
    const { fontFamily, fontSize } = getComputedStyle(document.querySelector(selector));
    return { fontFamily, size: Number.parseFloat(fontSize) };
  }));
  assert.equal(prompt.fontFamily, text.fontFamily);
  assert.ok(prompt.size >= 0.9 * text.size && prompt.size <= text.size);
});

test('EPUB code uses the bundled fonts, and code in a sentence has almost the size of the text', async (t) => {
  const markdown = ['متن `main.py` متن', '', '```python', 'day = "دوشنبه"', 'first != last', '```', '', '| فایل |', '|---|', '| `main.py` |'].join('\n');
  for (const fonts of [false, true]) {
    const page = await openChapter(t, markdown, { language: 'fa', fonts });
    const { sizes, families, loaded } = await page.evaluate(async () => {
      await document.fonts.ready;
      const styles = ['p code', 'td code', 'pre code'].map((selector) => {
        const node = document.querySelector(selector);
        return [node, node.closest('p, td, body')].map((element) => getComputedStyle(element));
      });
      return {
        sizes: styles.map(([code, text]) => Math.round(100 * Number.parseFloat(code.fontSize) / Number.parseFloat(text.fontSize))),
        families: [...new Set(styles.map(([code]) => code.fontFamily.replaceAll('"', '')))],
        loaded: [...document.fonts].filter(({ status }) => status === 'loaded').map(({ family }) => family.replaceAll('"', '')),
      };
    });
    assert.deepEqual(sizes, [90, 90, 72]); // A block of code is smaller, so that more of its lines fit.
    assert.deepEqual(families, [fonts ? 'JetBrainsMono, Vazirmatn, monospace' : 'monospace, monospace']);
    if (fonts) assert.ok(loaded.includes('JetBrainsMono') && loaded.includes('Vazirmatn'), loaded.join());
  }
});

test('a bar in an EPUB table fills its width, also in a reader that keeps the proportions of pictures', async (t) => {
  const page = await openChapter(t, '| Name | Speed |\n|---|---|\n| One | <img src="bar.svg" width="80" height="8" alt=""> |', { files: {
    'bar.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="8" viewBox="0 0 8 8" preserveAspectRatio="none"><rect width="8" height="8" fill="#f00"/></svg>',
  } });
  // Apple Books has this rule before the style sheet of a book.
  await page.evaluate(() => document.head.insertAdjacentHTML('afterbegin', '<style>img { object-fit: contain; }</style>'));
  await setPage(page, 390, 100, false);
  const bar = await page.$('td img');
  const { data, info } = await sharp(await bar.screenshot()).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const row = data.subarray(4 * info.width * 3, 5 * info.width * 3);
  const red = Array.from({ length: info.width }, (_, x) => row[3 * x] > 200 && row[3 * x + 1] < 60).filter(Boolean).length;
  assert.ok(red >= 74, `The bar shows ${red} of 80 pixels.`);
});

test('the number of an EPUB note does not touch the code or the edge, and a copy of the code does not contain it', async (t) => {
  const lines = Array.from({ length: 40 }, (_, i) => `${'x'.repeat(i + 12)} = ${i}`); // Some lines fill the page.
  const code = lines.join('\n');
  const notes = { 'code.py': lines.map((line, i) => [line, `Title ${i}`, 'Text.']) };
  const page = await openChapter(t, '<!-- src: code.py -->\n```python\n' + code + '\n```', {
    files: { 'code.py': code }, config: { examples: { root: '.', ref: 'a'.repeat(40), notes } },
  });
  for (const width of [306, 390]) {
    for (const size of [100, 150]) {
      await setPage(page, width, size, false);
      const marks = await page.evaluate(() => [...document.querySelectorAll('code [data-note]')].map((mark) => {
        const range = document.createRange(), text = mark.previousSibling, style = getComputedStyle(mark, '::before');
        range.setStart(text, text.length - 1);
        range.setEnd(text, text.length);
        const last = range.getBoundingClientRect(), own = mark.getBoundingClientRect(), box = mark.closest('pre').getBoundingClientRect();
        const left = own.left + Number.parseFloat(style.marginLeft);
        return {
          number: style.content, edge: box.right - left - Number.parseFloat(style.width),
          code: own.top > last.bottom ? left - box.left : left - last.right, // The number can stand on the next line.
        };
      }));
      assert.deepEqual(marks.map(({ number }) => number), lines.map((_, i) => `"${i + 1}"`));
      for (const { number, edge, code } of marks) assert.ok(edge >= 2 && code >= 2, `${number} at ${width}px, ${size}%: ${edge} ${code}`);
    }
  }
  const { copy, hidden, note } = await page.evaluate(() => {
    getSelection().selectAllChildren(document.querySelector('pre'));
    const line = document.querySelector('.rp-line');
    return { copy: String(getSelection()).trim(), hidden: line.getBoundingClientRect().width, note: line.closest('p').textContent };
  });
  assert.equal(copy, code);
  assert.equal(hidden, 1);
  assert.equal(note, 'Line 1 · Title 0 Text.'); // A screen reader finds the line without the style sheet.
});

test('EPUB icons have one size beside their text, and short pairs stay on one line at each page width', async (t) => {
  const icon = (side) => `<img ${side} src="icon.svg" width="36" height="36" alt="">`;
  const page = await openChapter(t, [
    `| ${icon('')} نشونه | ${icon('')} علت | ${icon('')} تست |`, '|---|---|---|', '| متن وسط جواب گیر می‌کنه | یه درخواست بلند دیگه | زمان رسیدن رو بنویس |', '',
    `<table><tr><td>${icon('align="right"')}\n\n**لازم داری:** یه متن که از یک خط بیشتره و دور عکس می‌ره.\n\n</td></tr></table>`, '',
    `<details><summary>${icon('')} جواب‌ها</summary>\n\nمتن\n\n</details>`, '',
    '| مدل | بیت برای هر وزن | حجم | تولید توکن |', '|---|---|---|---|', '| Q8 | ۸٫۵۰ | ۱۴٫۹۶ GiB | ۵۱ توکن در ثانیه |', '',
    '| دستگاه | ظرفیت | پهنای باند | اوج محاسبه | نقطه تلاقی |', '|---|---|---|---|---|', '| Apple M4 Pro | ۴۸ GiB | ۳٬۳۵۰ GB/s | ۷٫۵ TFLOP/s | ۳۴ |', '',
    ...Array.from({ length: 6 }, (_, i) => `${'متن '.repeat(i + 1)}یعنی $\`x_${i} = 0.785\`$. بعد از « توکن» با \`--max-num-seqs\` و ۱۴٫۹۶ GiB حافظه.\n`),
  ].join('\n'), { language: 'fa', config: { security: { rawHtml: 'trusted' } }, files: { 'icon.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48"><circle cx="24" cy="24" r="20"/></svg>' } });
  for (let width = 270; width <= 430; width += 10) {
    await setPage(page, width, 100, false);
    const { icons, pairs } = await page.evaluate(() => {
      const box = (node) => node.getBoundingClientRect(), range = document.createRange();
      const icons = [...document.querySelectorAll('img')].map((image) => {
        const texts = document.createTreeWalker(image.closest('th, td, .answer-summary'), NodeFilter.SHOW_TEXT);
        while (texts.nextNode() && !texts.currentNode.data.trim());
        const start = texts.currentNode.data.search(/\S/u);
        range.setStart(texts.currentNode, start);
        range.setEnd(texts.currentNode, start + 1);
        return { size: box(image).width, beside: box(range).top < box(image).bottom && box(range).right <= box(image).left };
      });
      const middle = (node, last) => { // The middle of the first or last letter.
        while (node.firstChild) node = last ? node.lastChild : node.firstChild;
        const start = last ? node.length - 1 : 0;
        range.setStart(node, start);
        range.setEnd(node, start + 1);
        const { top, bottom } = box(range);
        return (top + bottom) / 2;
      };
      // Each pair needs both sides of its space, or all of its text, on one line.
      const pairs = [...document.querySelectorAll('.keep:not(.wide *), .stop')].map((pair) => {
        const space = pair.textContent === ' ', from = space ? pair.previousSibling : pair, to = space ? pair.nextSibling : pair;
        return [from.textContent.slice(-9) + '|' + to.textContent.slice(0, 9), Math.abs(middle(from, space) - middle(to, !space))];
      });
      return { icons, pairs };
    });
    assert.equal(icons.length, 5);
    for (const { size, beside } of icons) assert.ok(size > 20 && size < 30 && beside, `${width}px: ${size} ${beside}`);
    assert.equal(pairs.length, 25);
    for (const [pair, distance] of pairs) assert.ok(distance < 12, `${pair} at ${width}px: ${distance}`);
    const letters = await page.evaluate(() => Number.parseFloat(getComputedStyle([...document.querySelectorAll('table')].at(-1)).fontSize));
    if (width >= 300) assert.ok(letters > 12, `${width}px: ${letters}`); // Amounts do not make a wide table too small.
    await setPage(page, width, 150, false); // An amount does not make a table wider than the page.
    const edges = await page.evaluate(() => [...document.querySelectorAll('table')].map((table) => [table.getBoundingClientRect().left, table.getBoundingClientRect().right]));
    for (const [left, right] of edges) assert.ok(left >= 0 && right <= width, `${width}px: ${left} ${right}`);
    const units = await page.evaluate(() => [...document.querySelectorAll('td bdi')].filter((unit) => /^(?:GiB|GB|TFLOP)/u.test(unit.textContent)).map((unit) => [unit.textContent, unit.getClientRects().length]));
    assert.equal(units.length, 4);
    if (width >= 300) for (const [unit, lines] of units) assert.equal(lines, 1, `${unit} at ${width}px`); // The line breaks before the unit and not in it.
  }
});

test('the general rules of a reader do not change the lists and formulas of an EPUB', async (t) => {
  const page = await openChapter(t, '1. متن\n2. متن\n\nیعنی $`1024 + 5`$ توکن.', { language: 'fa' });
  // ReadiumCSS has these rules before the style sheet of a book.
  await page.evaluate(() => document.head.insertAdjacentHTML('afterbegin', '<style>body { font-variant-numeric: oldstyle-nums; } ul, ol { padding-left: 5%; }</style>'));
  const { list, right, left, math } = await page.evaluate(() => {
    const ol = getComputedStyle(document.querySelector('ol'));
    return { list: ol.listStyleType, right: ol.paddingRight, left: ol.paddingLeft, math: getComputedStyle(document.querySelector('mn')).fontVariantNumeric };
  });
  assert.deepEqual([list, right, left, math], ['persian', '24px', '0px', 'lining-nums']);
});
