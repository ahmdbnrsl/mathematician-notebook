import {list, insertCopies, valid, type Notebook} from '../storage';

export const BACKUP_LIMITS = Object.freeze({bytes: 8 * 1024 * 1024, notebooks: 100, cells: 1000, totalCells: 5000, source: 100000, title: 1000});
const FORMAT = 'mathematical-research-notebook-backup';
export class BackupError extends Error {}
type Envelope = {format: typeof FORMAT; version: 1; exportedAt: string; notebooks: Notebook[]};
export type ImportPreview = Readonly<{notebooks: number; cells: number; titles: readonly string[]}>;
const prepared = new WeakMap<ImportPreview, Notebook[]>();
const committing = new WeakSet<ImportPreview>();
function fail(message: string): never { throw new BackupError(message); }
function shape(value: unknown, keys: string[]): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype || Object.keys(value).sort().join('|') !== [...keys].sort().join('|')) fail('Unsupported backup object fields.');
}
function id(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) fail('Invalid backup identifier.');
}
function date(value: unknown) { if (typeof value !== 'string' || value.length > 40 || !Number.isFinite(Date.parse(value))) fail('Invalid backup timestamp.'); }
function records(value: unknown): Notebook[] {
  if (!Array.isArray(value) || value.length > BACKUP_LIMITS.notebooks) fail('Backup notebook count exceeds limit.');
  const ids = new Set<string>(); let total = 0; let sourceBytes = 0;
  for (const n of value) {
    shape(n,['id','schema','title','created','updated','revision','cells']); id(n.id);
    if (ids.has(n.id)) fail('Duplicate backup identifier.'); ids.add(n.id);
    date(n.created); date(n.updated);
    if (typeof n.title !== 'string' || !n.title.length || n.title.length > BACKUP_LIMITS.title || !Array.isArray(n.cells) || n.cells.length > BACKUP_LIMITS.cells) fail('Invalid notebook title or cell count.');
    total += n.cells.length; if (total > BACKUP_LIMITS.totalCells) fail('Backup total cell count exceeds limit.');
    for (const c of n.cells) {
      shape(c,['id','type','source','order']); id(c.id);
      if (ids.has(c.id)) fail('Duplicate backup identifier.'); ids.add(c.id);
      if (typeof c.source !== 'string' || c.source.length > BACKUP_LIMITS.source) fail('Invalid or oversized Markdown source.');
      sourceBytes += new TextEncoder().encode(c.source).length;
      if (sourceBytes > BACKUP_LIMITS.bytes) fail('Backup source exceeds 8 MiB UTF-8 limit.');
    }
    if (!valid(n)) fail('Unsupported notebook schema, cell type, revision or ordering.');
  }
  // Explicit field projection supplies stable serialization and no inherited extras.
  return (value as Notebook[]).map(n=>({id:n.id,schema:1,title:n.title,created:n.created,updated:n.updated,revision:n.revision,cells:n.cells.map(c=>({id:c.id,type:'markdown',source:c.source,order:c.order}))}));
}
function bounded(text: string) { if (text.length > BACKUP_LIMITS.bytes || new TextEncoder().encode(text).length > BACKUP_LIMITS.bytes) fail('Backup exceeds 8 MiB UTF-8 limit.'); }
export async function prepareExport(now = new Date()): Promise<string> {
  try {
    const library = await list();
    if (library.invalid) fail('Export refused: library contains unsupported or malformed records.');
    const notebooks = records(library.notebooks).sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
    const envelope: Envelope = {format:FORMAT,version:1,exportedAt:now.toISOString(),notebooks};
    const text = JSON.stringify(envelope,null,2)+'\n'; bounded(text); return text;
  } catch (e) { if (e instanceof BackupError) throw e; fail('Could not read the complete library for export.'); }
}
export function prepareImport(text: string): ImportPreview {
  if (typeof text !== 'string') fail('Backup input must be JSON text.'); bounded(text);
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { fail('Backup is not valid JSON.'); }
  shape(parsed,['format','version','exportedAt','notebooks']);
  if (parsed.format !== FORMAT || parsed.version !== 1) fail('Unsupported backup format or version.');
  date(parsed.exportedAt); const notebooks = records(parsed.notebooks);
  const preview = Object.freeze({notebooks:notebooks.length,cells:notebooks.reduce((s,n)=>s+n.cells.length,0),titles:Object.freeze(notebooks.map(n=>n.title))});
  prepared.set(preview,notebooks); return preview;
}
export async function commitImport(preview: ImportPreview): Promise<readonly Notebook[]> {
  const originals = prepared.get(preview);
  if (!originals || committing.has(preview)) fail('Import preparation is missing, consumed or already committing.');
  committing.add(preview);
  try {
    const now = new Date().toISOString();
    const copies = originals.map(n=>({...n,id:crypto.randomUUID(),created:now,updated:now,revision:0,cells:n.cells.map(c=>({...c,id:crypto.randomUUID()}))}));
    records(copies);
    const saved = await insertCopies(copies); prepared.delete(preview); return saved;
  } catch (e) { if (e instanceof BackupError) throw e; fail('Import failed; no copies were committed. Check storage availability or quota and retry.'); }
  finally { committing.delete(preview); }
}
