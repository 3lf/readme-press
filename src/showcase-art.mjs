// A book spreads across four adjacent image links. On narrow screens they stack.
import { readFileSync } from 'node:fs';
import puppeteer from 'puppeteer';
import sharp from 'sharp';
import { escapeHtmlText as text } from './html.mjs';

const palettes = {
  minimal: ['#eef2f5', '#152438', '#2848ac', '#ffffff'],
  editorial: ['#f6e4df', '#531b28', '#962043', '#ffffff'],
  series: ['#e5f2ec', '#153f38', '#10594a', '#ffffff'],
  alternate: ['#172536', '#f2f7fc', '#ffd58e', '#172536'],
  developer: ['#151e39', '#e6efff', '#76ead6', '#151e39'],
  academic: ['#f7f1dd', '#202d54', '#324678', '#ffffff'],
};

const icons = {
  read: 'M12 6 Q7 3 2 5V19Q7 17 12 20 Q17 17 22 19V5Q17 3 12 6V20',
  download: 'M12 3V15M7 10L12 15L17 10M4 16V21H20V16',
  chapter: 'M8 6H21M8 12H21M8 18H21M3 6H4M3 12H4M3 18H4',
  page: 'M5 2H14L19 7V22H5ZM14 2V7H19M9 12H15M9 16H15',
  requirement: 'M8 6L2 12L8 18M16 6L22 12L16 18M14 3L10 21',
};
const icon = (id) => `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${icons[id]}"/></svg>`;

function font(family) {
  const path = new URL(`../themes/lapis-rtl/fonts/${family}-Variable.woff2`, import.meta.url);
  const data = readFileSync(path).toString('base64');
  return `@font-face { font-family: ${family}; src: url(data:font/woff2;base64,${data}); font-weight: 100 900 }`;
}

const css = `
* { box-sizing: border-box; margin: 0 }
body { width: 816px; font: 500 20px/1.4 Vazirmatn; color: var(--ink); background: var(--paper) }
main { display: grid; grid-template-columns: repeat(2,408px) }
section { width: 408px; height: 320px; position: relative; }
.photo { display: grid; place-items: center; overflow: hidden; perspective: 1200px }
.book { position: relative; height: 248px; border-radius: 4px 2px 2px 4px; transform: rotateY(16deg) rotateZ(-5deg); box-shadow: -2px 4px 5px #19232e42, -10px 16px 18px #101c3433, -18px 28px 38px #0c192525 }
.book img { display: block; height: 100%; max-width: 300px; object-fit: contain; border-radius: inherit }
.book::before { content: ""; position: absolute; background: linear-gradient(90deg,#14181d70,#14181d20 3px,#fff4 7px,#0003 10px,#fff1 11px,transparent 14px); inset: 0; border-radius: inherit }
.book::after { content: ""; position: absolute; inset: 0; border-radius: inherit; box-shadow: inset 0 0 0 1px #17191f23, inset 0 2px 1px #fff5, 0 1px #31313133, 1px 3px #fff, 1px 4px #d2d2cd, 2px 5px #f8f7f3, 2px 6px #c9c9c5, 2px 7px #fff, 3px 9px #444b56 }
.copy { padding: 28px 24px; display: flex; flex-direction: column; overflow: hidden }
.byline { display: flex; align-items: center; gap: 12px; font-size: 18px; height: 34px; white-space: nowrap; color: var(--ink) }
.volume { background: var(--ink); color: var(--paper); border-radius: 5px; padding: 4px 12px; font-weight: 750; flex-shrink: 0 }
.words { flex: 1; display: flex; flex-direction: column; justify-content: center; gap: 8px; min-height: 0 }
h1 { font: 900 43px/1.28 Estedad; text-wrap: balance; overflow-wrap: anywhere }
.topics { font-size: 18px; display: flex; align-items: center; gap: 11px; white-space: nowrap }
.topics b { font-weight: 540 }
.topics b+b::before { content: ""; display: inline-block; width: 5px; height: 5px; border-radius: 50%; background: var(--accent); vertical-align: middle; margin-inline-end: 11px }
ul { display: flex; align-items: stretch; height: 64px; border-top: 1px solid color-mix(in srgb,var(--ink) 25%,transparent); padding-top: 13px }
li { flex: 1; min-width: 0; list-style: none; display: flex; align-items: center; flex-direction: column; gap: 5px; font-weight: 650; font-size: 17px; white-space: nowrap }
li+li { border-inline-start: 1px solid color-mix(in srgb,var(--ink) 20%,transparent) }
li svg { color: var(--accent); height: 19px }
li strong { font: 850 20px/1 Estedad }
nav { width: 408px; height: 84px; padding: 0 24px 24px; }
.action { display: flex; align-items: center; justify-content: center; gap: 13px; font: 800 21px/1.25 Estedad; height: 60px; background: var(--accent); color: var(--button); border-radius: 10px }
.download { background: transparent; border: 1.5px solid color-mix(in srgb,var(--ink) 50%,transparent); color: var(--ink); padding: 0 17px; font-size: 19px; gap: 9px }
small { margin-inline-start: auto; font: 550 15px/1.4 Vazirmatn }
.minimal .book { transform: none }
.minimal .book::after { box-shadow: inset 0 0 0 1px #17191f23 }
.editorial .book { transform: rotate(-11deg); height: 245px }
.editorial .action { border-radius: 32px }
.editorial h1 { font-size: 50px; line-height: 1.18; letter-spacing: -.02em }
.series .copy::before { content: ""; background: var(--accent); width: 38px; height: 46px; position: absolute; top: 0; inset-inline-end: 24px; clip-path: polygon(0 0,100% 0,100% 100%,50% 79%,0 100%) }
.series .byline { padding-inline-end: 53px }
.developer .photo { background: linear-gradient(90deg, transparent 65%, var(--paper)), linear-gradient(0deg, var(--paper), transparent 14%, transparent 86%, var(--paper)), linear-gradient(#9dbbe019 1px,transparent 1px) 0 0/20px 20px, linear-gradient(90deg,#9dbbe019 1px,transparent 1px) 0 0/20px 20px }
.developer .book { transform: rotateY(-18deg) rotateZ(6deg) }
.developer .action { border-radius: 4px }
.academic .byline { border-top: 3px double currentColor; padding-top: 12px }
.academic .volume { padding: 0; background: transparent; color: inherit; font-weight: 850 }
.academic .action { border-radius: 0 }
.academic .book { transform: rotateY(10deg) }
`;

