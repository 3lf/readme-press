import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { flowFormula } from './epub-math.mjs';
import { escapeHtmlAttribute as attr } from './html.mjs';
import { resolveContainedSource } from './paths.mjs';

export const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');

// Encode the pixels again. Never include active SVG markup, file metadata or
// arbitrary local file bytes in the publication.
async function picture(path, cover = false) {
  if (!statSync(path).isFile()) throw new Error('Use a local image file for the EPUB.');
  const image = sharp(readFileSync(path), { limitInputPixels: 48_000_000 });
  const { format, pages, hasAlpha } = await image.metadata();
  if (pages > 1 || !['jpeg', 'png', 'webp', 'gif', 'svg'].includes(format)) {
    throw new Error('Use a static PNG, JPEG, WebP, GIF or SVG image for the EPUB.');
  }
  if (format === 'jpeg' || (cover && format === 'webp' && !hasAlpha)) {
    return ['jpeg', await image.rotate().jpeg({ quality: 96, chromaSubsampling: '4:4:4' }).toBuffer()];
  }
  return ['png', await image.rotate().png().toBuffer()];
}

// The only browser input is KaTeX output with trust disabled. Font data
// comes from the installed KaTeX package. Never load the author document.
async function equationImages(equations, save) {
  const { default: puppeteer } = await import('puppeteer');
  const dir = dirname(fileURLToPath(import.meta.resolve('katex')));
  const css = readFileSync(resolve(dir, 'katex.min.css'), 'utf8')
    .replaceAll(/url\((fonts\/[^()]+\.woff2)\)/gu, (_, name) =>
      `url(data:font/woff2;base64,${readFileSync(resolve(dir, name)).toString('base64')})`);
  const browser = await puppeteer.launch({ args: process.env.CI ? ['--no-sandbox'] : [] });
  try {
    const page = await browser.newPage();
    await page.setOfflineMode(true);
    await page.setViewport({ width: 1200, height: 800, deviceScaleFactor: 3 });
    await page.setContent(`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; font-src data:; style-src 'unsafe-inline'">
      <style>${css} body{margin:0}#formula{display:inline-block;white-space:nowrap;padding:3px;font-size:20px}
      .katex-display{margin:0}</style><div id="formula"></div>`);
    const seen = new Map();
    for (const item of equations) {
      if (!seen.has(item.formula)) {
        const clip = await page.evaluate(async (value) => {
          const node = document.getElementById('formula');
          node.innerHTML = value;
          node.getBoundingClientRect();
          await document.fonts.ready;
          return { x: 0, y: 0, width: node.scrollWidth, height: node.scrollHeight };
        }, item.formula);
        if (clip.width > 5000 || clip.height > 5000 || clip.width * clip.height > 4_000_000) {
          throw new Error('Split the oversized equation before EPUB export.');
        }
        const png = await page.screenshot({ type: 'png', clip, captureBeyondViewport: true });
        const href = save('png', png);
        const width = clip.width / 20;
        seen.set(item.formula, { width, markup: `<img src="${href}" alt="${attr(item.tex)}" style="width:${width}em" />` });
      }
      Object.assign(item, seen.get(item.formula));
    }
  } finally {
    await browser.close();
  }
}

export async function prepareAssets(config, result, cover, epub) {
  const assets = new Map();
  function save(ext, bytes) {
    const href = `images/${hash(bytes)}.${ext}`;
    assets.set(href, { bytes, type: `image/${ext}` });
    return href;
  }
  let coverImage;
  if (cover) {
    const input = resolveContainedSource({
      baseDirectory: config.configRoot, projectRoot: config.contentRoot, reference: cover, label: 'EPUB cover',
    });
    if (!input.exists) throw new Error('The EPUB cover file is missing.');
    coverImage = save(...await picture(input.path, true));
  }
  const images = new Map();
  for (const { source, normalUrl } of result.images.values()) {
    images.set(normalUrl, save(...await picture(source)));
  }
  for (const [file, path] of result.diagrams) {
    images.set(`assets/diagrams/${file}`, save(...await picture(path)));
  }
  if (epub.math === 'html' && epub.equations.length) {
    await equationImages(epub.equations, save);
  } else {
    for (const item of epub.equations) {
      // Remove only the wrapper that KaTeX adds around the MathML element.
      item.markup = item.formula.replace(/^<span class="katex">|<\/span>$/gu, '');
      // KaTeX emits an operator name and U+2061 as siblings. Keep them in
      // a single slot when the operator appears in a subscript or a fraction.
      item.markup = item.markup.replace(/(<mi[^>]*>[^<]+<\/mi><mo>\u2061<\/mo>)/gu, '<mrow>$1</mrow>');
      if (!item.markup.startsWith('<math ')) throw new Error('Invalid KaTeX MathML output.');
      Object.assign(item, flowFormula(item.markup, item.displayMode));
    }
  }
  return { assets, images, coverImage };
}
