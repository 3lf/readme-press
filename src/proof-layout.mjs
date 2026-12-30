// These rules affect only one measured block. The author reviews them before use.
function rule(id, suffix, declarations) {
  if (!/^[a-zA-Z0-9_-]+$/u.test(id)) return undefined;
  return '[data-rp-block="' + id + '"]' + suffix + ' { ' + declarations + ' }';
}

function fit(block) {
  if (block.kind === 'image') return rule(block.id, ' img', 'max-width: 100%; height: auto;');
  if (block.kind === 'code') {
    const select = ':is(pre), [data-rp-block="' + block.id + '"] pre';
    return rule(block.id, select, 'max-width: 100%; height: auto; white-space: pre-wrap; overflow-wrap: anywhere;');
  }
  return rule(block.id, '', 'max-width: 100%; overflow-wrap: anywhere;');
}

const leaf = new Set(['paragraph', 'heading', 'image', 'code', 'table', 'math']);
const overlap = (a, b, key, extent) => Math.min(a[key] + a[extent], b[key] + b[extent]) - Math.max(a[key], b[key]);

export function layoutChecks(entries, sizes, add) {
  const pages = new Map();
  for (const { block, fragments } of entries) {
    for (const box of fragments) {
      if (!box.width || !box.height) continue;
      const { width, height } = sizes[box.page - 1];
      const outside = box.x < -1 || box.y < -1 || box.x + box.width > width + 1 || box.y + box.height > height + 1;
      if (outside || box.clipped) {
        add(block, box, 'error', 'CLIPPED', outside ? 'Content crosses the page edge.' : 'A container clips this block.', {
          suggestion: fit(block),
        });
      } else if (box.wide) {
        add(block, box, 'warning', 'COLUMN_WIDTH', 'Check the width of this block against the column.', {
          suggestion: fit(block),
        });
      }
      if (!leaf.has(block.kind) || (block.kind === 'paragraph' && !box.text?.trim())) continue;
      if (!pages.has(box.page)) pages.set(box.page, []);
      pages.get(box.page).push({ block, box });
    }
  }

  // Use physical positions, not the order of elements in the source table.
  for (const [page, items] of pages) {
    items.sort((a, b) => a.box.y - b.box.y);
    const { height } = sizes[page - 1];
    for (const [i, { block, box }] of items.entries()) {
      for (let j = i + 1; j < items.length && items[j].box.y < box.y + box.height; j++) {
        const other = items[j];
        // Inline images and cell contents can legitimately overlap their parent.
        if (other.block.file === block.file && other.block.line <= block.endLine && block.line <= other.block.endLine) continue;
        if (overlap(box, other.box, 'y', 'height') > 3 && overlap(box, other.box, 'x', 'width') > 3) {
          add(block, box, 'warning', 'OVERLAP', 'This block overlaps another block on line ' + other.block.line + '.');
          break;
        }
      }
    }
    const last = items.at(-1);
    const next = pages.get(page + 1);
    if (last.block.kind === 'heading' && !last.box.opener && next?.some((item) => item.block.section === last.block.section)) {
      add(last.block, last.box, 'warning', 'LONE_HEADING', 'The section starts on the next page.', {
        suggestion: rule(last.block.id, '', 'break-before: page; break-after: avoid;'),
      });
    }
    if (last.box.y + last.box.height < height * 0.32 && !items.some((item) => item.box.opener)
      && next?.some((item) => item.box.opener)) {
      add(last.block, last.box, 'warning', 'SHORT_END', 'Check the space before the next chapter.');
    }
    const first = items[0];
    const before = pages.get(page - 1)?.at(-1);
    if (first.block.kind === 'image' && before?.block.kind === 'paragraph'
      && first.block.file === before.block.file && first.block.section === before.block.section
      && first.block.line > before.block.endLine && first.block.line - before.block.endLine <= 3) {
      add(first.block, first.box, 'warning', 'SEPARATE_FIGURE', 'Review the figure and the paragraph on the previous page.', {
        suggestion: rule(before.block.id, '', 'break-before: page; break-after: avoid;'),
      });
    }
  }
}
