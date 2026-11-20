import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { CloudDialogTab } from './CloudAccountControls';

export interface EmptyWorkspaceGuideProps {
  readonly visible: boolean;
  readonly savedCount: number;
  readonly onOpenCloud: (tab: CloudDialogTab) => void;
}

/**
 * Application-owned first-use orientation rendered cleanly beneath the UI Lab
 * `.welcome` section inside `<main>` without modifying protected UI Lab files.
 * Fires zero network requests and keeps local-first & optional-cloud roles clear.
 */
export function EmptyWorkspaceGuide({
  visible,
  savedCount,
  onOpenCloud,
}: EmptyWorkspaceGuideProps) {
  const [mountNode, setMountNode] = useState<Element | null>(null);

  useEffect(() => {
    setMountNode(document.querySelector('.workspace > main'));
  }, []);

  if (!visible || !mountNode) return null;

  return createPortal(
    <section className="workspace-guide" aria-label="Getting started and storage guide">
      <div className="workspace-guide-grid">
        <div className="workspace-guide-card">
          <h3>Local notebooks on this device</h3>
          <p>
            {savedCount > 0
              ? `You have ${savedCount} saved local ${savedCount === 1 ? 'notebook' : 'notebooks'} in the sidebar. Select one to continue, or create a new notebook above.`
              : 'A research notebook combines structured Markdown notes, LaTeX math, and traceable cell dependencies. Everything saves privately in this browser and works offline.'}
          </p>
        </div>
        <div className="workspace-guide-card">
          <h3>Optional Google cloud account</h3>
          <p>
            Sign in with Google only if you want to manage cloud notebook ownership records. Your
            local notebooks are never uploaded automatically.
          </p>
          <div className="workspace-guide-actions">
            <button
              type="button"
              className="workspace-guide-btn"
              onClick={() => onOpenCloud('account')}
            >
              Open Cloud account
            </button>
          </div>
        </div>
      </div>
    </section>,
    mountNode,
  );
}
