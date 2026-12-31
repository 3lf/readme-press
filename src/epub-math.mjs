import rehypeParse from 'rehype-parse';
import rehypeStringify from 'rehype-stringify';
import { unified } from 'unified';

const xml = unified().use(rehypeParse, { fragment: true }).use(rehypeStringify);

const RELATION = /^[=≠≈≡≅≃∼∝<>≤≥≪≫≺≻⪯⪰∈∉⊂⊃⊆⊇←→↔⇐⇒⇔⟵⟶⟷⟸⟹⟺↦]$/u;
const SUM = /^[+−±∓∪∩∨∧⊕⊖]$/u;
const PRODUCT = /^[×⋅·∘∗⊙⊗÷]$/u;
const OPEN = /^[([{⟨⌈⌊]$/u;
const CLOSE = /^[)\]}⟩⌉⌋]$/u;
const BAR = /^[∣∥]$/u;

const text = (node) => node.value ?? node.children.map(text).join('');
const total = (nodes, size) => nodes.reduce((sum, node) => sum + size(node), 0);
const isGap = (node) => node?.tagName === 'mspace'
  && (parseFloat(node.properties.width) >= 1 || node.properties.linebreak !== undefined);

// An exponent can surround a closing bracket, and a label can surround a relation. Find the sign.
function base(node) {
  while (/^m(?:sub|sup|under|over|o$)/u.test(node?.tagName) && node.children[0]?.type === 'element') node = node.children[0];
  return node;
}

function operator(node) {
  const { tagName, children } = base(node) ?? {};
  if (tagName !== 'mo') return null;
  const value = children.map(text).join('');
  return RELATION.test(value) ? 'relation' : SUM.test(value) ? 'sum' : PRODUCT.test(value) ? 'product' : null;
}

// The space around a sign in em.
function space(node) {
  if (node.properties.separator === 'true') return 0.17;
  if (/^[∣∥…⋯]$/u.test(text(node))) return 0.56;
  return { relation: 0.56, sum: 0.45, product: 0.45 }[operator(node)] ?? 0;
}

