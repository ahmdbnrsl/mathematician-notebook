import { useEffect, useRef, useState } from 'react';
import {
  BackupError,
  commitImport,
  prepareExport,
  type ImportMatchStatus,
  type ImportPreview,
} from './backup';
import { downloadBackup, readBackup } from './browserBackup';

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

export function BackupControls({ refresh }: { refresh: () => Promise<void> }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const locked = useRef(false);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set());
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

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
      <button
        type="button"
        aria-haspopup="dialog"
        aria-label="Backup and import"
        onClick={() => {
          setError('');
          setMessage('');
          dialog.current?.showModal();
        }}
      >
        Backup
      </button>
      <dialog
        className="notebook-backup"
        ref={dialog}
        aria-labelledby="backup-heading"
        onClose={clearPreview}
        onCancel={(e) => {
          if (e.target !== e.currentTarget) return;
          e.preventDefault();
          close();
        }}
      >
        <h2 id="backup-heading">Backup and import</h2>
        <p>
          Export saves all locally stored notebooks (including dependencies and references). Unsaved
          drafts are not included. Backup files contain plaintext notebook content.
        </p>
        <p>
          Importing always creates new notebook copies with fresh IDs and never overwrites or
          deletes existing notebooks.
        </p>
        <div className="backup-toolbar">
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                downloadBackup(await prepareExport());
                setMessage(
                  'Download initiated. Check your browser downloads; saving the file is not confirmed.',
                );
              })
            }
          >
            Export saved notebooks
          </button>
        </div>
        <p className="backup-picker">
          <label>
            Import backup file (JSON, UTF-8, maximum 8 MiB)
            <input
              ref={picker}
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
        </p>

        {preview ? (
          <section className="backup-preview" aria-label="Import preview">
            <p className="backup-preview-summary">
              <strong>
                {preview.notebooks} {preview.notebooks === 1 ? 'notebook' : 'notebooks'},{' '}
                {preview.cells} Markdown {preview.cells === 1 ? 'cell' : 'cells'}
                {preview.edges > 0
                  ? `, ${preview.edges} ${preview.edges === 1 ? 'link' : 'links'}`
                  : ''}
              </strong>{' '}
              found in backup.
              {preview.exactDuplicates > 0
                ? ` ${preview.exactDuplicates} exact ${preview.exactDuplicates === 1 ? 'duplicate' : 'duplicates'} skipped by default.`
                : ''}
            </p>
            <p className="backup-preview-note">
              Selected notebooks will be imported as new copies with fresh IDs. Existing notebooks
              and open unsaved edits remain unchanged.
            </p>

            {preview.items.length > 0 ? (
              <>
                <div className="backup-select-actions">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setSelected(new Set(preview.items.map((item) => item.index)))}
                  >
                    Select all
                  </button>
                  <button
                    type="button"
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
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setSelected(new Set())}
                  >
                    Select none
                  </button>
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
                              <span className={`backup-status-badge is-${item.status}`}>
                                {statusBadgeLabel(item.status)}
                              </span>
                            </span>
                            <span className="backup-item-meta">
                              {item.cellCount} {item.cellCount === 1 ? 'cell' : 'cells'} ·{' '}
                              {item.edgeCount}{' '}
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
              <button
                type="button"
                disabled={busy || selectedCount === 0}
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
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  clearPreview();
                  setError('');
                  setMessage('Import cancelled. Nothing imported.');
                }}
              >
                Cancel import
              </button>
            </div>
          </section>
        ) : null}

        <p aria-live="polite">{busy ? 'Working…' : message}</p>
        {error ? <p role="alert">{error}</p> : null}
        <button type="button" disabled={busy} onClick={close}>
          Close backup
        </button>
      </dialog>
    </>
  );
}
