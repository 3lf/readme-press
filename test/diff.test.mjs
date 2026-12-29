import assert from 'node:assert/strict';
import test from 'node:test';
import { compareSources, linkInventory, runDiff } from '../src/diff.mjs';

function fixture(rows) {
  const pages = [[], ...rows.map((list, index) => list.map((content) => ({
    file: 'a.md', section: 'intro', kind: 'paragraph', sha256: content, pages: [index + 1],
  })))];
  return { count: rows.length, map: { blocks: pages.flat() }, pages };
}

test('content pairing keeps duplicate blocks and the source order of the moved chapter', () => {
  const base = fixture([['note', 'note'], ['before', 'after'], ['quiz', 'answer']]);
  const next = fixture([['note', 'note', 'note'], ['new'], ['before', 'after'], ['quiz']]);
  const result = compareSources(base, next);
  assert.deepEqual(result.inserted.map((b) => b.sha256), ['note', 'new']);
  assert.deepEqual(result.deleted.map((b) => b.sha256), ['answer']);
  assert.equal(result.pairs.get(3), 2);
  assert.equal(result.classify(2, 3, true), 'moved');
  assert.equal(result.classify(3, 4, false), 'content');
  assert.equal(result.classify(1, 1, false), 'content');
});

test('text reflow does not produce a false deletion', () => {
  const result = compareSources(fixture([['a', 'b'], ['c']]), fixture([['a'], ['b', 'c']]));
  assert.equal(result.classify(2, 2, true), 'reflow');
  assert.equal(result.deleted.length, 0);
  assert.equal(result.inserted.length, 0);
});

test('link comparison keeps duplicate targets and ignores duplicate rectangles', () => {
  const link = (anchor, target) => ({ file: 'a.md', anchor, target });
  const first = link(0, '#a'), second = link(1, '#b'), third = link(2, '#a');
  const inventory = linkInventory([first, first, second, third]);
  assert.equal(inventory.length, 3);
  assert.notDeepEqual(inventory, linkInventory([second, first, third]));
  assert.deepEqual(inventory, linkInventory([first, second, third]));
});

test('comparison requires two manifests and a destination', async () => {
  await assert.rejects(runDiff({ from: 'a', to: 'b' }), /--out/u);
});
