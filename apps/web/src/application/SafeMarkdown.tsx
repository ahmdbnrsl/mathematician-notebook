import Markdown from 'react-markdown';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import 'katex/dist/katex.min.css';

// Remove the plugin's opt-in code-fence shortcut: code must stay literal.
function literalCode() {
  return (tree: {children?: unknown[]}) => {
    function walk(value: unknown) {
      const node = value as {type?: string; lang?: string; children?: unknown[]};
      if (node.type === 'code' && ['math','math-inline','math-display'].includes(node.lang ?? '')) node.lang = 'text';
      for (const child of node.children ?? []) walk(child);
    }
    walk(tree);
  };
}
/** Security policy stays outside the visually owned component tree. */
export function SafeMarkdown({ source }: { source: string }) {
  return <Markdown skipHtml remarkPlugins={[remarkMath, literalCode]} rehypePlugins={[ [rehypeKatex, {trust:false,maxExpand:200,maxSize:20,strict:'error'}]]}
    components={{img: ({alt}) => <span>{alt ? `[Image: ${alt}]` : '[Image omitted]'}</span>}}
  >{source || '*This cell is empty. Switch to Edit to start writing.*'}</Markdown>;
}
