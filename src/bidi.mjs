// Central bidirectional-text policy for book content and covers.
//
// Keep source text in logical order. We only choose a base direction and mark
// technical runs as isolated LTR spans, leaving the Unicode Bidirectional
// Algorithm in the browser to perform the final visual layout.

const ARABIC_LETTER_RE = /(?=\p{Script=Arabic})\p{Letter}/u;
const ARABIC_SLASH_BOUNDARY_RE = /(?=\p{Script=Arabic})\p{Letter}\/$/u;
const LATIN_RE = /[A-Za-z]/u;
const DIGIT_RE = /[0-9\u06F0-\u06F9]/u;
const PERSIAN_MARK_RE = /[،؛]/u;
// The last stop in "U.S." or "wait..." belongs to the word.
const WORD_STOP_RE = /(?:\.|\b[A-Za-z]\.[A-Za-z])\.$/u;
const SENTENCE_START_RE = /[.!?؟]\s|[«“"]/u;
const STRUCTURED_RE = /[\[\]{}()=+*/×÷−<>≤≥≈:.,٫٬%٪]/u;

// Directional overrides and isolates in source text are almost always an
// author workaround. Generated <bdi> elements are explicit and inspectable,
// so the engine never needs to inject invisible controls.
export const BIDI_CONTROL_RE = /[\u202A-\u202E\u2066-\u2069]/u;

// A leading slash belongs to a path only at a token boundary. In Persian
// prose such as نقش/Context it is the authored separator, not part of Context.
const LATIN_TOKEN_SOURCE = String.raw`(?:[A-Za-z][A-Za-z0-9+.-]*://|--|(?<![\p{L}\p{N}])[/\\])?(?:[A-Za-z](?:[A-Za-z0-9۰-۹./+#&_%\-]|['’](?=[A-Za-z]))*|[0-9۰-۹][A-Za-z0-9۰-۹./+#&_%\-]*[A-Za-z][A-Za-z0-9۰-۹./+#&_%\-]*)`;
const LATIN_RUN_SOURCE = String.raw`${LATIN_TOKEN_SOURCE}(?:[ \t]+(?:[A-Za-z0-9۰-۹./+#&_%\-]|(?<=[A-Za-z])['’](?=[A-Za-z]))+)*`;
// An EPUB page can wrap a Latin term with its Latin explanation, such as LLM (Large Language Model).
const TERM_PATTERN = { source: String.raw`${LATIN_RUN_SOURCE}[ \t]+\([A-Za-z][^()\n]*\)`, whole: true };
const CALL_SOURCE = String.raw`${LATIN_TOKEN_SOURCE}\([^()\n]*\)`;
const PAREN_TECH_SOURCE = String.raw`\([^()\n]*[A-Za-z0-9۰-۹][^()\n]*\)`;
const BRACKET_TECH_SOURCE = String.raw`(?:\[[^\]\n]*[A-Za-z0-9۰-۹][^\]\n]*\]|\{[^}\n]*[A-Za-z0-9۰-۹][^}\n]*\})`;
// Keep unspaced numeric ranges in one isolate. Separate isolates for ۲ and
// -۳ reverse their authored order inside RTL prose.
const NUMBER_SOURCE = String.raw`(?:[=≈<>≤≥+*/×÷−-][ \t]*)?\$?[+\-−]?[0-9۰-۹]+(?:[.,٫٬:][0-9۰-۹]+)*(?:[%٪])?(?:[-−][0-9۰-۹]+(?:[.,٫٬:][0-9۰-۹]+)*(?:[%٪])?)*`;
const ASSIGNMENT_SOURCE = String.raw`${LATIN_TOKEN_SOURCE}[ \t]*=[ \t]*(?:\$?[+\-−]?[0-9۰-۹]+(?:[.,٫٬:][0-9۰-۹]+)*(?:[%٪])?|${LATIN_TOKEN_SOURCE})`;
const TECHNICAL_PATTERNS = [
  { source: CALL_SOURCE, whole: true },
  { source: PAREN_TECH_SOURCE, whole: true },
  { source: BRACKET_TECH_SOURCE, whole: true },
  { source: ASSIGNMENT_SOURCE, whole: false },
  { source: LATIN_RUN_SOURCE, whole: false },
  { source: NUMBER_SOURCE, whole: false },
];

function normalizeDirection(direction) {
  return direction === 'ltr' ? 'ltr' : 'rtl';
}

function technicalMatches(text, terms) {
  const matches = [];
  for (const [priority, pattern] of [...(terms ? [TERM_PATTERN] : []), ...TECHNICAL_PATTERNS].entries()) {
    const re = new RegExp(pattern.source, 'gu');
    for (const match of text.matchAll(re)) {
      // A parenthesized/bracketed Persian sentence may contain a year. Do not
      // turn the whole phrase LTR, but keep scanning its inner technical runs.
      // A Persian comma between names, as in (EAGLE-3، MTP), makes an RTL list.
      if (pattern.whole && (ARABIC_LETTER_RE.test(match[0])
        || (LATIN_RE.test(match[0]) && PERSIAN_MARK_RE.test(match[0])))) continue;
      matches.push({
        index: match.index,
        text: match[0],
        end: match.index + match[0].length,
        priority,
      });
    }
  }
  return matches.sort((left, right) => (
    left.index - right.index
    || left.priority - right.priority
    || right.end - left.end
  ));
}

// The full stop of a Persian sentence stays outside the LTR run. A sentence
// without Persian letters or digits before the run keeps its own full stop.
function endsPersianSentence(run, before) {
  return run.endsWith('.') && !WORD_STOP_RE.test(run)
    && /\p{Script=Arabic}/u.test(before.split(SENTENCE_START_RE).at(-1));
}

/**
 * Split mixed prose into logical-order text and isolated LTR runs.
 * `before` is the text of the same line before this value. With `terms`, a Latin term
 * and its Latin explanation in brackets are one run.
 */
export function segmentBidiText(value, before = '', { terms = false } = {}) {
  const text = String(value ?? '');
  const segments = [];
  let last = 0;
  let keepNativeUntil = 0;
  for (const match of technicalMatches(text, terms)) {
    if (match.index < keepNativeUntil) continue;
    if (match.index < last) continue;
    // A slash joining Persian and Latin is author punctuation. Browser bidi
    // keeps it between scripts only when the following Latin run stays native;
    // an adjacent <bdi> pulls the neutral slash to the run's left edge.
    if (ARABIC_SLASH_BOUNDARY_RE.test(text.slice(0, match.index))) {
      keepNativeUntil = match.end;
      continue;
    }
    if (match.index > last) {
      segments.push({ text: text.slice(last, match.index), direction: null });
    }
    const stop = endsPersianSentence(match.text, before + text.slice(0, match.index));
    const end = stop ? match.end - 1 : match.end;
    segments.push({ text: text.slice(match.index, end), direction: 'ltr' });
    last = end;
  }

  if (last < text.length) segments.push({ text: text.slice(last), direction: null });
  return segments.length ? segments : [{ text, direction: null }];
}

const RTL_LETTER = String.raw`(?=\p{Script=Arabic})\p{Letter}`;
// A string of a program with its quotes, or a comment with its sign.
const LITERAL_RE = /("""|''')[^]*?(?:\1|$)|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`[^`]*`|(?<!\S)(?:#|\/\/).*/gu;
// These parts keep their place from left to right: quotes, escapes, {values}, line ends and the sign of a comment.
const LITERAL_PART_RE = new RegExp(String.raw`(["'\x60]+|\\(?:u[\dA-Fa-f]{4}|x[\dA-Fa-f]{2}|.)|\{(?:(?!${RTL_LETTER})[^{}\n])*\}|\n|^(?:#+|\/\/+)[ \t]*)`, 'u');
const CELL_RE = /(\n|\t|["'`]| {2,})/u;
// A Persian amount starts with its number. A last mark and a closing bracket belong to the text before them.
const RTL_RUN_RE = new RegExp(String.raw`(?:[۰-۹][۰-۹٫٬.,/]* )?${RTL_LETTER}(?:.*(?:${RTL_LETTER}|[۰-۹]))?[\p{M}\u200C]*[.!؟?،؛…%٪»)\]]*`, 'u');

function rtlRun(part, { sentence = false, last = false } = {}) {
  const match = part.match(RTL_RUN_RE);
  if (!match) return [{ text: part, direction: null }];
  let start = match.index, end = start + match[0].length;
  // A comment such as "GPU چیه؟" starts with a Latin word, and "مثل 2027-03-21" ends with a date.
  if (sentence && /^[A-Za-z0-9][\w.%-]* $/u.test(part.slice(0, start))) start = 0;
  if (sentence && last) end = part.trimEnd().length;
  else if (last && part[end] === ':') end += 1;
  // Keep both brackets of a pair on the same side.
  const extra = () => {
    const run = part.slice(start, end);
    return (run.match(/[»)\]]/gu) ?? []).length - (run.match(/[«([]/gu) ?? []).length;
  };
  while (/[»)\]]/u.test(part[end - 1]) && extra() > 0) end -= 1;
  while (/[«([]/u.test(part[start - 1] ?? '') && extra() > 0) start -= 1;
  const run = part.slice(start, end);
  return [
    { text: part.slice(0, start), direction: null },
    { text: run, direction: 'rtl', segments: segmentBidiText(run) },
    { text: part.slice(end), direction: null },
  ];
}

/**
 * Split code or program output, which runs from left to right. Each Persian piece in it is an RTL segment
 * with LTR segments of its own. Without them, two strings change places, and a full stop moves to the first word.
 */
export function segmentCodeText(value) {
  const segments = [];
  const add = (parts, sentence) => parts.forEach((part, i) => {
    const next = parts[i + 1]; // A colon before a {value} or a wide space stays between the two parts.
    const last = next === undefined || /^["'`\n\\]/u.test(next);
    segments.push(...(i % 2 ? [{ text: part, direction: null }] : rtlRun(part, { sentence, last })));
  });
  let from = 0;
  for (const { index, 0: literal } of value.matchAll(LITERAL_RE)) {
    add(value.slice(from, index).split(CELL_RE), false);
    add(literal.split(LITERAL_PART_RE), true);
    from = index + literal.length;
  }
  add(value.slice(from).split(CELL_RE), false);
  return segments.filter(({ text }) => text);
}

/**
 * Classify a text container without changing its source order.
 * Numeric and mathematical blocks are LTR even though they have no Latin
 * strong character. Mixed prose keeps the document direction and isolates
 * only its technical runs.
 */
export function analyzeBidiText(value, options = {}) {
  const text = String(value ?? '');
  const context = options.context ?? 'prose';
  const documentDirection = normalizeDirection(options.documentDirection);
  const hasArabic = ARABIC_LETTER_RE.test(text);
  const hasLatin = LATIN_RE.test(text);
  const hasDigit = DIGIT_RE.test(text);
  const hasStructure = STRUCTURED_RE.test(text);

  let direction;
  if (context === 'code' || context === 'formula') {
    direction = 'ltr';
  } else if (!hasArabic && (hasLatin || hasDigit)) {
    direction = 'ltr';
  } else if (hasArabic && !hasLatin && !hasDigit && !hasStructure) {
    direction = 'rtl';
  } else {
    direction = documentDirection;
  }

  let kind = 'neutral';
  if (context === 'code') kind = 'code';
  else if (context === 'formula' || (!hasArabic && hasDigit && hasStructure)) kind = 'formula';
  else if (hasArabic && (hasLatin || hasDigit || hasStructure)) kind = 'mixed';
  else if (hasArabic) kind = 'rtl-prose';
  else if (hasLatin || hasDigit) kind = 'ltr-text';

  return {
    text,
    direction,
    kind,
    segments: direction === 'ltr'
      ? [{ text, direction: null }]
      : segmentBidiText(text),
    hasSourceControls: BIDI_CONTROL_RE.test(text),
  };
}

/** Build a serializable cover/body text specification. */
export function createBidiSpec(value, options = {}) {
  const analysis = analyzeBidiText(value, options);
  return {
    direction: analysis.direction,
    kind: analysis.kind,
    segments: analysis.segments,
  };
}

/**
 * Browser-safe DOM writer. This function is intentionally self-contained so
 * Puppeteer can serialize it and execute it in the cover page.
 */
export function applyBidiSpecToElement(element, spec) {
  const ownerDocument = element.ownerDocument;
  const fragment = ownerDocument.createDocumentFragment();
  for (const segment of spec.segments) {
    if (!segment.direction) {
      fragment.append(ownerDocument.createTextNode(segment.text));
      continue;
    }
    const isolated = ownerDocument.createElement('bdi');
    isolated.setAttribute('dir', segment.direction);
    isolated.className = 'bidi-isolate';
    isolated.textContent = segment.text;
    fragment.append(isolated);
  }
  element.replaceChildren(fragment);
  element.setAttribute('dir', spec.direction);
  element.setAttribute('data-bidi-kind', spec.kind);
}
