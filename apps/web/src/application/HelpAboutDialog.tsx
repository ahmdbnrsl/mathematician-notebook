import { Archive, BookOpen, Cpu, ExternalLink, HelpCircle, ShieldCheck } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { Badge, Button, DialogHeader, SigmathBrandMark } from '../components/ui';
import {
  getConfiguredPlatformOrigin,
  OFFLINE_HELP_SECTIONS,
  PLATFORM_DOC_LINKS,
  resolvePlatformDocUrl,
} from './platformLinks';

export interface HelpOpenRequest {
  readonly id: number;
}

export interface HelpAboutDialogProps {
  readonly openRequest?: HelpOpenRequest | null;
  readonly onOpenAgent?: () => void;
  readonly onOpenBackup?: () => void;
}

export function HelpAboutDialog({
  openRequest = null,
  onOpenAgent,
  onOpenBackup,
}: HelpAboutDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const lastOpenIdRef = useRef(0);

  const platformOrigin = getConfiguredPlatformOrigin();

  useEffect(() => {
    if (!openRequest || openRequest.id === lastOpenIdRef.current) return;
    lastOpenIdRef.current = openRequest.id;
    openerRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (dialogRef.current && !dialogRef.current.open) {
      dialogRef.current.showModal();
    }
  }, [openRequest]);

  function handleClose() {
    const opener = openerRef.current;
    openerRef.current = null;
    if (opener && opener.isConnected) {
      opener.focus();
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className="ds-dialog sig-help-dialog"
      aria-labelledby="help-about-heading"
      onClose={handleClose}
      data-testid="help-about-dialog"
    >
      <DialogHeader
        headingId="help-about-heading"
        title="Help & About Sigmath Notebook"
        subtitle="Built-in offline setup guidance, workspace boundaries, and documentation links."
        icon={<HelpCircle size={18} className="dialog-heading-icon" aria-hidden="true" />}
        closeLabel="Close help and about dialog"
        onClose={() => dialogRef.current?.close()}
      />

      <section className="sig-help-about-card" aria-label="About Sigmath Notebook">
        <div className="sig-help-about-head">
          <div className="sig-help-brand">
            <SigmathBrandMark size={24} decorative />
            <div>
              <strong>Sigmath Notebook</strong>
              <p className="sig-help-subtitle">
                Local-first mathematical research workspace · Windows x64 Preview
              </p>
            </div>
          </div>
          <Badge tone="neutral">Offline-first</Badge>
        </div>
        <p className="sig-help-copy">
          Write Markdown + LaTeX, explore interactive Cartesian 2D plots, and optionally run local
          Python 3 and standalone core Lean 4 cells on Windows x64 through{' '}
          <strong>Sigmath Host Manager</strong>. Local notebooks stay in browser IndexedDB (
          <code>research-notebooks</code>) and never upload automatically.
        </p>
      </section>

      <section className="sig-help-sections" aria-label="Built-in offline quick guide">
        {OFFLINE_HELP_SECTIONS.map((section) => (
          <div key={section.id} className="sig-help-section">
            <h3 className="sig-help-section-title">{section.title}</h3>
            <ul className="sig-help-list">
              {section.items.map((item, idx) => (
                <li key={idx}>{item}</li>
              ))}
            </ul>
          </div>
        ))}
      </section>

      <section className="sig-help-docs-box" aria-label="Product documentation links">
        <div className="sig-help-docs-head">
          <BookOpen size={15} aria-hidden="true" />
          <strong>Full Documentation &amp; Downloads</strong>
        </div>

        {platformOrigin ? (
          <>
            <p className="sig-help-copy">
              Configured documentation site: <code>{platformOrigin}</code>
            </p>
            <ul className="sig-help-links-grid" data-testid="help-external-doc-links">
              {PLATFORM_DOC_LINKS.map((link) => {
                const href = resolvePlatformDocUrl(platformOrigin, link.path);
                if (!href) return null;
                return (
                  <li key={link.id}>
                    <a
                      href={href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="sig-help-doc-link"
                    >
                      <span className="sig-help-doc-link-title">
                        <span>{link.label}</span>
                        <ExternalLink size={12} aria-hidden="true" />
                      </span>
                      <span className="sig-help-doc-link-desc">{link.description}</span>
                    </a>
                  </li>
                );
              })}
            </ul>
          </>
        ) : (
          <p className="sig-help-offline-note" data-testid="help-offline-fallback">
            <ShieldCheck size={14} aria-hidden="true" />
            <span>
              No external documentation website is configured for this local bundle. The built-in
              offline guide above and the Local Agent dialog include the complete Windows Host
              Manager &amp; Runtime Provisioner steps.
            </span>
          </p>
        )}
      </section>

      <div className="sig-help-shortcuts">
        {onOpenAgent && (
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              dialogRef.current?.close();
              onOpenAgent();
            }}
          >
            <Cpu size={13} aria-hidden="true" />
            <span>Open Local Agent</span>
          </Button>
        )}
        {onOpenBackup && (
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              dialogRef.current?.close();
              onOpenBackup();
            }}
          >
            <Archive size={13} aria-hidden="true" />
            <span>Open Backup &amp; Import</span>
          </Button>
        )}
      </div>

      <div className="ds-dialog-footer">
        <Button variant="ghost" onClick={() => dialogRef.current?.close()}>
          Close help
        </Button>
      </div>
    </dialog>
  );
}
