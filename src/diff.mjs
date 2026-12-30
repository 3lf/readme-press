// Compare two local builds. The Markdown report never contains absolute input paths.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import sharp from 'sharp';
import { resolveManifestPdfPath } from './manifest.mjs';
import { readMap } from './source-map.mjs';

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const escape = (value) => String(value).replace(/[\n\r|`<>]/gu, '_');

function snapshot(path, quality) {
  const dir = dirname(path);
  const manifest = JSON.parse(readFileSync(path, 'utf8'));
  const variant = quality ?? manifest.primaryQuality;
  if (!['normal', 'high', 'print'].includes(variant)) throw new Error(`Invalid diff quality: ${variant}`);
  const output = manifest.outputs?.[variant];
  if (!output) throw new Error(`The build has no ${variant} PDF.`);
  const pdf = resolveManifestPdfPath(dir, output, { quality: variant });
  if (digest(readFileSync(pdf)) !== output.sha256) throw new Error('The PDF does not match its manifest.');
  const count = output.pageCount;
  if (!Number.isSafeInteger(count) || count < 1) throw new Error('Invalid PDF page count.');
  const info = execFileSync('pdfinfo', [pdf], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } });
  if (Number(info.match(/^Pages:\s+(\d+)/mu)?.[1]) !== count) {
    throw new Error('The PDF page count does not match its manifest.');
  }
  const map = output.sourceMap ? readMap(dir, output) : null;
  const pages = Array.from({ length: count + 1 }, () => []);
  for (const block of map?.blocks ?? []) {
    for (const page of block.pages) {
      if (!Number.isSafeInteger(page) || page < 1 || page > count) throw new Error('Invalid page in the source map.');
      pages[page].push(block);
    }
  }
  const images = (manifest.generatedFiles ?? []).filter((f) => /^assets\/(?:figures|diagrams)\//u.test(f));
  return { pdf, map, pages, count, images, variant, sha256: output.sha256 };
}

// Keep repeated paragraphs distinct. Pair equal blocks within the section first.
// This pass uses queues so a long series of identical lines stays inexpensive.
function pairBlocks(before, after) {
  const original = new Set(before), revised = new Set(after), matches = [];
  for (const section of [true, false]) {
    const group = (b) => [b.file, section ? b.section : '', b.kind, b.sha256].join('\0');
    const byContent = new Map();
    for (const block of original) {
      const id = group(block);
      if (!byContent.has(id)) byContent.set(id, []);
      byContent.get(id).push(block);
    }
    for (const list of byContent.values()) list.reverse();
    for (const next of revised) {
      const prev = byContent.get(group(next))?.pop();
      if (!prev) continue;
      original.delete(prev);
      revised.delete(next);
      matches.push([prev, next]);
    }
  }
  return { matches, deleted: [...original], inserted: [...revised] };
}

function pairPages(base, next, matches) {
  const weights = new Map();
  for (const [a, b] of matches) {
    for (let i = 0; i < Math.min(a.pages.length, b.pages.length); i++) {
      const left = a.pages[i], right = b.pages[i];
      const id = `${left}/${right}`;
      if (!weights.has(id)) weights.set(id, { left, right, weight: 0 });
      weights.get(id).weight += a.kind === 'heading' ? 3 : 1;
    }
  }
  const used = new Set(), pairs = new Map();
  const align = (left, right) => {
    if (left > base.count || used.has(left) || pairs.has(right)) return;
    used.add(left);
    pairs.set(right, left);
  };
  for (const { left, right } of [...weights.values()].sort((a, b) =>
    b.weight - a.weight || Math.abs(a.left - a.right) - Math.abs(b.left - b.right))) align(left, right);
  for (let i = 1; i <= next.count; i++) align(i, i);
  const removed = [];
  for (let i = 1; i <= base.count; i++) if (!used.has(i)) removed.push(i);
  return { pairs, removed };
}

/** Match by source content and order. Treat page numbers as a fallback. */
export function compareSources(base, next) {
  const mapped = Boolean(base.map && next.map);
  const { matches, deleted, inserted } = pairBlocks(
    mapped ? base.map.blocks : [], mapped ? next.map.blocks : [],
  );
  const { pairs, removed } = pairPages(base, next, matches);
  const oldChanges = new Set(deleted.flatMap((b) => b.pages));
  const newChanges = new Set(inserted.flatMap((b) => b.pages));
  const matchesByBlock = new Map(matches);
  function classify(left, right, pixels) {
    if (!left) return 'added';
    if (!right) return 'removed';
    if (!mapped) return pixels ? 'visual' : 'unchanged';
    if (newChanges.has(right) || oldChanges.has(left)) return 'content';
    const a = base.pages[left], b = next.pages[right];
    if (a.length !== b.length || a.some((block, i) => matchesByBlock.get(block) !== b[i])) return 'reflow';
    if (left !== right && a.length) return 'moved';
    return pixels ? 'visual' : 'unchanged';
  }
  return { mapped, pairs, removed, deleted, inserted, classify };
}

// Render a bounded batch. Keep only one decoded pair in memory. Pages may move
// between batches, so cache files only while they are in the current window.
function renderer(build, dir) {
  mkdirSync(dir);
  return (page) => {
    if (!page) return null;
    const file = join(dir, `page-${String(page).padStart(String(build.count).length, '0')}.png`);
    if (!existsSync(file)) {
      for (const path of readdirSync(dir)) rmSync(join(dir, path));
      execFileSync('pdftoppm', [
        '-png', '-r', '96', '-f', String(page), '-l', String(Math.min(build.count, page + 11)),
        build.pdf, join(dir, 'page'),
      ], { stdio: 'pipe' });
    }
    return file;
  };
}

async function raster(file) {
  if (!file) return null;
  return sharp(file).removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
}

async function panels(original, revised, left, right, dir) {
  const a = await raster(original), b = await raster(revised);
  if (a && b && a.info.width === b.info.width && a.info.height === b.info.height && a.data.equals(b.data)) {
    return null;
  }
  const width = Math.max(a?.info.width ?? 0, b?.info.width ?? 0);
  const height = Math.max(a?.info.height ?? 0, b?.info.height ?? 0);
  const raw = { width, height, channels: 3 };
  const frame = async (img) => {
    if (!img) return Buffer.alloc(width * height * 3, 255);
    if (img.info.width === width && img.info.height === height) return img.data;
    return sharp(img.data, { raw: img.info }).extend({
      top: 0, left: 0, right: width - img.info.width, bottom: height - img.info.height, background: 'white',
    }).raw().toBuffer();
  };
  const before = await frame(a), after = await frame(b);
  const marked = Buffer.allocUnsafe(after.length);
  let changed = 0;
  for (let i = 0; i < marked.length; i += 3) {
    if (before[i] !== after[i] || before[i + 1] !== after[i + 1] || before[i + 2] !== after[i + 2]) {
      // A wholly new page needs a tinted preview. A solid color would hide it.
      const tone = a && b ? 0 : Math.round((a ? before : after)[i + 1] * 0.72);
      marked[i] = Math.min(255, 217 + tone);
      marked[i + 1] = 24 + tone;
      marked[i + 2] = 60 + tone;
      changed++;
    } else {
      const faint = 192 + (after[i + 1] >> 2);
      marked[i] = marked[i + 1] = marked[i + 2] = faint;
    }
  }
  const name = `page-${left ?? 'new'}-${right ?? 'gone'}`;
  const panel = sharp({ create: { width: width * 3 + 12, height, channels: 3, background: '#a3aab6' } })
    .composite([before, marked, after].map((input, i) => ({ input, raw, top: 0, left: i * (width + 6) })));
  const picture = `${name}.png`, thumb = `${name}-thumb.png`;
  await panel.png().toFile(join(dir, picture));
  await sharp(join(dir, picture)).resize({ width: 480, withoutEnlargement: true }).png().toFile(join(dir, thumb));
  return { changed, picture, thumb };
}

function delta(before, after) {
  const left = new Set(before), right = new Set(after);
  return {
    removed: [...left].filter((k) => !right.has(k)),
    added: [...right].filter((k) => !left.has(k)),
  };
}

// A wrapped link can have several PDF rectangles. Count it once. The position
// inside the file distinguishes links even if an edit exchanges two targets.
export function linkInventory(links) {
  const positions = new Map(), seen = new Set(), inventory = [];
  for (const link of links) {
    if (link.anchor != null) {
      if (seen.has(link.anchor)) continue;
      seen.add(link.anchor);
    }
    const owner = link.file ?? '(generated)';
    const n = (positions.get(owner) ?? 0) + 1;
    positions.set(owner, n);
    inventory.push(`${owner} [${n}] ${link.target}`);
  }
  return inventory;
}

function reportMarkdown(report, summary) {
  const text = [
    '# PDF comparison', '', summary, '',
    report.mapped
      ? 'Page pairs use matching source blocks. Check layout changes and new or missing content.'
      : 'Visual comparison only. At least one book has no source map. Page numbers may shift.',
    'A moved page can also have visual changes, such as a different page number.',
    '', 'Removed pages use old page numbers. All other groups use new page numbers.', '',
    '| Change | Pages |', '| --- | --- |',
    ...Object.entries(report.pages).map(([name, pages]) => `| ${name} | ${pages.join(', ') || '-'} |`),
  ];
  for (const [title, entries] of [['Removed blocks', report.deleted], ['New blocks', report.inserted]]) {
    if (!entries.length) continue;
    text.push('', `## ${title}`, '');
    for (const block of entries) {
      text.push(`- \`${escape(block.file)}#L${Number(block.line)}-L${Number(block.endLine)}\` (\`${escape(block.kind)}\`, pages ${block.pages.map(Number).join(', ') || 'unknown'})`);
    }
  }
  for (const name of ['images', 'links']) {
    const changes = report[name];
    if (!changes.added.length && !changes.removed.length) continue;
    text.push('', `## Changed ${name}`, '');
    for (const [kind, values] of Object.entries(changes)) {
      for (const value of values) text.push(`- ${kind} \`${escape(value)}\``);
    }
  }
  text.push('', '## Page details', '', 'Each picture shows the old page on the left and the new page on the right.',
    'The center marks changed pixels in red. Select a picture for its full size.', '');
  for (const { left, right, type, picture, thumb } of report.pairs) {
    if (!picture) continue;
    const label = `Old ${left ?? '-'} / New ${right ?? '-'} (${type})`;
    text.push(`### ${label}`, '', `[![${label}](${thumb})](${picture})`, '');
  }
  return text.join('\n') + '\n';
}

