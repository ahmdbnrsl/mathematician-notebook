import Markdown from 'react-markdown';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import 'katex/dist/katex.min.css';

interface MdastNode {
  type?: string;
  lang?: string;
  value?: string;
  children?: MdastNode[];
  data?: Record<string, unknown>;
  position?: {
    start?: { offset?: number };
    end?: { offset?: number };
  };
}

// Remove the plugin's opt-in code-fence shortcut: code must stay literal.
function literalCode() {
  return (tree: MdastNode) => {
    function walk(node: MdastNode) {
      if (node.type === 'code' && ['math', 'math-inline', 'math-display'].includes(node.lang ?? '')) {
        node.lang = 'text';
      }
      for (const child of node.children ?? []) walk(child);
    }
    walk(tree);
  };
}

function isDoubleDollarInlineMath(node: MdastNode, raw: string): boolean {
  if (node.type !== 'inlineMath') return false;
  const start = node.position?.start?.offset;
  const end = node.position?.end?.offset;
  if (typeof start !== 'number' || typeof end !== 'number' || end - start < 4) return false;
  const slice = raw.slice(start, end);
  return slice.startsWith('$$') && slice.endsWith('$$');
}

function makeDisplayMathNode(node: MdastNode): MdastNode {
  const value = node.value ?? '';
  return {
    type: 'math',
    value,
    position: node.position,
    data: {
      hName: 'pre',
      hChildren: [
        {
          type: 'element',
          tagName: 'code',
          properties: { className: ['language-math', 'math-display'] },
          children: [{ type: 'text', value }],
        },
      ],
    },
  };
}

/**
 * Promotes double-dollar math (`$$...$$`) that remark-math classifies as `inlineMath`
 * on a single line into true KaTeX display math (`math-display` / `\displaystyle`),
 * while preserving single-dollar `$...$` inline math and stored Markdown source.
 */
function displayDoubleDollar() {
  return (tree: MdastNode, file: { value?: unknown }) => {
    const raw = typeof file.value === 'string' ? file.value : String(file.value ?? '');
    if (!raw.includes('$$')) return;

    function walk(parent: MdastNode) {
      const children = parent.children;
      if (!children) return;

      for (let i = 0; i < children.length; i += 1) {
        const child = children[i];
        if (child.type === 'paragraph' && child.children && child.children.length > 0) {
          const significant = child.children.filter(
            (part) => !(part.type === 'text' && (part.value ?? '').trim() === ''),
          );
          if (significant.length === 1 && isDoubleDollarInlineMath(significant[0], raw)) {
            children[i] = makeDisplayMathNode(significant[0]);
            continue;
          }
          for (const part of child.children) {
            if (isDoubleDollarInlineMath(part, raw)) {
              const data = (part.data ??= {});
              const hProperties = (data.hProperties as Record<string, unknown> | undefined) ?? {};
              data.hProperties = {
                ...hProperties,
                className: ['language-math', 'math-display'],
              };
            }
          }
        } else {
          walk(child);
        }
      }
    }

    walk(tree);
  };
}

/** Security policy stays outside the visually owned component tree. */
export function SafeMarkdown({ source }: { source: string }) {
  return (
    <Markdown
      skipHtml
      remarkPlugins={[remarkMath, literalCode, displayDoubleDollar]}
      rehypePlugins={[[rehypeKatex, { trust: false, maxExpand: 200, maxSize: 20, strict: 'error' }]]}
      components={{
        img: ({ alt }) => <span>{alt ? `[Image: ${alt}]` : '[Image omitted]'}</span>,
      }}
    >
      {source || '*This cell is empty. Switch to Edit to start writing.*'}
    </Markdown>
  );
}
