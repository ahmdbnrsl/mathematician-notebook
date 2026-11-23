import { Archive, Download, FileUp } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  AlertBanner,
  Badge,
  Button,
  DialogHeader,
  Disclosure,
  Separator,
} from '../components/ui';
import {
  BackupError,
  commitImport,
  prepareExportV3,
  prepareSmartExport,
  type CellKindCounts,
  type ImportMatchStatus,
  type ImportPreview,
} from './backup';
import { BACKUP_V3_FILENAME, downloadBackup, readBackup } from './browserBackup';

function formatCellKindBreakdown(counts: CellKindCounts): string {
  const parts: string[] = [];
  if (counts.markdown > 0) parts.push(`${counts.markdown} Markdown`);
  if (counts.plot > 0) parts.push(`${counts.plot} Plot`);
  if (counts.python > 0) parts.push(`${counts.python} Python`);
  if (counts.lean > 0) parts.push(`${counts.lean} Lean 4`);
  return parts.join(', ');
}

function statusBadgeLabel(status: ImportMatchStatus): string {
  switch (status) {
    case 'exact_duplicate':
      return 'Exact duplicate';
    case 'possible_match':
      return 'Possible match';
    case 'new':
      return 'New copy';
  }
}

function statusBadgeTone(status: ImportMatchStatus): 'neutral' | 'warning' | 'success' {
  switch (status) {
    case 'exact_duplicate':
      return 'neutral';
    case 'possible_match':
      return 'warning';
    case 'new':
      return 'success';
  }
}

export interface BackupOpenRequest {
  readonly id: number;
}

export interface BackupControlsProps {
  readonly refresh: () => Promise<void>;
  readonly openRequest?: BackupOpenRequest | null;
  readonly renderTrigger?: boolean;
}

