import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { PDFDocument } from 'pdf-lib';
import { linkInventory, runDiff } from './diff.mjs';
import { resolveManifestPdfPath } from './manifest.mjs';
import { layoutChecks } from './proof-layout.mjs';
import { cropArgs, textChecks } from './proof-text.mjs';
import { readMap } from './source-map.mjs';

const execute = promisify(execFile);
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const escape = (s) => s.replace(/[\x00-\x1f|<>]/gu, '_').replace(/([\[\]\\])/gu, '\\$1');
const exists = (path) => lstatSync(path, { throwIfNoEntry: false }) !== undefined;

async function input(file, quality, checks = 'layout') {
  const path = resolve(file);
  const dir = dirname(path);
  const manifest = JSON.parse(readFileSync(path, 'utf8'));
  const selected = quality ?? manifest.primaryQuality;
  if (!['normal', 'high', 'print'].includes(selected)) throw new Error('Invalid proof quality.');
  const output = manifest.outputs?.[selected];
  const map = readMap(dir, output);
  if (map.proof?.version !== 1 || (checks !== 'layout' && !Array.isArray(map.proof.formulas))) {
    throw new Error('Set proof to true and build the book again.');
  }
  if (map.sourceCommit !== (manifest.sourceCommit ?? null) || map.releaseVersion !== (manifest.releaseVersion ?? null)) {
    throw new Error('The revision in the source map differs from the manifest.');
  }
  const pdf = resolveManifestPdfPath(dir, output, { quality: selected });
  const bytes = readFileSync(pdf);
  if (digest(bytes) !== output.sha256) throw new Error('The PDF does not match its manifest.');
  const doc = await PDFDocument.load(bytes);
  if (doc.getPageCount() !== map.pageCount) throw new Error('The PDF page count differs from the map.');
  const formulas = new Set(map.proof.formulas);
  const entries = new Map(map.blocks.map((block) => [block.id, {
    block, expected: map.proof.expectations[block.id], formula: formulas.has(block.id), fragments: [],
  }]));
  for (const box of map.proof.fragments) {
    const entry = entries.get(box.id);
    if (!entry || !Number.isSafeInteger(box.page) || box.page < 1 || box.page > map.pageCount
      || ![box.x, box.y, box.width, box.height].every((n) => Number.isFinite(n) && Math.abs(n) <= 100_000)
      || box.width < 0 || box.height < 0) throw new Error('Invalid proof region in the source map.');
    entry.fragments.push(box);
  }
  return { pdf, map, quality: selected, entries: [...entries.values()], sizes: doc.getPages().map((p) => p.getSize()) };
}

async function proofChecks(book, checks, pdfium) {
  const findings = [];
  const add = (block, box, severity, code, detail, data) => {
    const { kind, file, line } = block;
    const item = { severity, code, file, kind, line, page: box?.page ?? null, detail, ...data };
    if (box) {
      const { page, x, y, width, height } = box;
      item.box = { page, x, y, width, height };
    }
    findings.push(item);
  };
  for (const { block, expected, formula, fragments } of book.entries) {
    if (fragments.some((b) => b.width > 0 && b.height > 0)) continue;
    if (expected || formula || (checks !== 'text' && ['image', 'code', 'table', 'math'].includes(block.kind))) {
      add(block, fragments[0], 'error', 'NOT_PRINTED', 'The source has no visible region in the PDF layout.');
    }
  }

  let layoutRegions = 0, textRegions = 0;
  if (checks !== 'layout') textRegions = await textChecks(book.entries, book.pdf, pdfium, add);
  if (checks !== 'text') {
    layoutChecks(book.entries, book.sizes, add);
    layoutRegions = book.map.proof.fragments.length;
  }
  const errors = findings.filter((item) => item.severity === 'error').length;
  const warnings = findings.length - errors;
  const count = (n, label) => n + ' ' + label + (n === 1 ? '' : 's');
  const summary = count(errors, 'error') + ', ' + count(warnings, 'warning') + '. Checked '
    + count(textRegions, 'text region') + ' and ' + count(layoutRegions, 'layout region') + '.';
  return {
    ok: !errors, checks, quality: book.quality, pdfSha256: book.map.pdfSha256,
    summary, textRegions, layoutRegions, errors, warnings, findings,
  };
}

