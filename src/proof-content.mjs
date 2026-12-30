import { unified } from 'unified';
import rehypeParse from 'rehype-parse';
import { visit } from 'unist-util-visit';

// Capture expectations from the unpaginated book, before the layout hooks run.
// The viewer may omit a whole block or the last lines of a split paragraph.
export function proofContent(html, blocks, fragments, coverPages) {
  const index = new Map(blocks.map((block) => [block.id, block.kind]));
  const expectations = Object.create(null);
  const root = unified().use(rehypeParse).parse(html);
  visit(root, 'element', (node) => {
    const id = node.properties.dataRpBlock;
    if (!['heading', 'code', 'paragraph'].includes(index.get(id))) return;
    let text = '', special = false, pre = null;
    visit(node, (child) => {
      if (child.tagName === 'pre') pre = child;
      if (['math', 'svg', 'script', 'style'].includes(child.tagName)
        || child.properties?.className?.includes('katex')) special = true;
    });
    // Equations and diagrams need a separate visual check.
    if (special || (index.get(id) === 'code' && !pre && node.tagName !== 'pre')) return;
    visit(pre ?? node, 'text', (child) => { text += child.value; });
    if (text.trim()) expectations[id] = text;
  });
  return {
    version: 1, expectations,
    fragments: fragments.map((box) => ({ ...box, page: box.page + coverPages })),
  };
}
