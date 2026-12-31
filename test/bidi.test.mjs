import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import test from 'node:test';
import puppeteer from 'puppeteer';
import {
  analyzeBidiText,
  applyBidiSpecToElement,
  createBidiSpec,
  segmentBidiText,
  segmentCodeText,
} from '../src/bidi.mjs';
import { transformReadme } from '../src/transform.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function transformConfig() {
  return {
    metadata: { direction: 'rtl' },
    repository: { url: 'https://github.com/example/book', branch: 'main' },
    images: { classRules: [], tallRatio: 1.4 },
    contentRules: {
      calloutClassRules: [],
      paragraphClassRules: [],
      chapterClassRules: [],
      tableClassRules: [],
      treeAriaLabel: 'Document hierarchy',
    },
    mermaid: {},
    contentRoot: root,
    structure: {
      introHeading: 'مقدمه',
      githubTocHeading: 'فهرست',
      parts: [{ title: 'بخش', startHeading: 'فصل' }],
    },
    toc: { maxDepth: 2 },
  };
}

test('bidi analysis preserves logical order and classifies structured text', () => {
  assert.deepEqual(analyzeBidiText('[2, 6, 512]', {
    context: 'text-fence',
    documentDirection: 'rtl',
  }), {
    text: '[2, 6, 512]',
    direction: 'ltr',
    kind: 'formula',
    segments: [{ text: '[2, 6, 512]', direction: null }],
    hasSourceControls: false,
  });
  assert.equal(analyzeBidiText('-0.05', { documentDirection: 'rtl' }).direction, 'ltr');
  assert.equal(analyzeBidiText('[۲، ۶، ۵۱۲]', { documentDirection: 'rtl' }).direction, 'ltr');
  assert.equal(
    analyzeBidiText('1×1 + 2×0 + 3×2 = 7', { documentDirection: 'rtl' }).direction,
    'ltr',
  );
  assert.deepEqual(segmentBidiText('مجموع = 1.7904'), [
    { text: 'مجموع ', direction: null },
    { text: '= 1.7904', direction: 'ltr' },
  ]);
  assert.deepEqual(segmentBidiText('$30.00'), [
    { text: '$30.00', direction: 'ltr' },
  ]);
  assert.deepEqual(segmentBidiText('ساعت ۸:۱۵ و ۹:۴۵؛ جواب ۱۴:۱۵'), [
    { text: 'ساعت ', direction: null },
    { text: '۸:۱۵', direction: 'ltr' },
    { text: ' و ', direction: null },
    { text: '۹:۴۵', direction: 'ltr' },
    { text: '؛ جواب ', direction: null },
    { text: '۱۴:۱۵', direction: 'ltr' },
  ]);
  assert.deepEqual(segmentBidiText('ساعت 9:45 و 14:15'), [
    { text: 'ساعت ', direction: null },
    { text: '9:45', direction: 'ltr' },
    { text: ' و ', direction: null },
    { text: '14:15', direction: 'ltr' },
  ]);
  assert.deepEqual(segmentBidiText('با temperature=0.7 پرسیده می‌شود'), [
    { text: 'با ', direction: null },
    { text: 'temperature=0.7', direction: 'ltr' },
    { text: ' پرسیده می‌شود', direction: null },
  ]);
  assert.deepEqual(segmentBidiText('تابع len(numbers) و get_price("BTC")'), [
    { text: 'تابع ', direction: null },
    { text: 'len(numbers)', direction: 'ltr' },
    { text: ' و ', direction: null },
    { text: 'get_price("BTC")', direction: 'ltr' },
  ]);
  assert.deepEqual(segmentBidiText('مسیر /legacy را باز کن'), [
    { text: 'مسیر ', direction: null },
    { text: '/legacy', direction: 'ltr' },
    { text: ' را باز کن', direction: null },
  ]);
  assert.deepEqual(segmentBidiText('به پوشه legacy/ دست نزن'), [
    { text: 'به پوشه ', direction: null },
    { text: 'legacy/', direction: 'ltr' },
    { text: ' دست نزن', direction: null },
  ]);
  for (const token of [
    'https://example.com/path',
    '/legacy/v1',
    'legacy/',
    '--quality=print',
    'v1.2.3',
    '$30.00',
    'get_price("BTC")',
    'temperature=0.7',
    '۱۴:۱۵',
  ]) {
    assert.deepEqual(segmentBidiText(`متن ${token} متن`), [
      { text: 'متن ', direction: null },
      { text: token, direction: 'ltr' },
      { text: ' متن', direction: null },
    ], `technical token must remain in one directional isolate: ${token}`);
  }
  for (const [persian, latin] of [
    ['نقش', 'Context'],
    ['اپ', 'IDE'],
    ['وب', 'PDF/RAG'],
    ['جست‌وجو', 'RAG'],
    ['روتینگ', 'Auto'],
    ['نقش', 'GPT-5'],
  ]) {
    assert.deepEqual(segmentBidiText(`${persian}/${latin}`), [
      { text: `${persian}/${latin}`, direction: null },
    ], `slash must stay at the authored Persian/Latin boundary: ${persian}/${latin}`);
  }
  assert.deepEqual(segmentBidiText('مهندسی LLM'), [
    { text: 'مهندسی ', direction: null },
    { text: 'LLM', direction: 'ltr' },
  ]);
  assert.deepEqual(segmentBidiText('نسخه (مدل GPT-5 در سال ۲۰۲۶)'), [
    { text: 'نسخه (مدل ', direction: null },
    { text: 'GPT-5', direction: 'ltr' },
    { text: ' در سال ', direction: null },
    { text: '۲۰۲۶', direction: 'ltr' },
    { text: ')', direction: null },
  ]);
  assert.equal(
    segmentBidiText('امروز → [0.21, -0.05, 1.33, ...]').map(({ text }) => text).join(''),
    'امروز → [0.21, -0.05, 1.33, ...]',
  );
  assert.equal(
    analyzeBidiText(`متن${String.fromCodePoint(0x202e)}`, { documentDirection: 'rtl' }).hasSourceControls,
    true,
  );
});

