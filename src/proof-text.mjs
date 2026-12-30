import { execFile } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execute = promisify(execFile);
const switches = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;
const lines = (text) => text.replace(/\r\n?/gu, '\n').replace(/\n?\f$/u, '').replace(/\n+$/u, '');
const prose = (text) => text.normalize('NFC').replace(switches, '').replace(/\s+/gu, ' ').trim();
const sample = (text) => text.length <= 240 ? text : text.slice(0, 120) + '…' + text.slice(-120);
const options = { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 120_000 };

async function pdfiumText(pdf, regions) {
  const script = fileURLToPath(new URL('./proof-pdfium.py', import.meta.url));
  try {
    const job = execute('python3', ['-I', script, pdf], options);
    const [result] = await Promise.all([job, pipeline([JSON.stringify(regions)], job.child.stdin)]);
    return JSON.parse(result.stdout);
  } catch (cause) {
    throw new Error('PDFium extraction failed. Check python3 and pypdfium2 in the active environment.', { cause });
  }
}

// The crop excludes other occurrences on the same page, such as a running header.
// No range can spill into a different page or the contents.
export function cropArgs(box, margin = 0) {
  const left = Math.max(0, Math.floor(box.x - margin)), top = Math.max(0, Math.floor(box.y - margin));
  return ['-r', '72', '-f', box.page, '-l', box.page, '-x', left, '-y', top,
    '-W', Math.max(1, Math.ceil(box.x + box.width + margin) - left),
    '-H', Math.max(1, Math.ceil(box.y + box.height + margin) - top)].map(String);
}

export function checkExtractedText(block, box, actual, add) {
  const code = block.kind === 'code';
  const normalize = code ? lines : prose;
  const expected = normalize(box.text);
  const results = Object.values(actual).map(normalize);
  if (results.every((text) => text === expected)) return;
  const details = {
    expected: sample(box.text),
    actual: Object.fromEntries(Object.entries(actual).map(([name, value]) => [name, sample(value)])),
  };
  if (results.some((text) => text === expected)) {
    add(block, box, 'warning', 'READER_DIFFERENCE', 'Only one extractor returned the expected text.', details);
  } else if (code && results.every((text) => prose(text) === prose(expected))) {
    add(block, box, 'warning', 'CODE_SPACING', 'Check indentation, line breaks and direction marks after copy.', details);
  } else if (results.every((text) => !text.trim())) {
    add(block, box, 'error', 'TEXT_MISSING', 'No text came from this region.', details);
  } else {
    add(block, box, ['paragraph', 'listItem'].includes(block.kind) ? 'warning' : 'error', 'TEXT_MISMATCH',
      'The extracted text differs from this source region.', details);
  }
}

// Pagination can consume a newline at the start or end of each code fragment.
export function codeLayout(parts, expected) {
  let text = '';
  for (const part of parts) {
    if (part && text && expected[text.length] === '\n' && !expected.startsWith(part, text.length)
      && expected.startsWith(part, text.length + 1)) text += '\n';
    text += part;
  }
  return text;
}

export async function textChecks(entries, pdf, pdfium, add) {
  const jobs = [];
  for (const { block, expected, formula, fragments } of entries) {
    const first = fragments.find((b) => b.width && b.height);
    if (!first || (!expected && !formula)) continue;
    const parts = fragments.map((b) => b.text ?? '');
    const code = block.kind === 'code' && Boolean(expected);
    const rendered = code ? codeLayout(parts, expected) : parts.join('');
    if (expected && prose(rendered) !== prose(expected) && prose(parts.join(' ')) !== prose(expected)) {
      add(block, first, 'error', 'LAYOUT_TEXT', 'The layout changed the text before PDF export.', {
        expected: sample(expected), actual: { layout: sample(rendered) },
      });
    } else if (code && lines(rendered) !== lines(expected)) {
      add(block, first, 'warning', 'CODE_SPACING', 'Check the indentation and line breaks in the layout.', {
        expected: sample(expected), actual: { layout: sample(rendered) },
      });
    }
    if (formula) {
      add(block, first, 'warning', 'MANUAL_TEXT', 'Check this formula and its text manually. The PDF text check skipped this block.');
      continue;
    }
    for (const box of fragments) {
      if (box.text?.trim() && box.width && box.height) jobs.push({ block, box });
    }
  }

  const secondary = pdfium && await pdfiumText(pdf, jobs.map(({ box }) => {
    const { x, y, width, height, page } = box;
    return { x, y, width, height, page };
  }));
  for (const [i, { block, box }] of jobs.entries()) {
    const args = ['-enc', 'UTF-8', '-layout', ...cropArgs(box), pdf, '-'];
    const { stdout: poppler } = await execute('pdftotext', args, options);
    checkExtractedText(block, box, { poppler: lines(poppler), ...(pdfium ? { pdfium: lines(secondary[i]) } : {}) }, add);
  }
  return jobs.length;
}
