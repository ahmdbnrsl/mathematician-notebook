import {useEffect, useRef, useState} from 'react';
import {BackupError, commitImport, prepareExport, type ImportPreview} from './backup';
import {downloadBackup, readBackup} from './browserBackup';

export function BackupControls({refresh}: {refresh: () => Promise<void>}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const locked = useRef(false);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<ImportPreview|null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    const input = picker.current;
    const cancel = () => {setPreview(null); setError(''); setMessage('File selection cancelled. Nothing imported.');};
    input?.addEventListener('cancel', cancel);
    return () => input?.removeEventListener('cancel', cancel);
  }, []);
  async function run(action: () => Promise<void>) {
    if (locked.current) return;
    locked.current = true; setBusy(true); setError(''); setMessage('');
    try { await action(); }
    catch (e) { setError(e instanceof BackupError ? e.message : 'Backup operation failed. Check browser storage and download permissions, then try again.'); }
    finally { locked.current = false; setBusy(false); }
  }
  function close() {
    if (locked.current) return;
    setPreview(null); dialog.current?.close();
  }
  return <>
    <button type="button" aria-haspopup="dialog" aria-label="Backup and restore" onClick={() => {setError(''); setMessage(''); dialog.current?.showModal();}}>Backup</button>
    <dialog className="notebook-backup" ref={dialog} aria-labelledby="backup-heading" onClose={() => setPreview(null)} onCancel={e => {
      if (e.target !== e.currentTarget) return;
      e.preventDefault(); close();
    }}>
      <h2 id="backup-heading">Backup and restore</h2>
      <p>Export includes all locally saved notebooks only. Unsaved drafts are not saved or exported. Backup files contain plaintext notebook content.</p>
      <button type="button" disabled={busy} onClick={() => void run(async () => {
        downloadBackup(await prepareExport());
        setMessage('Download initiated. Check your browser downloads; saving the file is not confirmed.');
      })}>Export saved notebooks</button>
      <p><label>Restore backup file (JSON, UTF-8, maximum 8 MiB)
        <input ref={picker} type="file" accept=".json,application/json" disabled={busy} onChange={e => {
          const file = e.currentTarget.files?.[0]; e.currentTarget.value = '';
          setPreview(null);
          void run(async () => {
            const next = await readBackup(file); setPreview(next);
            if (!next) setMessage('File selection cancelled. Nothing imported.');
          });
        }}/>
      </label></p>
      {preview ? <section aria-label="Restore preview">
        <p>{preview.notebooks} notebooks, {preview.cells} Markdown cells{preview.edges > 0 ? `, ${preview.edges} links` : ''} will be imported as new copies.</p>
        <p>No existing data will be replaced. New notebook and cell IDs prevent conflicts with existing records; matching titles are allowed. Duplicate IDs inside the file are rejected. Current edits stay open and unsaved. After confirmation, the library refreshes; open a copy when ready.</p>
        <ul>{preview.titles.map((title,i) => <li key={i}>{title}</li>)}</ul>
        <button type="button" disabled={busy} onClick={() => void run(async () => {
          const saved = await commitImport(preview);
          setPreview(null);
          try { await refresh(); setMessage(`Imported ${saved.length} notebook copies. Current edits are unchanged.`); }
          catch { setMessage(`Imported ${saved.length} notebook copies, but library refresh failed. Close this dialog and use Refresh library. Do not import again.`); }
        })}>Confirm import copies</button>
        <button type="button" disabled={busy} onClick={() => {setPreview(null); setError(''); setMessage('Restore cancelled. Nothing imported.');}}>Cancel restore</button>
      </section> : null}
      <p aria-live="polite">{busy ? 'Working…' : message}</p>
      {error ? <p role="alert">{error}</p> : null}
      <button type="button" disabled={busy} onClick={close}>Close backup</button>
    </dialog>
  </>;
}