const isolates = (text, before) => {
  const segments = segmentBidiText(text, before);
  assert.equal(segments.map((segment) => segment.text).join(''), text);
  return segments.filter(({ direction }) => direction).map((segment) => segment.text);
};

test('a full stop after a Latin word ends the Persian sentence outside the isolate', () => {
  for (const [text, expected] of [
    ['۵۰۰ MiB. توی جدول', ['۵۰۰', 'MiB']],
    ['یعنی ۲٫۹۴ GiB.', ['۲٫۹۴', 'GiB']],
    ['یه RTX 4090. دومی', ['RTX 4090']],
    ['با Python 3.12. بعد', ['Python 3.12']],
    ['فایل train.py. بعد', ['train.py']],
    ['صدک p99.9. بعد', ['p99.9']],
    ['نسخه v2.0.1. بعد', ['v2.0.1']],
    ['صفحه https://example.com/a.html. بعد', ['https://example.com/a.html']],
    ['پوشه src/lib/. بعد', ['src/lib/']],
    ['با mode=auto. بعد', ['mode=auto']],
    ['(روی GPU.) بعد', ['GPU']],
  ]) assert.deepEqual(isolates(text), expected, text);
  assert.deepEqual(isolates(' KiB. توی کارت', 'می‌شه ۲٬۰۱۶'), ['KiB']);

  for (const text of [
    'Python 3.12', 'train.py', 'p99.9', 'v2.0.1', 'e.g.', 'U.S.', 'wait...', 'Dr. GRPO',
    'https://example.com/a.html', 'src/lib/a.py',
  ]) assert.deepEqual(isolates(`متن ${text} متن`), [text], text);
});

test('a full stop stays in a complete English sentence', () => {
  const english = 'Read the guide. Then run the tests.';
  assert.deepEqual(isolates(english), [english]);
  for (const text of [`این رو بفرست. ${english} بعد صبر کن.`, `بنویس «${english}» و بفرست.`]) {
    assert.deepEqual(isolates(text), [english], text);
  }
  assert.deepEqual(isolates(`یه پیام (${english}) بفرست`), [`(${english})`]);
});

test('Persian punctuation separates Latin words', () => {
  for (const [text, expected] of [
    ['از صفر؛ Attention، RMSNorm و SwiGLU', ['Attention', 'RMSNorm', 'SwiGLU']],
    ['روش RAG؛ MCP', ['RAG', 'MCP']],
    ['دو روش (EAGLE-3، MTP) داریم', ['EAGLE-3', 'MTP']],
    ['بردار (۲، ۶) و [۲، ۶]', ['(۲، ۶)', '[۲، ۶]']],
    ['روی GPU؟ با CPU! یا RAM: «KV»', ['GPU', 'CPU', 'RAM', 'KV']],
  ]) assert.deepEqual(isolates(text), expected, text);
});

