import { writeFile } from 'node:fs/promises';
import { ReadmePressError } from './errors.mjs';
import { withRequestPolicy } from './network.mjs';

// Only the trusted config can supply callbacks. Do not read code from Markdown.
export async function invokeHook(hooks, name, context) {
  const hook = hooks?.[name];
  if (!hook) return;
  try {
    return await hook(Object.freeze(context));
  } catch (cause) {
    const { quality } = context;
    const stage = quality ? `${name} (${quality})` : name;
    throw new ReadmePressError(`The ${stage} hook failed: ${cause?.message ?? cause}`, {
      code: 'ERR_BUILD_HOOK', details: { name, quality }, cause,
    });
  }
}

// Changes in this temporary tab cannot leak into the viewer's JavaScript environment.
export async function prepareLayout({ browser, base, sourceUrl, htmlPath, html, timeout, hooks, context }) {
  const page = await browser.newPage();
  page.setDefaultTimeout(timeout);
  const edited = await withRequestPolicy(page, { mode: 'deny' }, { allowedOrigins: [base] }, async () => {
    const response = await page.goto(sourceUrl, { waitUntil: 'load', timeout });
    if (!response?.ok()) throw new Error('Cannot open the source document for beforeLayout.');
    // Force layout first so the browser requests the fonts that the text needs.
    await page.waitForFunction(async () => {
      document.documentElement.getBoundingClientRect();
      await document.fonts.ready;
      return true;
    }, { timeout });
    const result = await invokeHook(hooks, 'beforeLayout', { ...context, page, html });
    if (result === undefined) return page.content();
    if (typeof result !== 'string' || !result.trim()) {
      throw new ReadmePressError('The beforeLayout hook must return HTML or undefined.', { code: 'ERR_BUILD_HOOK' });
    }
    return result;
  });
  await writeFile(htmlPath, edited, 'utf8');
}
