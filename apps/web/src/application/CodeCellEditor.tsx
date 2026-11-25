/**
 * NEXT-052 — Lightweight Offline Syntax-Highlighted Code Editor with Line Numbers.
 *
 * Uses a synchronized transparent `<textarea>` over a highlighted `<pre>` layer + line-number
 * gutter so the native `<textarea>` remains the sole editing surface:
 * - Preserves 100% exact source text (zero normalization, exact UTF-8 SHA-256 correlation).
 * - Preserves Unicode math symbols (`∀`, `→`, `h₁`, `𝕏`), IME composition (`isComposing`),
 *   native clipboard, native undo/redo, selection, caret, and screen-reader `role="textbox"`.
 * - WCAG 2.1.2 compliant: never traps `Tab` focus; supports Enter auto-indent and
 *   `Ctrl+]` / `Ctrl+[` 2-space indent/outdent.
 */

import React, { useMemo, useRef } from 'react';
import { tokenizeCode, type CodeLanguage } from './codeHighlight';
import './codeCellEditor.css';

export interface CodeCellEditorProps {
  readonly id: string;
  readonly language: CodeLanguage;
  readonly ariaLabel: string;
  readonly value: string;
  readonly placeholder: string;
  readonly disabled: boolean;
  readonly onChange: (nextValue: string) => void;
}

function computeAutoIndent(value: string, cursorPos: number, language: CodeLanguage): string {
  const lineStart = value.lastIndexOf('\n', cursorPos - 1) + 1;
  const lineBeforeCursor = value.slice(lineStart, cursorPos);
  const leadingMatch = lineBeforeCursor.match(/^[ \t]*/);
  const baseIndent = leadingMatch ? leadingMatch[0] : '';
  const trimmed = lineBeforeCursor.trimEnd();
  const shouldIncrease =
    language === 'python'
      ? trimmed.endsWith(':')
      : trimmed.endsWith(':= by') || trimmed === 'by' || trimmed.endsWith(' by') || trimmed.endsWith('where');
  return shouldIncrease ? `${baseIndent}  ` : baseIndent;
}

export function CodeCellEditor({
  id,
  language,
  ariaLabel,
  value,
  placeholder,
  disabled,
  onChange,
}: CodeCellEditorProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const highlightRef = useRef<HTMLPreElement>(null);
  const gutterRef = useRef<HTMLDivElement>(null);

  const tokens = useMemo(() => tokenizeCode(value, language), [value, language]);
  const lineCount = useMemo(() => {
    if (value.length === 0) return 1;
    let count = 1;
    for (let i = 0; i < value.length; i += 1) {
      if (value[i] === '\n') count += 1;
    }
    return count;
  }, [value]);

  const visibleRows = Math.max(4, Math.min(20, lineCount));

  function syncScroll() {
    const ta = textareaRef.current;
    if (!ta) return;
    if (highlightRef.current) {
      highlightRef.current.scrollTop = ta.scrollTop;
      highlightRef.current.scrollLeft = ta.scrollLeft;
    }
    if (gutterRef.current) {
      gutterRef.current.scrollTop = ta.scrollTop;
    }
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (disabled || event.nativeEvent.isComposing) return;
    const ta = event.currentTarget;

    // Auto-indent on plain Enter when current line has leading whitespace or opens a block
    if (
      event.key === 'Enter' &&
      !event.shiftKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    ) {
      const start = ta.selectionStart;
      const end = ta.selectionEnd;
      const indent = computeAutoIndent(value, start, language);
      if (indent.length > 0) {
        event.preventDefault();
        const inserted = `\n${indent}`;
        const next = `${value.slice(0, start)}${inserted}${value.slice(end)}`;
        onChange(next);
        const caret = start + inserted.length;
        requestAnimationFrame(() => {
          textareaRef.current?.setSelectionRange(caret, caret);
          syncScroll();
        });
      }
      return;
    }

    // Accessible non-trapping 2-space indent / outdent via Ctrl+] / Ctrl+[ (Tab stays WCAG focus navigation)
    if ((event.ctrlKey || event.metaKey) && !event.altKey && (event.key === ']' || event.key === '[')) {
      event.preventDefault();
      const start = ta.selectionStart;
      const end = ta.selectionEnd;
      const blockStart = value.lastIndexOf('\n', start - 1) + 1;
      const nextNewline = value.indexOf('\n', end);
      const blockEnd = nextNewline === -1 ? value.length : nextNewline;
      const block = value.slice(blockStart, blockEnd);
      const lines = block.split('\n');

      if (event.key === ']') {
        const indented = lines.map((line) => `  ${line}`).join('\n');
        const next = `${value.slice(0, blockStart)}${indented}${value.slice(blockEnd)}`;
        onChange(next);
        const deltaTotal = lines.length * 2;
        requestAnimationFrame(() => {
          textareaRef.current?.setSelectionRange(start + 2, end + deltaTotal);
          syncScroll();
        });
      } else {
        let firstRemoved = 0;
        let totalRemoved = 0;
        const outdented = lines
          .map((line, idx) => {
            if (line.startsWith('  ')) {
              if (idx === 0) firstRemoved = 2;
              totalRemoved += 2;
              return line.slice(2);
            }
            if (line.startsWith(' ') || line.startsWith('\t')) {
              if (idx === 0) firstRemoved = 1;
              totalRemoved += 1;
              return line.slice(1);
            }
            return line;
          })
          .join('\n');
        if (totalRemoved === 0) return;
        const next = `${value.slice(0, blockStart)}${outdented}${value.slice(blockEnd)}`;
        onChange(next);
        const nextStart = Math.max(blockStart, start - firstRemoved);
        const nextEnd = Math.max(nextStart, end - totalRemoved);
        requestAnimationFrame(() => {
          textareaRef.current?.setSelectionRange(nextStart, nextEnd);
          syncScroll();
        });
      }
    }
  }

  return (
    <div
      className={`sig-code-editor is-${language} ${disabled ? 'is-disabled' : ''}`}
      data-testid={`code-editor-${language}`}
      style={{ '--code-editor-rows': visibleRows } as React.CSSProperties}
    >
      <div className="sig-code-gutter" ref={gutterRef} aria-hidden="true">
        {Array.from({ length: lineCount }, (_, idx) => (
          <span key={idx + 1} className="sig-code-line-num">
            {idx + 1}
          </span>
        ))}
      </div>

      <div className="sig-code-surface">
        <pre
          className="sig-code-highlight"
          ref={highlightRef}
          aria-hidden="true"
        >
          {tokens.length > 0 ? (
            <>
              {tokens.map((tok, idx) =>
                tok.kind === 'plain' ? (
                  <React.Fragment key={idx}>{tok.text}</React.Fragment>
                ) : (
                  <span key={idx} className={`sig-tok-${tok.kind}`}>
                    {tok.text}
                  </span>
                ),
              )}
              {value.endsWith('\n') ? '\n' : ''}
            </>
          ) : (
            <span className="sig-code-placeholder">{placeholder}</span>
          )}
        </pre>

        <textarea
          ref={textareaRef}
          id={id}
          className="code-editor sig-code-textarea"
          aria-label={ariaLabel}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          wrap="off"
          disabled={disabled}
          value={value}
          placeholder=""
          onChange={(e) => onChange(e.target.value)}
          onScroll={syncScroll}
          onKeyDown={handleKeyDown}
        />
      </div>
    </div>
  );
}