test('an apostrophe stays in a Latin name, and a term keeps its Latin explanation', () => {
  for (const text of ["Let's build GPT", "Cohen's Kappa", 'Little’s law']) assert.deepEqual(isolates(`متن ${text} متن`), [text]);
  assert.deepEqual(isolates("بین 'GPT' و 'my model'"), ['GPT', 'my model']);

  const runs = (text, options) => segmentBidiText(text, '', options).filter(({ direction }) => direction).map((run) => run.text);
  const text = 'مدل LLM (Large Language Model) و تقطیر (Distillation)';
  assert.deepEqual(runs(text), ['LLM', '(Large Language Model)', '(Distillation)']);
  assert.deepEqual(runs(text, { terms: true }), ['LLM (Large Language Model)', '(Distillation)']);
  assert.deepEqual(runs('LLM (مدل زبانی)', { terms: true }), ['LLM']);
});

test('each Persian string, comment and output cell in code is one RTL piece', () => {
  // ⟦…⟧ is an RTL piece, and ⟨…⟩ is an LTR run in it.
  const mark = ({ text, direction, segments }) => (segments ? `⟦${segments.map(mark).join('')}⟧` : direction ? `⟨${text}⟩` : text);
  for (const expected of [
    'DAYS = ["⟦دوشنبه⟧", "⟦سه‌شنبه⟧"]',
    "scores = {'⟦الف⟧': [1, 5], '⟦ب⟧': [5, 2]}",
    'print("⟦نرخ نداریم.⟧")',
    'print(f"⟦جواب⟧ {name}: ⟦میانگین⟧ {average:.1f}، {verdict}")',
    'print("⟦راهنمای فروشگاه⟧\\n{context}\\n⟦سوال⟧")',
    'x = 1  # ⟦⟨GPU⟩ چیه؟ مثل ⟨2027-03-21⟩⟧',
    '{"total": "⟦⟨۲٬۵۰۰٬۰۰۰⟩ تومان⟧", "note": null}',
    'notebook = """\n⟦صفحه ⟨۳⟩، قورمه‌سبزی.⟧\n"""',
    'token  ⟦سلام⟧  ⟦دنیا (جهان)⟧  12',
    'print("plain", 2)  # plain',
  ]) {
    const code = expected.replace(/[⟦⟧⟨⟩]/gu, '');
    const segments = segmentCodeText(code);
    assert.equal(segments.map(({ text }) => text).join(''), code);
    assert.equal(segments.map(mark).join(''), expected);
  }
});

test('currency keeps its prefix in RTL table cells and highlighted output comments', async () => {
  const markdown = `# مقدمه\n\nمتن.\n\n# فهرست\n\n- فصل\n\n# فصل\n\n| مدل | هزینه |\n|-----|-------|\n| نمونه | $30.00 |\n\n\`\`\`python\n# خروجی: ورودی: $0.0050 | کل: $0.0200\n\`\`\`\n`;
  const result = await transformReadme(markdown, transformConfig());
  const html = result.chapters.map((chapter) => chapter.html).join('\n');

  assert.match(html, /<td><bdi dir="ltr"[^>]*>\$30\.00<\/bdi><\/td>/u);
  assert.match(html, /<bdi dir="ltr"[^>]*>\$0\.0050<\/bdi>/u);
  assert.match(html, /<bdi dir="ltr"[^>]*>\$0\.0200<\/bdi>/u);
});

