import { isUtf8 } from 'node:buffer';
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { ReadmePressError } from './errors.mjs';
import { escapeHtmlText } from './html.mjs';
import { resolveContainedSource } from './paths.mjs';

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const runId = /^[\w.-]+$/u;

export function loadRecordings(options, directory) {
  const runs = new Map(), inputs = new Map();
  const files = options.recordings;
  for (const reference of Array.isArray(files) ? files : [files]) {
    const { path, exists } = resolveContainedSource({
      projectRoot: directory, baseDirectory: directory, reference, label: 'Recording file',
    });
    if (!exists || !statSync(path).isFile()) throw new Error(`Missing recording file "${reference}".`);
    const bytes = readFileSync(path);
    if (!isUtf8(bytes)) throw new Error(`Save ${reference} as UTF-8.`);
    inputs.set(path, digest(bytes));
    let data;
    try {
      data = JSON.parse(bytes.toString('utf8'));
    } catch (cause) {
      throw new Error(`Invalid JSON in ${reference}.`, { cause });
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error(`Use a JSON object in ${reference}.`);
    for (const [key, value] of Object.entries(data)) {
      if (runs.has(key)) throw new Error(`Duplicate recording ID "${key}".`);
      const rows = Array.isArray(value) ? value : value?.text;
      if (!runId.test(key) || !Array.isArray(rows) || rows.some((line) => typeof line !== 'string' || /[\r\n]/u.test(line))) {
        throw new Error(`Expected an ID and an array of output lines in ${reference} for "${key}".`);
      }
      runs.set(key, rows.map((line) => line.trimEnd()).filter(Boolean));
    }
  }
  const selected = new Set(options.selectedRows);
  for (const id of selected) if (!runs.has(id)) throw new Error(`Unknown selectedRows ID "${id}".`);
  return { inputs, runs, selected };
}

export function verifyOutput(marker, block, ctx) {
  const id = marker.match(/^<!--\s*out:\s*([\w.-]+)\s*-->$/u)?.[1];
  if (!id || block?.type !== 'code' || !['text', 'txt', 'output'].includes(block.lang)) {
    throw new Error('Put <!-- out: run-id --> before a text block.');
  }
  const recorded = ctx.recordings.runs.get(id);
  const selected = ctx.recordings.selected.has(id);
  if (!recorded) throw new Error(`Unknown recording ID "${id}".`);
  // Keep every feasible position. When a header repeats, its first occurrence
  // need not start the excerpt that follows it in the book.
  let positions = [-1], gap = true;
  for (const [offset, value] of block.value.split(/\r\n?|\n/u).entries()) {
    const row = value.trimEnd();
    if (!row) continue;
    if (row.trim() === '...') { gap = true; continue; }
    const next = [];
    if (gap || selected) {
      for (let n = positions[0] + 1; n < recorded.length; n++) {
        if (recorded[n] !== row) continue;
        next.push(n);
        if (selected) break;
      }
    } else {
      for (const n of positions) if (recorded[n + 1] === row) next.push(n + 1);
    }
    if (!next.length) {
      const line = block.position.start.line + 1 + offset;
      const candidates = new Set(positions.map((n) => recorded[n + 1]));
      const expected = !gap && !selected && candidates.size === 1 ? recorded[positions[0] + 1] : undefined;
      const reason = !gap && !selected && recorded.includes(row, positions[0] + 1)
        ? 'Mark a gap with ... on a separate line.'
        : 'Check the value and line order.';
      const file = ctx.sourceFile;
      throw new ReadmePressError(`${file}:${line}: Recording ${id} differs. ${reason}`, {
        code: 'ERR_RECORDING', details: { file, line, id, actual: row, expected },
      });
    }
    positions = next;
    gap = false;
  }
  if (positions[0] === -1) throw new Error('Show at least one recorded line.');
  block.data = { ...block.data, recording: id };
}

export function addNotes(key, block, source, config, ctx) {
  const notes = config.examples.notes;
  if (!notes || !Object.hasOwn(notes, key)) return;
  ctx.usedNotes ??= new Set();
  if (ctx.usedNotes.has(key)) throw new Error(`Multiple excerpts use the notes for "${key}".`);
  ctx.usedNotes.add(key);
  const lines = block.value.split(/\r\n?|\n/u).map((line) => line.trim());
  const original = source.split('\n').map((line) => line.trim());
  const fa = /^fa(?:-|$)/iu.test(config.metadata?.language);
  const annotations = new Map();
  for (const [needle, title, comment] of notes[key]) {
    const text = needle.trim();
    const index = lines.indexOf(text);
    if (index < 0 || lines.lastIndexOf(text) !== index || annotations.has(index + 1)
      || !original.includes(text) || original.indexOf(text) !== original.lastIndexOf(text)) {
      throw new Error(`A note needs exactly one matching line in "${key}": ${text}`);
    }
    annotations.set(index + 1, `<bdi>${escapeHtmlText(title)}</bdi></strong> ${escapeHtmlText(comment)}</p>`);
  }
  const number = (n) => n.toLocaleString(fa ? 'fa' : 'en', { useGrouping: false });
  const noteLines = [...annotations.keys()].sort((a, b) => a - b);
  const noteNumbers = noteLines.map((_, i) => number(i + 1));
  const body = noteLines.map((line, i) => {
    const place = `${fa ? 'خط' : 'Line'} ${number(line)} · `;
    // Lines wrap in an EPUB. Its style sheet shows the number of the note, here and at the end of the code line.
    const start = ctx.epub ? `<p data-rp-note="${noteNumbers[i]}"><strong><span class="rp-line">${place}</span>` : `<p><strong>${place}`;
    return start + annotations.get(line);
  }).join('');
  block.data = { ...block.data, noteLines, noteNumbers, lineNotes: `<div class="rp-line-notes" dir="${ctx.documentDirection}">${body}</div>` };
}

export function checkRecordings(config, ctx) {
  for (const key of Object.keys(config.examples?.notes ?? {})) {
    if (!ctx.usedNotes?.has(key)) throw new ReadmePressError(`No excerpt uses the notes for "${key}".`, { code: 'ERR_EXAMPLE' });
  }
  for (const [path, hash] of ctx.recordings?.inputs ?? []) {
    if (digest(readFileSync(path)) !== hash) throw new Error('A recording changed during the build. Retry with stable files.');
    ctx.exampleReads?.push({ path, sha256: hash });
    ctx.snippetFiles.add(path);
  }
}
