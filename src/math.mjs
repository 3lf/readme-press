import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import remarkMath from 'remark-math';
import { visit } from 'unist-util-visit';
import { ReadmePressError } from './errors.mjs';
import { escapeHtmlAttribute } from './html.mjs';

// The math extension treats "$10 and $20" as an equation. Keep GitHub's
// backtick form, but reject an inline delimiter next to inner whitespace.
// Let the Markdown tokenizer handle escapes, code, HTML and fenced blocks.
function literalDollar(markdown) {
  const currency = {
    name: 'currency',
    tokenize(effects, ok, nok) {
      const at = this.now().offset;
      return (code) => {
        const end = markdown.indexOf('$', at + 1);
        if (end === at + 1 || end === -1) return nok(code);
        if (!/\s/u.test(markdown[at + 1]) && !/\s/u.test(markdown[end - 1])
          && !/\p{Nd}/u.test(markdown[end + 1])) return nok(code);
        effects.enter('data');
        effects.consume(code);
        effects.exit('data');
        return ok;
      };
    },
  };
  this.data('micromarkExtensions').push({ text: { 36: currency } });
}

export function parseContent(parser, markdown, config) {
  if (config.math) parser.use(remarkMath).use(literalDollar, markdown);
  return parser.parse(markdown);
}

export function mathAssets() {
  const dist = dirname(fileURLToPath(import.meta.resolve('katex')));
  const fonts = readdirSync(join(dist, 'fonts')).filter((f) => /\.(?:woff2?|ttf)$/u.test(f));
  const files = new Map([['LICENSE', join(dist, '..', 'LICENSE')]]);
  for (const name of ['katex.min.css', ...fonts.map((f) => `fonts/${f}`)]) {
    files.set(name, join(dist, name));
  }
  return files;
}

export async function renderMath(root, markdown, ctx) {
  const { default: katex } = await import('katex');
  visit(root, ['math', 'inlineMath', 'code'], (node, index, parent) => {
    if (node.type === 'code' && node.lang !== 'math') return;
    const { line, offset } = node.position.start;
    const file = ctx.sourceFile ?? 'README.md';
    const where = `${file}:${line}`;
    const inline = node.type === 'inlineMath';
    const tex = inline && /^`[\s\S]*`$/u.test(node.value) ? node.value.slice(1, -1) : node.value;
    const displayMode = !inline || markdown.startsWith('$$', offset)
      || (parent.type === 'paragraph' && parent.children.length === 1 && tex.startsWith('\\displaystyle'));
    let formula;
    try {
      formula = katex.renderToString(tex, {
        displayMode, output: ctx.epub?.math ?? 'html', throwOnError: true, maxExpand: 1000, maxSize: 20,
        strict: 'ignore',
        trust({ command }) { throw new Error(`The command ${command} is not allowed.`); },
      });
    } catch (cause) {
      throw new ReadmePressError(`${where}: ${cause.message}`, {
        code: 'ERR_MATH', details: { file, line }, cause,
      });
    }
    if (ctx.epub) {
      // Keep trusted KaTeX output out of raw author HTML and the bidi pass.
      const key = ctx.epub.equations.push({ formula, tex, displayMode }) - 1;
      parent.children[index] = {
        type: 'html', position: node.position,
        value: `<bdi dir="ltr" data-rp-formula="${key}"></bdi>`,
      };
      return;
    }
    // The bidi pass skips bdi descendants. Keep the equation in logical order.
    const block = node.data?.sourceId ? ` data-rp-block="${escapeHtmlAttribute(node.data.sourceId)}"` : '';
    const classes = displayMode ? 'rp-equation rp-display' : 'rp-equation';
    parent.children[index] = {
      type: 'html', position: node.position,
      value: `<bdi class="${classes}" dir="ltr" role="math" aria-label="${escapeHtmlAttribute(tex)}" data-rp-equation="${escapeHtmlAttribute(where)}"${block}>${formula}</bdi>`,
    };
  });
}

// Puppeteer runs this function in the layout document after fonts load.
export async function checkMathWidths() {
  await document.fonts.ready;
  const errors = [];
  for (const element of document.querySelectorAll('.rp-display[data-rp-equation]')) {
    if (element.clientWidth && element.scrollWidth > element.clientWidth + 1) {
      errors.push(`${element.dataset.rpEquation}: formula width ${element.scrollWidth}px exceeds ${element.clientWidth}px.`);
    }
  }
  if (errors.length) throw new Error(`Split the wide equations across lines.\n${errors.join('\n')}`);
}