export async function runDiff({ from, to, out, quality } = {}) {
  if (![from, to, out].every((value) => typeof value === 'string' && value.trim())) {
    throw new Error('Specify --from, --to and --out for the PDF comparison.');
  }
  const base = snapshot(resolve(from), quality), next = snapshot(resolve(to), base.variant);
  const target = resolve(out);
  if (existsSync(target) && (!lstatSync(target).isDirectory() || readdirSync(target).length)) {
    throw new Error('Select a new or empty directory for the diff output.');
  }
  const source = compareSources(base, next);
  const pages = { content: [], visual: [], reflow: [], moved: [], added: [], removed: [], unchanged: [] };
  const pairs = [];
  const folder = dirname(target);
  mkdirSync(folder, { recursive: true });
  const temp = mkdtempSync(join(folder, '.readme-press-diff-'));
  try {
    const oldPage = renderer(base, join(temp, 'old'));
    const newPage = renderer(next, join(temp, 'new'));
    const compare = async (left, right) => {
      const panel = await panels(oldPage(left), newPage(right), left, right, temp);
      const type = source.classify(left, right, panel);
      pages[type].push(right ?? left);
      if (type === 'moved' && panel) pages.visual.push(right);
      pairs.push({ left, right, type, ...panel });
    };
    for (let i = 1; i <= next.count; i++) await compare(source.pairs.get(i), i);
    for (const i of source.removed) await compare(i);
    for (const name of ['old', 'new']) rmSync(join(temp, name), { recursive: true, force: true });
    const links = source.mapped
      ? delta(linkInventory(base.map.links), linkInventory(next.map.links))
      : { added: [], removed: [] };
    const images = delta(base.images, next.images);
    const summary = Object.entries(pages).map(([name, list]) => `${list.length} ${name}`).join(', ');
    const report = {
      summary, quality: base.variant, mapped: source.mapped,
      oldSha256: base.sha256, newSha256: next.sha256, pages, pairs, images, links,
      deleted: source.deleted, inserted: source.inserted,
    };
    for (const book of [base, next]) {
      if (digest(readFileSync(book.pdf)) !== book.sha256) throw new Error('A PDF changed during the comparison.');
    }
    writeFileSync(join(temp, 'report.json'), JSON.stringify(report, null, 2) + '\n');
    writeFileSync(join(temp, 'README.md'), reportMarkdown(report, summary));
    renameSync(temp, target);
    return { report: join(target, 'README.md'), summary, pages };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
