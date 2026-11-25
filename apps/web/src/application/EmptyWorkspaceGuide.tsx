import { Cloud, HardDrive, Sparkles } from 'lucide-react';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '../components/ui';
import type { CloudDialogTab } from './CloudAccountControls';

export interface EmptyWorkspaceGuideProps {
  readonly visible: boolean;
  readonly savedCount: number;
  readonly onCreateDemoNotebook?: () => Promise<void>;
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
  onCreateDemoNotebook,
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
          <div className="workspace-guide-head">
            <HardDrive size={15} aria-hidden="true" />
            <h3>Local notebooks on this device</h3>
          </div>
          <p>
            {savedCount > 0
              ? `${savedCount} saved local ${savedCount === 1 ? 'notebook' : 'notebooks'} ready in the sidebar. Select one or create a new notebook above.`
              : 'Markdown + LaTeX, interactive plots, Python 3, and Lean 4 stored privately in this browser—works offline.'}
          </p>
          {onCreateDemoNotebook && (
            <div className="workspace-guide-actions">
              <Button
                size="sm"
                variant="secondary"
                onClick={() => void onCreateDemoNotebook()}
              >
                <Sparkles size={13} aria-hidden="true" />
                <span>Create demo notebook</span>
              </Button>
            </div>
          )}
        </div>
        <div className="workspace-guide-card">
          <div className="workspace-guide-head">
            <Cloud size={15} aria-hidden="true" />
            <h3>Optional Google cloud account</h3>
          </div>
          <p>
            Sign in with Google to manage cloud notebook records. Local notebooks are never uploaded
            automatically.
          </p>
          <div className="workspace-guide-actions">
            <Button size="sm" variant="secondary" onClick={() => onOpenCloud('account')}>
              Open Cloud account
            </Button>
          </div>
        </div>
      </div>
    </section>,
    mountNode,
  );
}
