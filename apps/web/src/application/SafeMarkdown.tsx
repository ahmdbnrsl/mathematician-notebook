import Markdown from 'react-markdown';

/** Security policy stays outside the visually owned component tree. */
export function SafeMarkdown({ source }: { source: string }) {
  return <Markdown skipHtml>{source || '*This cell is empty. Switch to Edit to start writing.*'}</Markdown>;
}