function glyph(char) {
  if (/[\u200B-\u200F\u2061-\u2064]/u.test(char)) return 0;
  if (/[\u2009\u200A]/u.test(char)) return 0.17;
  if (/[\s.,:;!'′∣|⋅،؛٫٬]/u.test(char)) return 0.3;
  if (/[fijlrtI()[\]{}⟨⟩]/u.test(char)) return 0.38;
  if (/[∑∏]/u.test(char)) return 1.4;
  if (/[mwسشصض]/u.test(char)) return 0.86;
  if (/[MW←→⇒⇔∞…⋯]/u.test(char)) return 1;
  return /[\p{Lu}\p{Sm}]/u.test(char) ? 0.76 : 0.55;
}

export const textWidth = (value) => total([...value], glyph);

// Estimate the width in em. The math font of the reader is unknown, so round up.
function measure(node, display) {
  if (node.type === 'text') return textWidth(node.value);
  const { tagName: tag, properties: p, children } = node;
  const size = (child) => measure(child, display), small = (child) => measure(child, false);
  if (tag === 'mspace') return parseFloat(p.width) || 0;
  if (tag === 'mfrac') return Math.max(...children.map(small)) * (display ? 1 : 0.72) + 0.2;
  if (tag === 'mtable') return Math.max(0, ...children.map((row) => total(row.children, (cell) => measure(cell, true) + 1)));
  if (/^m(?:sub|sup|under|over)/u.test(tag)) {
    const script = Math.max(...children.slice(1).map(small)) * 0.72;
    // The limits of a sum stand beside it in a line of text.
    const beside = tag.startsWith('ms') || (!display && children[0].tagName === 'mo');
    return beside ? size(children[0]) + script : Math.max(size(children[0]), script);
  }
  if (p.fence === 'true') return 0.8;
  if (tag === 'msqrt' || tag === 'mroot') return total(children, size) + 1;
  if (tag === 'mo') return total(children, size) + space(node);
  return total(children, p.displaystyle === undefined ? size : (child) => measure(child, p.displaystyle === 'true'));
}

// List the positions where a typesetter can cut, with the number of open brackets around each one.
function positions(row) {
  const cuts = [], open = [];
  // Brackets with a flexible height need their complete content.
  if (row.some((node) => node.properties.fence === 'true')) return cuts;
  let operand = false;
  row.forEach((node, at) => {
    const { tagName } = base(node), value = text(base(node)), kind = operator(node);
    if (isGap(node)) {
      // An arrow between two spaces stays with the formula after it.
      const arrow = operator(row[at - 1]) === 'relation' && (at === 1 || isGap(row[at - 2]));
      if (!arrow) cuts.push({ at, kind: 'gap', depth: open.length });
      operand = false;
    }
    if (!value.trim()) return;
    // A sign after another sign, a comma or a bracket belongs to the next number.
    if (kind && operand) cuts.push({ at, kind, depth: open.length });
    if (node.properties.separator === 'true') cuts.push({ at: at + 1, kind: 'list', depth: open.length });
    const bar = tagName === 'mi' && BAR.test(value);
    const closing = bar ? open.at(-1) === value : CLOSE.test(value);
    if (closing) open.length = Math.max(0, bar ? open.length - 1 : open.findLastIndex((item) => !BAR.test(item)));
    else if (bar || OPEN.test(value)) open.push(value);
    operand = closing || value === '!' || !(bar || tagName === 'mo' || value.endsWith('\u2061'));
  });
  return cuts;
}

// Cut at the strongest positions first, and go on only inside a part that is still too wide.
// Do not leave a part below `least` em alone on its line. Cut inside brackets as the last choice.
const steps = [[0, 3.5], [0, 2], [1, 3.5], [2, 3.5]].flatMap(([depth, least], i) => (
  ['list', 'relation', 'sum', 'product'].map((kind) => ({ kind, depth, least, last: i > 0 }))));

function divide(row, limits, width) {
  const cuts = positions(row);
  const size = (start, end) => width(row.slice(start, end));
  function part(start, end, [step, ...rest]) {
    if (!step || size(start, end) <= (step.last ? limits.last : limits.part)) return [row.slice(start, end)];
    const inside = cuts.filter(({ at, depth }) => at > start && at < end && depth === step.depth);
    // A line "2 + 3" before a line "× 4" looks like a different calculation.
    if (step.kind === 'product' && inside.some(({ kind }) => kind === 'sum')) return part(start, end, rest);
    const ranges = [];
    let from = start;
    for (const { at, kind } of inside) {
      if (kind !== step.kind || size(from, at) < step.least) continue;
      // Without this form, the first sign in a row loses its space.
      if (operator(row[at])) base(row[at]).properties.form = 'infix';
      ranges.push([from, at]);
      from = at;
    }
    if (!ranges.length) return part(start, end, rest);
    return [...ranges, [from, end]].flatMap(([a, b]) => {
      const nodes = part(a, b, rest);
      // One side of a chain moves to the next line as a whole.
      return step.kind === 'relation' && nodes.length > 1 ? [{ nodes }] : nodes;
    });
  }
  const gaps = cuts.filter(({ kind, depth }) => kind === 'gap' && depth === 0).map(({ at }) => at);
  const starts = [0, ...gaps.map((at) => at + 1)], ends = [...gaps, row.length];
  return {
    formulas: starts.flatMap((start, i) => (start < ends[i] ? [part(start, ends[i], steps)] : [])),
    gap: Math.max(0, ...gaps.map((at) => parseFloat(row[at].properties.width) || 1)),
  };
}

const element = (tagName, properties, children) => ({ type: 'element', tagName, properties, children });
const between = (nodes, node) => nodes.flatMap((item, i) => (i ? [node, item] : [item]));

const isBlank = (node) => /^[\s\u2063]*$/u.test(text(node));

// TeX sets a thin space between a function name and the operands beside it, but not before a bracket.
// MathML has no space there, so 2 ln n reads as 2lnn. KaTeX marks the end of a name with U+2061.
function addThinSpaces(node) {
  let added = (node.children ?? []).map(addThinSpaces).some(Boolean);
  if (!/^m(?:row|style|td|sqrt)$/u.test(node.tagName)) return added;
  const row = node.children;
  node.children = row.flatMap((item, i) => {
    if (!i || isBlank(row[i - 1]) || isBlank(item)) return [item];
    const last = base(row[i - 1]), value = text(last);
    let first = item;
    while (/^m(?:row|style|sub|sup|under|over)/u.test(first.tagName) && first.children[0]?.type === 'element') [first] = first.children;
    const name = /.\u2061$/u.test(text(base(item))) || (row[i + 1] && text(row[i + 1]) === '\u2061');
    const thin = value.endsWith('\u2061') ? first.tagName !== 'mo'
      : name && !BAR.test(value) && (last.tagName !== 'mo' || CLOSE.test(value));
    if (!thin) return [item];
    added = true;
    return [element('mspace', { width: '0.17em' }, []), item];
  });
  return added;
}

/**
 * Readers do not wrap a line inside a MathML element, and in page mode they can hide a block
 * that scrolls sideways. Cut a wide formula into complete MathML elements, without a change to
 * its content or order. The reader wraps these parts like words. The style sheet uses `style`.
 */
export function flowFormula(markup, display) {
  const [math] = xml.parse(markup).children;
  if (addThinSpaces(math)) markup = xml.stringify(math);
  let row = math.children[0].children.slice(0, 1);
  // Open the group around a complete formula, also the one that \displaystyle adds.
  while (row.length === 1 && (row[0].tagName === 'mrow'
    || (display && row[0].tagName === 'mstyle' && row[0].properties.displaystyle === 'true'))) row = row[0].children;
  const width = (nodes) => total(nodes, (node) => measure(node, display));
  const whole = { markup, width: width(row), style: display ? `--width:${width(row).toFixed(1)}` : '' };
  const limits = display ? { whole: 12, part: 12, last: 18 } : { whole: 8, part: 6, last: 10 };
  if (width(row) <= limits.whole) return whole;
  const { formulas, gap } = divide(row, limits, width);
  if (formulas.length === 1 && formulas[0].length === 1) return whole;

  const widest = (part) => (part.nodes ? Math.max(...part.nodes.map(widest)) : width(part));
  // Each group has a hanging indent of 1em.
  const extent = (part, indent) => (part.nodes
    ? Math.max(...part.nodes.map((node, i) => extent(node, indent + (i ? 1 : 0)))) : width(part) + indent);
  const styles = [display && `--width:${Math.max(...formulas.map((nodes) => extent({ nodes }, 0))).toFixed(1)}`,
    gap && `word-spacing:${gap - 0.25}em`]; // A space has a width of its own.
  function flow(part) {
    if (part.nodes) return element('bdi', { dir: 'ltr' }, between(part.nodes.map(flow), element('wbr', {}, [])));
    return element('math', { xmlns: math.properties.xmlns, ...(display && { displaystyle: 'true' }) }, part);
  }
  const children = between(formulas.map((nodes) => flow({ nodes })), { type: 'text', value: ' ' });
  const parts = xml.stringify({ type: 'root', children }).replaceAll('<wbr>', '<wbr />');
  return { markup: parts, width: widest({ nodes: formulas.flat() }), style: styles.filter(Boolean).join(';'), parts: true };
}