async function compareBuilds(original, revised, current, temp) {
  const previous = await input(original, current.quality);
  const diff = await runDiff({ from: original, to: revised, out: join(temp, 'comparison'), quality: current.quality });
  const source = (book) => JSON.stringify(book.map.blocks.map((b) => [b.file, b.kind, b.sha256]));
  const links = (book) => JSON.stringify(linkInventory(book.map.links));
  const minSize = (entry) => Math.min(...entry.fragments.map((box) => box.fontSize ?? Infinity));
  // Blank lines change block IDs but leave the ordered source blocks intact.
  const sameSource = source(previous) === source(current);
  const sizes = new Map(previous.entries.map((entry) => [entry.block.id, minSize(entry)]));
  const reducedFonts = current.entries.filter((entry, index) => {
    const size = sameSource ? minSize(previous.entries[index]) : sizes.get(entry.block.id);
    return Number.isFinite(size) && minSize(entry) < size - 0.01;
  }).length;
  return {
    report: 'comparison/README.md', summary: diff.summary, reducedFonts,
    sameSource, sameLinks: links(previous) === links(current),
  };
}

function markdown(result) {
  const lines = ['# PDF proof', '', result.summary, '', 'PDF SHA-256 `' + result.pdfSha256 + '`', ''];
  if (result.comparison) {
    const { summary, report, sameSource, sameLinks, reducedFonts } = result.comparison;
    lines.push('## [Compare the pages](' + report + ')', '', summary, '',
      '- Same source blocks, ' + sameSource, '- Same link targets, ' + sameLinks,
      '- Blocks with smaller type, ' + reducedFonts, '');
  }
  if (result.findings.some((f) => f.suggestion)) {
    lines.push('Review the [optional style changes](suggestions.css) before you use them.', '');
  }
  for (const finding of result.findings) {
    const { severity, code, page, file, line, detail, crop } = finding;
    lines.push('## ' + severity + ' / ' + code, '',
      'Page ' + (page ?? '?') + ' · ' + escape(file) + ' line ' + line, '', detail, '');
    if (crop) lines.push('![PDF area](' + crop + ')', '');
    for (const [name, value] of Object.entries({ expected: finding.expected, ...finding.actual })) {
      if (value === undefined) continue;
      lines.push(name, '', ...value.split(/\r?\n/u).map((part) => '    ' + part), '');
    }
  }
  return lines.join('\n') + '\n';
}

async function writeReport(temp, pdf, result, crops) {
  const rules = new Set();
  for (const [i, finding] of result.findings.entries()) {
    if (finding.suggestion) rules.add(finding.suggestion);
    if (!crops || !finding.box || !finding.box.width || !finding.box.height) continue;
    const name = 'area-' + (i + 1);
    const args = ['-png', '-singlefile', ...cropArgs(finding.box, 12), pdf, join(temp, name)];
    await execute('pdftoppm', args, { timeout: 30_000 });
    finding.crop = name + '.png';
  }
  if (rules.size) writeFileSync(join(temp, 'suggestions.css'), [...rules].join('\n') + '\n');
  writeFileSync(join(temp, 'report.json'), JSON.stringify(result, null, 2) + '\n');
  writeFileSync(join(temp, 'README.md'), markdown(result));
}

/** Compare each printed text region with its intended content. Never load project code. */
export async function runProof({ manifestPath, quality, out, checks = 'all', pdfium = false, crops = false, compare } = {}) {
  if (!manifestPath) throw new Error('Specify the manifest for the proof.');
  if (!['all', 'text', 'layout'].includes(checks)) throw new Error('Select all, text or layout for proof checks.');
  if ((compare || crops) && !out) throw new Error('Specify --out for the comparison or crops.');
  if (pdfium && checks === 'layout') throw new Error('Select text or all for PDFium checks.');
  const target = out && resolve(out);
  if (target && exists(target)) throw new Error('Select a new report directory.');
  const book = await input(manifestPath, quality, checks);
  const result = await proofChecks(book, checks, pdfium);
  let temp;
  try {
    if (target) {
      mkdirSync(dirname(target), { recursive: true });
      temp = mkdtempSync(join(dirname(target), '.proof-'));
      if (compare) {
        result.comparison = await compareBuilds(compare, manifestPath, book, temp);
        const { sameSource, sameLinks, reducedFonts } = result.comparison;
        if (!sameSource || !sameLinks || reducedFonts) {
          result.ok = false;
          result.summary += ' The candidate changed the source, links or font size. Check the comparison.';
        }
      }
      await writeReport(temp, book.pdf, result, crops);
    }
    if (digest(readFileSync(book.pdf)) !== book.map.pdfSha256) throw new Error('The PDF changed during proof checks.');
    if (target) {
      if (exists(target)) throw new Error('The report directory already exists.');
      renameSync(temp, target);
      result.report = join(target, 'README.md');
    }
    return result;
  } finally {
    if (temp) rmSync(temp, { recursive: true, force: true });
  }
}
