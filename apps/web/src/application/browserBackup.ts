import {BACKUP_LIMITS, BackupError, prepareImportAgainstLibrary} from './backup';

export const BACKUP_FILENAME = 'research-notebooks-backup-v2.json';

export async function readBackup(file: File | undefined) {
  if (!file) return null;
  if (file.size > BACKUP_LIMITS.bytes) throw new BackupError('Backup exceeds 8 MiB UTF-8 limit.');
  let bytes: ArrayBuffer;
  try { bytes = await file.arrayBuffer(); }
  catch { throw new BackupError('Could not read this file. Select it again.'); }
  if (bytes.byteLength > BACKUP_LIMITS.bytes) throw new BackupError('Backup exceeds 8 MiB UTF-8 limit.');
  let text: string;
  try { text = new TextDecoder('utf-8', {fatal:true}).decode(bytes); }
  catch { throw new BackupError('Backup must be valid UTF-8 JSON.'); }
  return prepareImportAgainstLibrary(text);
}

/** Initiates a browser download; it cannot observe whether the user saves it. */
export function downloadBackup(text: string) {
  const anchor = document.createElement('a');
  if (!('download' in anchor) || typeof URL.createObjectURL !== 'function') {
    throw new BackupError('This browser cannot initiate backup downloads. Try a supported browser.');
  }
  const url = URL.createObjectURL(new Blob([text], {type:'application/json;charset=utf-8'}));
  try {
    anchor.href = url; anchor.download = BACKUP_FILENAME;
    document.body.append(anchor); anchor.click();
  } finally {
    anchor.remove();
    // Allow the browser to acquire the blob before releasing our reference.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