test('Persian time and assignment tokens remain intact in examples, prose, and tables', async () => {
  const markdown = `# مقدمه\n\nمتن.\n\n# فهرست\n\n- فصل\n\n# فصل\n\nساعت ۹:۴۵ تا ۱۴:۱۵ و temperature=0.7. تابع len(numbers) را ببینید و پوشه legacy/ را باز کنید.\n\n| ساعت | تنظیم |\n|------|-------|\n| ۱۳:۳۰ | temperature=0.7 |\n\n\`\`\`text\nساعت ۸:۱۵ و ۹:۴۵ یعنی ۱۴:۱۵؛ گاهی ۱۲:۴۵.\nبا temperature=0.7 پرسیده می‌شود.\n۳ * ۱۲۰۰۰ = ۳۶۰۰۰ تومان\n۶ / ۲ = ۳\nابزار get_exchange_rate("USD") را صدا می‌زند.\n- به پوشه \`legacy/\` دست نزن\n\`\`\`\n`;
  const result = await transformReadme(markdown, transformConfig());
  const html = result.chapters.map((chapter) => chapter.html).join('\n');

  for (const token of ['۹:۴۵', '۱۴:۱۵', '۱۳:۳۰', 'temperature=0.7', 'len(numbers)', 'legacy/']) {
    const occurrences = html.match(new RegExp(`<bdi dir="ltr"[^>]*>${token.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}<\\/bdi>`, 'gu')) ?? [];
    assert.ok(occurrences.length > 0, `expected isolated ${token} in transformed HTML`);
  }
  for (const line of [
    'ساعت ۸:۱۵ و ۹:۴۵ یعنی ۱۴:۱۵؛ گاهی ۱۲:۴۵.',
    'با temperature=0.7 پرسیده می‌شود.',
    '۳ * ۱۲۰۰۰ = ۳۶۰۰۰ تومان',
    '۶ / ۲ = ۳',
    'ابزار get_exchange_rate("USD") را صدا می‌زند.',
  ]) {
    assert.ok(html.includes(`>${line}</span>`), `expected intact RTL example line: ${line}`);
  }
  assert.match(html, /<span class="bidi-line" dir="rtl"[^>]*>- به پوشه <bdi dir="ltr"[^>]*>`legacy\/`<\/bdi> دست نزن<\/span>/u);
  assert.match(html, /<td><bdi dir="ltr"[^>]*>۱۳:۳۰<\/bdi><\/td>/u);
  assert.match(html, /<td><bdi dir="ltr"[^>]*>temperature=0\.7<\/bdi><\/td>/u);
  assert.doesNotMatch(html, /<bdi[^>]*>۹<\/bdi>:<bdi[^>]*>۴۵<\/bdi>/u);
});

test('authored slashes stay between Persian and Latin runs in rendered prose', async () => {
  const markdown = `# مقدمه\n\nمتن.\n\n# فهرست\n\n- فصل\n\n# فصل\n\n1. **نقش/Context:** مثال.\n\nهر اپ/IDE یک مسیر دارد.\n\n- داده وب/PDF/RAG وارد می‌شود.\n- جست‌وجو/RAG برای دانش روز است.\n\nحالت روتینگ/Auto فعال است.\n`;
  const result = await transformReadme(markdown, transformConfig());
  const html = result.chapters.map((chapter) => chapter.html).join('\n');

  for (const [persian, latin] of [
    ['نقش', 'Context'],
    ['اپ', 'IDE'],
    ['وب', 'PDF/RAG'],
    ['جست‌وجو', 'RAG'],
    ['روتینگ', 'Auto'],
  ]) {
    assert.ok(html.includes(`${persian}/${latin}`), `expected intact authored boundary: ${persian}/${latin}`);
    assert.doesNotMatch(html, new RegExp(`${persian}/<bdi dir="ltr"[^>]*>${latin}<\\/bdi>`, 'u'));
  }
});

test('Persian numeral ranges stay intact in RTL prose and tables', async () => {
  for (const [phrase, range] of [
    ['فقط ۲-۳ تا از محتمل‌ترین دستورات', '۲-۳'],
    ['۳-۴ بار تکرار کن', '۳-۴'],
  ]) {
    assert.deepEqual(segmentBidiText(phrase), [
      { text: phrase.slice(0, phrase.indexOf(range)), direction: null },
      { text: range, direction: 'ltr' },
      { text: phrase.slice(phrase.indexOf(range) + range.length), direction: null },
    ].filter(({ text }) => text), `range must be one isolate: ${range}`);
  }

  const markdown = `# مقدمه\n\nمتن.\n\n# فهرست\n\n- فصل\n\n# فصل\n\nفقط ۲-۳ تا از محتمل‌ترین دستورات را پیشنهاد بده.\n\n| کار | روش |\n|---|---|\n| اصلاح | ۳-۴ بار تکرار کن. |\n`;
  const result = await transformReadme(markdown, transformConfig());
  const html = result.chapters.map((chapter) => chapter.html).join('\n');
  for (const range of ['۲-۳', '۳-۴']) {
    assert.match(html, new RegExp(`<bdi dir="ltr"[^>]*>${range}<\\/bdi>`, 'u'));
    assert.doesNotMatch(html, new RegExp(`<bdi dir="ltr"[^>]*>${range[0]}<\\/bdi><bdi dir="ltr"[^>]*>-${range[2]}<\\/bdi>`, 'u'));
  }
});