export function BackupControls({
  refresh,
  openRequest = null,
  renderTrigger = true,
}: BackupControlsProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const lastOpenRequestId = useRef(0);
  const locked = useRef(false);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set());
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!openRequest || openRequest.id === lastOpenRequestId.current) return;
    lastOpenRequestId.current = openRequest.id;
    openerRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setError('');
    setMessage('');
    if (dialog.current && !dialog.current.open) {
      dialog.current.showModal();
    }
  }, [openRequest]);

  useEffect(() => {
    const input = picker.current;
    const cancel = () => {
      setPreview(null);
      setSelected(new Set());
      setError('');
      setMessage('File selection cancelled. Nothing imported.');
    };
    input?.addEventListener('cancel', cancel);
    return () => input?.removeEventListener('cancel', cancel);
  }, []);

  async function run(action: () => Promise<void>) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await action();
    } catch (e) {
      setError(
        e instanceof BackupError
          ? e.message
          : 'Backup operation failed. Check browser storage and download permissions, then try again.',
      );
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  function clearPreview() {
    setPreview(null);
    setSelected(new Set());
  }

  function close() {
    if (locked.current) return;
    clearPreview();
    dialog.current?.close();
  }

  function toggleIndex(index: number) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  }

  const totalItems = preview?.items.length ?? 0;
  const selectedCount = preview
    ? preview.items.filter((item) => selected.has(item.index)).length
    : 0;
  const skippedCount = totalItems - selectedCount;

  return (
    <>
      {renderTrigger && (
        <button
          type="button"
          className="topbar-tool-btn"
          aria-haspopup="dialog"
          aria-label="Backup and import"
          onClick={() => {
            openerRef.current =
              document.activeElement instanceof HTMLElement ? document.activeElement : null;
            setError('');
            setMessage('');
            dialog.current?.showModal();
          }}
        >
          <Archive size={14} className="topbar-btn-icon" aria-hidden="true" />
          <span>Backup</span>
        </button>
      )}

      <dialog
        className="ds-dialog notebook-backup"
        ref={dialog}
        aria-labelledby="backup-heading"
        onClose={() => {
          clearPreview();
          const opener = openerRef.current;
          openerRef.current = null;
          if (opener && opener.isConnected) {
            opener.focus();
          }
        }}
        onCancel={(e) => {
          if (e.target !== e.currentTarget) return;
          e.preventDefault();
          close();
        }}
      >
        <DialogHeader
          headingId="backup-heading"
          title="Backup and import"
          subtitle="Export saved local notebooks or import copies from a JSON backup."
          icon={<Archive size={18} className="dialog-heading-icon" aria-hidden="true" />}
          closeLabel="Close backup dialog"
          closeDisabled={busy}
          onClose={close}
        />

        <div className="backup-section">
          <div className="backup-section-head">
            <h3>Export</h3>
            <div className="backup-export-actions">
              <Button
                variant="primary"
                disabled={busy}
                loading={busy && !preview}
                leadingIcon={<Download size={14} aria-hidden="true" />}
                onClick={() =>
                  void run(async () => {
                    const exported = await prepareSmartExport();
                    downloadBackup(exported.text, exported.filename);
                    setMessage(
                      exported.version === 3
                        ? `Backup v3 download initiated (${exported.filename}). Check your browser downloads; saving the file is not confirmed.`
                        : 'Download initiated. Check your browser downloads; saving the file is not confirmed.',
                    );
                  })
                }
              >
                Export saved notebooks
              </Button>
              <Button
                variant="secondary"
                size="sm"
                data-testid="backup-export-v3-btn"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    downloadBackup(await prepareExportV3(), BACKUP_V3_FILENAME);
                    setMessage(
                      `Backup v3 download initiated (${BACKUP_V3_FILENAME}). Check your browser downloads; saving the file is not confirmed.`,
                    );
                  })
                }
              >
                Export Backup v3
              </Button>
            </div>
          </div>
          <p className="backup-section-note">
            Includes saved local notebooks, all cell kinds (Markdown, Plot, Python, Lean 4), and
            dependency links. Unsaved drafts are excluded.
          </p>
        </div>

        <Separator />

        <div className="backup-section">
          <h3>Import</h3>
          <label className="backup-dropzone" htmlFor="backup-file-input">
            <FileUp size={18} className="backup-dropzone-icon" aria-hidden="true" />
            <span className="backup-dropzone-copy">
              <strong>Import backup file</strong>
              <small>
                Backup v1/v2/v3 JSON, UTF-8, up to 8 MiB · Imports as new copies without overwriting
              </small>
            </span>
            <input
              id="backup-file-input"
              ref={picker}
              className="backup-file-input"
              type="file"
              accept=".json,application/json"
              disabled={busy}
              onChange={(e) => {
                const file = e.currentTarget.files?.[0];
                e.currentTarget.value = '';
                clearPreview();
                void run(async () => {
                  const next = await readBackup(file);
                  if (!next) {
                    setMessage('File selection cancelled. Nothing imported.');
                    return;
                  }
                  setPreview(next);
                  setSelected(
                    new Set(
                      next.items
                        .filter((item) => item.defaultSelected)
                        .map((item) => item.index),
                    ),
                  );
                });
              }}
            />
          </label>
        </div>

        {preview ? (
          <section className="backup-preview" aria-label="Import preview">
            <p className="backup-preview-summary">
              <strong>
                {preview.notebooks} {preview.notebooks === 1 ? 'notebook' : 'notebooks'},{' '}
                {preview.hasNonMarkdownCells
                  ? `${preview.cells} ${preview.cells === 1 ? 'cell' : 'cells'} (${formatCellKindBreakdown(preview.cellKindCounts)})`
                  : `${preview.cells} Markdown ${preview.cells === 1 ? 'cell' : 'cells'}`}
                {preview.edges > 0
                  ? `, ${preview.edges} ${preview.edges === 1 ? 'link' : 'links'}`
                  : ''}
              </strong>{' '}
              found in {preview.envelopeVersion === 3 ? 'Backup v3' : 'backup'}.
              {preview.exactDuplicates > 0
                ? ` ${preview.exactDuplicates} exact ${preview.exactDuplicates === 1 ? 'duplicate' : 'duplicates'} skipped by default.`
                : ''}
            </p>

            {preview.items.length > 0 ? (
              <>
                <div className="backup-select-actions">
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => setSelected(new Set(preview.items.map((item) => item.index)))}
                  >
                    Select all
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() =>
                      setSelected(
                        new Set(
                          preview.items
                            .filter((item) => item.status !== 'exact_duplicate')
                            .map((item) => item.index),
                        ),
                      )
                    }
                  >
                    Skip exact duplicates
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => setSelected(new Set())}
                  >
                    Select none
                  </Button>
                </div>

                <ul className="backup-item-list">
                  {preview.items.map((item) => {
                    const isChecked = selected.has(item.index);
                    return (
                      <li
                        key={item.index}
                        className={`backup-item is-${item.status}`}
                        data-testid={`import-item-${item.index}`}
                      >
                        <label className="backup-item-label">
                          <input
                            type="checkbox"
                            checked={isChecked}
                            disabled={busy}
                            onChange={() => toggleIndex(item.index)}
                          />
                          <span className="backup-item-content">
                            <span className="backup-item-header">
                              <strong className="backup-item-title">{item.title}</strong>
                              <Badge tone={statusBadgeTone(item.status)}>
                                {statusBadgeLabel(item.status)}
                              </Badge>
                            </span>
                            <span className="backup-item-meta">
                              {item.cellCount} {item.cellCount === 1 ? 'cell' : 'cells'}
                              {item.hasNonMarkdownCells
                                ? ` (${formatCellKindBreakdown(item.cellKindCounts)})`
                                : ''}{' '}
                              · {item.edgeCount}{' '}
                              {item.edgeCount === 1 ? 'relationship' : 'relationships'}
                            </span>
                            <span className="backup-item-reason">{item.statusReason}</span>
                          </span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              </>
            ) : (
              <p className="backup-preview-note">This backup file contains 0 notebooks.</p>
            )}

            <p className="backup-selection-summary" data-testid="import-selection-summary">
              {selectedCount > 0
                ? `${selectedCount} of ${totalItems} selected to import as new ${selectedCount === 1 ? 'copy' : 'copies'}${skippedCount > 0 ? ` (${skippedCount} skipped)` : ''}.`
                : 'No notebooks selected — nothing will be imported.'}
            </p>

            <div className="backup-actions">
              <Button
                variant="primary"
                disabled={busy || selectedCount === 0}
                loading={busy}
                onClick={() =>
                  void run(async () => {
                    const indices = preview.items
                      .filter((item) => selected.has(item.index))
                      .map((item) => item.index);
                    const skipped = preview.items.length - indices.length;
                    const saved = await commitImport(preview, { selectedIndices: indices });
                    clearPreview();
                    const summary = `Imported ${saved.length} notebook ${saved.length === 1 ? 'copy' : 'copies'}${skipped > 0 ? ` (${skipped} skipped)` : ''}.`;
                    try {
                      await refresh();
                      setMessage(`${summary} Current edits are unchanged.`);
                    } catch {
                      setMessage(
                        `${summary} Library refresh failed. Close this dialog and use Refresh library. Do not import again.`,
                      );
                    }
                  })
                }
              >
                Import selected copies
              </Button>
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => {
                  clearPreview();
                  setError('');
                  setMessage('Import cancelled. Nothing imported.');
                }}
              >
                Cancel import
              </Button>
            </div>
          </section>
        ) : null}

        {message || busy ? (
          <p className="backup-live-msg" aria-live="polite">
            {busy ? 'Working…' : message}
          </p>
        ) : null}
        {error ? (
          <AlertBanner tone="error" role="alert">
            {error}
          </AlertBanner>
        ) : null}

        <Disclosure summary="About backup format & safety">
          <p className="backup-section-note">
            Backup files are plaintext UTF-8 JSON containing saved cells and dependency edges.
            Markdown-only libraries export as Backup v2; libraries with Plot, Python, or Lean 4
            cells export losslessly as Backup v3 (research-notebooks-backup-v3.json). Importing
            supports Backup v1, v2, and v3 and always generates fresh IDs so existing notebooks and
            open unsaved drafts are never overwritten, deleted, or executed.
          </p>
        </Disclosure>

        <div className="ds-dialog-footer">
          <Button variant="ghost" disabled={busy} onClick={close}>
            Close backup
          </Button>
        </div>
      </dialog>
    </>
  );
}
