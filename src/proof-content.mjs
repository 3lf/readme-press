import { unified } from 'unified';
import rehypeParse from 'rehype-parse';
import { visit } from 'unist-util-visit';

// Capture expectations from the unpaginated book, before the layout hooks run.
// The viewer may omit a whole block or the last lines of a split paragraph.
export function proofContent(html, blocks, fragments, coverPages) {
  const index = new Map(blocks.map((block) => [block.id, block.kind]));
  const expectations = Object.create(null);
  const formulas = [];
  const root = unified().use(rehypeParse).parse(html);
  visit(root, 'element', (node) => {
    const id = node.properties.dataRpBlock;
    const kind = index.get(id);
    if (!['heading', 'code', 'paragraph', 'listItem'].includes(kind)) return;
    // Tight lists have no paragraph tag. Child items and loose paragraphs have their own IDs.
    const content = kind === 'listItem' ? {
      ...node, children: node.children.filter((c) => !['ol', 'ul'].includes(c.tagName) && !c.properties?.dataRpBlock),
    } : node;
    let text = '', formula = false, special = false, pre = null;
    visit(content, (child) => {
      if (child.tagName === 'pre') pre = child;
      if (child.tagName === 'math' || child.properties?.className?.includes('katex')) formula = true;
      if (['svg', 'script', 'style'].includes(child.tagName)) special = true;
    });
    if ((special && !formula) || (kind === 'code' && !pre)) return;
    if (formula) formulas.push(id);
    let firstLine = true;
    visit(pre ?? content, (child) => {
      if (child.properties?.className?.includes('bidi-line')) {
        if (!firstLine) text += '\n';
        firstLine = false;
      }
      if (child.type === 'text') text += child.value;
    });
    if (text.trim()) expectations[id] = kind === 'listItem' ? text.trim() : text;
  });
  return {
    version: 1, expectations, formulas,
    fragments: fragments.map((box) => ({ ...box, page: box.page + coverPages })),
  };
}