test('text fences distinguish formulas from Persian mixed prose without prompt styling', async () => {
  const result = await transformReadme(`# مقدمه

متن.

# فهرست

- فصل

# فصل

\`\`\`text
[2, 6, 512]
\`\`\`

\`\`\`text
مجموع = 1.7904
\`\`\`

\`\`\`text
امروز → [0.21, -0.05, 1.33, ...]
\`\`\`

\`\`\`text
exp(z - 2.0) = [1.0000, 0.3679]
مجموع        = 1.7904
\`\`\`

\`\`\`
1 + 2 = 3
\`\`\`
`, transformConfig());
  const html = result.chapters.map((chapter) => chapter.html).join('\n');

  assert.match(
    html,
    /<pre class="example example--ltr" dir="ltr" data-bidi-kind="formula">\[2, 6, 512\]<\/pre>/u,
  );
  assert.match(
    html,
    /<pre class="example" dir="rtl" data-bidi-kind="mixed"><span class="bidi-line" dir="rtl" data-bidi-kind="mixed">مجموع = 1\.7904<\/span><\/pre>/u,
  );
  assert.match(
    html,
    /<span class="bidi-line" dir="rtl" data-bidi-kind="mixed">امروز → \[0\.21, -0\.05, 1\.33, \.\.\.\]<\/span>/u,
  );
  assert.match(
    html,
    /<span class="bidi-line" dir="ltr" data-bidi-kind="formula">exp\(z - 2\.0\) = \[1\.0000, 0\.3679\]<\/span><span class="bidi-line" dir="rtl" data-bidi-kind="mixed">مجموع {8}= 1\.7904<\/span>/u,
  );
  assert.doesNotMatch(html, /promptblock|PROMPT/u);
});

test('English prose in a text fence keeps prompt treatment even when later lines contain numbers', async () => {
  const markdown = `# مقدمه\n\nمتن.\n\n# فهرست\n\n- فصل\n\n# فصل\n\n\`\`\`text\nYou are an expert prompt engineer. Write a detailed system prompt for this task.\n1. Include three examples.\n2. Check the result.\n\`\`\`\n\n\`\`\`text\nexp(z - 2.0) = [1.0000, 0.3679]\n\`\`\`\n\n\`\`\`text\nx = y\n\`\`\`\n`;
  const result = await transformReadme(markdown, transformConfig());
  const html = result.chapters.map((chapter) => chapter.html).join('\n');

  assert.match(html, /<div class="promptblock" dir="ltr" data-bidi-kind="formula"><pre>You are an expert prompt engineer/u);
  assert.match(html, /<pre class="example example--ltr" dir="ltr" data-bidi-kind="formula">exp\(z - 2\.0\)/u);
  assert.match(html, /<pre class="example example--ltr" dir="ltr" data-bidi-kind="ltr-text">x = y<\/pre>/u);
});

test('cover uses semantic RTL layout and isolates only the LLM token', async () => {
  const browser = await puppeteer.launch({
    headless: true,
    args: [...(process.env.CI ? ['--no-sandbox'] : [])],
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 900, height: 1200 });
    await page.goto(pathToFileURL(resolve(root, 'themes/lapis-rtl/cover.html')).href, {
      waitUntil: 'load',
    });
    const spec = createBidiSpec('مهندسی LLM', {
      context: 'cover',
      documentDirection: 'rtl',
    });
    await page.$eval(
      '[data-readme-press="title-prefix"]',
      applyBidiSpecToElement,
      spec,
    );
    await page.$eval(
      '[data-readme-press="series"]',
      applyBidiSpecToElement,
      createBidiSpec('کتاب‌های README Press', {
        context: 'cover',
        documentDirection: 'rtl',
      }),
    );
    await page.evaluate(() => document.fonts.ready);

    const series = await page.$eval('.series', (element) => ({
      text: element.textContent,
      height: element.getBoundingClientRect().height,
      childCount: element.children.length,
    }));
    assert.equal(series.text, 'کتاب‌های README Press');
    assert.equal(series.childCount, 1);
    assert.ok(series.height < 30, `expected a single series line: ${JSON.stringify(series)}`);

    const result = await page.$eval('[data-readme-press="title-prefix"]', (element) => {
      const persian = element.firstChild;
      const latin = element.querySelector('bdi');
      const range = element.ownerDocument.createRange();
      range.selectNode(persian);
      const persianRect = range.getBoundingClientRect();
      const latinRect = latin.getBoundingClientRect();
      return {
        direction: getComputedStyle(element).direction,
        text: element.textContent,
        latin: latin.textContent,
        persianLeft: persianRect.left,
        latinLeft: latinRect.left,
      };
    });

    assert.equal(result.direction, 'rtl');
    assert.equal(result.text, 'مهندسی LLM');
    assert.equal(result.latin, 'LLM');
    assert.ok(
      result.persianLeft > result.latinLeft,
      `expected Persian run to render to the right of LLM: ${JSON.stringify(result)}`,
    );
  } finally {
    await browser.close();
  }
});
