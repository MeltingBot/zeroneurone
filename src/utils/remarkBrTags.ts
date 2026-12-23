/**
 * `<br>` written in Markdown becomes a line break: in a table cell it is the
 * only way to break a line. Any other HTML stays text, as before.
 * Read the same way by the app (react-markdown) and the exports (markdown.ts).
 */
export const BR_TAG = /^<br\s*\/?>$/i;

interface MdNode {
  type: string;
  value?: string;
  children?: MdNode[];
}

function breakTags(node: MdNode): void {
  if (!node.children) return;
  node.children = node.children.map((child) =>
    child.type === 'html' && BR_TAG.test((child.value ?? '').trim()) ? { type: 'break' } : child
  );
  node.children.forEach(breakTags);
}

/** remark plugin */
export function remarkBrTags() {
  return (tree: MdNode) => breakTags(tree);
}