function markup(book, fonts) {
  const { style, index, fa, volume, title, author, topics, stats, read, download, detail, cover } = book;
  const [paper, ink, accent, button] = palettes[style === 'series' && index % 2 === 1 ? 'alternate' : style];
  const dir = fa ? 'rtl' : 'ltr';
  return `<!doctype html>
<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'">
<style>${fonts}${css}</style>
<body class="${style}" style="--paper:${paper};--ink:${ink};--accent:${accent};--button:${button}">
<main>
<section class="photo"><div class="book"><img alt="" src="data:image/png;base64,${cover.toString('base64')}"></div></section>
<section class="copy" dir="${dir}">
  <div class="byline">${volume ? `<span class="volume">${text(volume)}</span>` : ''}<bdi>${text(author)}</bdi></div>
  <div class="words"><h1>${text(title)}</h1>${topics.length ? `<div class="topics">${topics.map((topic) => `<b>${text(topic)}</b>`).join('')}</div>` : ''}</div>
  <ul>${stats.map(({ id, number, label }) => `<li>${icon(id)}<div>${number ? `<strong>${text(number)}</strong> ` : ''}${text(label)}</div></li>`).join('')}</ul>
</section>
<nav dir="${dir}"><div class="action">${icon('read')}${text(read)}</div></nav>
<nav dir="${dir}"><div class="action download">${icon('download')}${text(download)}<small>${text(detail)}</small></div></nav>
</main>`;
}

async function fitType() {
  await Promise.all([document.fonts.ready, ...Array.from(document.images, (image) => image.decode())]);
  const fit = (element, tooLarge, minimum) => {
    while (tooLarge()) {
      const size = parseFloat(getComputedStyle(element).fontSize);
      if (size <= minimum) throw new Error(`Shorten this text for the book card: ${element.textContent.slice(0, 70)}`);
      element.style.fontSize = (size - 1) + 'px';
    }
  };
  for (const item of document.querySelectorAll('.topics, li, .byline')) {
    fit(item, () => item.scrollWidth > item.clientWidth + 1 || item.scrollHeight > item.clientHeight + 1, 14);
  }
  const title = document.querySelector('h1');
  const words = title.parentElement;
  fit(title, () => words.scrollHeight > words.clientHeight + 1 || title.scrollWidth > title.clientWidth + 1, 23);
  for (const item of document.querySelectorAll('.action, .copy, ul')) {
    if (item.scrollWidth > item.clientWidth + 1 || item.scrollHeight > item.clientHeight + 1) {
      throw new Error('The book card is too small for its text. Use a shorter label.');
    }
  }
}

export async function renderShowcase(books, share) {
  const fonts = font('Estedad') + font('Vazirmatn');
  // Use software rasterization. GPU antialiasing can change a few pixels on each render.
  const args = ['--disable-gpu', '--force-color-profile=srgb'];
  if (process.env.CI) args.push('--no-sandbox');
  const browser = await puppeteer.launch({ headless: true, args });
  try {
    const page = await browser.newPage();
    await page.setOfflineMode(true);
    await page.setViewport({ width: 816, height: 404, deviceScaleFactor: 2 });
    for (const book of books) {
      await page.setContent(markup(book, fonts), { waitUntil: 'load' });
      await page.evaluate(fitType);
      const sheet = Buffer.from(await page.screenshot({ type: 'png' }));
      const art = {};
      for (const [name, left, top, height] of [
        ['cover', 0, 0, 320], ['overview', 408, 0, 320],
        ['read', 0, 320, 84], ['download', 408, 320, 84],
      ]) {
        art[name] = await sharp(sheet).extract({ left: left * 2, top: top * 2, width: 816, height: height * 2 })
          .webp({ quality: 92, effort: 5, smartSubsample: true }).toBuffer();
      }
      if (share) {
        await page.addStyleTag({ content: 'section { height: 428.4px } nav { display:none } .book { height: 340px !important } .copy { padding-block: 62px }' });
        await page.setViewport({ width: 816, height: 429, deviceScaleFactor: 2 });
        await page.evaluate(fitType);
        art.share = await sharp(Buffer.from(await page.screenshot())).resize(1200, 630).png().toBuffer();
        await page.setViewport({ width: 816, height: 404, deviceScaleFactor: 2 });
      }
      book.art = art;
    }
  } finally {
    await browser.close();
  }
}
