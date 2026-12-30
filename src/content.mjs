import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { checkRecordings } from './recordings.mjs';
import { mathAssets } from './math.mjs';

export { parseContent, renderMath, checkMathWidths } from './math.mjs';
export { bindSnippets } from './snippets.mjs';

export function contentInputs(config, ctx) {
  checkRecordings(config, ctx);
  const files = [...(ctx.snippetFiles ?? [])];
  if (config.math) {
    files.push(fileURLToPath(import.meta.resolve('katex')), ...mathAssets().values());
  }
  return files;
}

export function prepareContentAssets({ config, outputDir }) {
  if (!config.math) return;
  for (const [target, source] of mathAssets()) {
    const path = join(outputDir, 'assets/katex', target);
    mkdirSync(dirname(path), { recursive: true });
    copyFileSync(source, path);
  }
}

export function addContentStyles(html, config) {
  if (!config.math && !config.examples) return html;
  const styles = [];
  if (config.math) {
    styles.push('<link rel="stylesheet" href="assets/katex/katex.min.css">', `<style>
.rp-equation { direction: ltr; unicode-bidi: isolate; }
.rp-display { display: block; width: 100%; break-inside: avoid; text-align: center; }
.rp-display .katex-display { margin: 0; }
</style>`);
  }
  if (config.examples) {
    styles.push(`<style>
.rp-example { display: block; font-size: .85em; break-after: avoid; direction: ltr; overflow-wrap: anywhere; }
.rp-example + * { margin-block-start: 1mm; }
</style>`);
  }
  if (config.examples?.notes) {
    styles.push(`<style>
.rp-line-notes { border-inline-start: 0.18em solid currentColor; padding-inline-start: 0.8em; }
.rp-line-notes p { font-size: .9em; margin-block: 0.35em; break-inside: avoid; }
</style>`);
  }
  return html.replace('</head>', () => `${styles.join('\n')}\n</head>`);
}
