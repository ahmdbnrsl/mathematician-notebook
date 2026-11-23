import {afterEach, expect, it, vi} from 'vitest';
import {BACKUP_LIMITS} from './backup';
import {BACKUP_FILENAME, downloadBackup, readBackup} from './browserBackup';

afterEach(() => {vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks();});
const envelope = JSON.stringify({format:'mathematical-research-notebook-backup',version:1,exportedAt:'2026-11-14',notebooks:[]});
it('cancellation returns no preparation', async () => {expect(await readBackup(undefined)).toBeNull();});
it('validates UTF-8 JSON and supports empty preview', async () => {
  expect((await readBackup(new File([envelope], 'backup.json')))?.notebooks).toBe(0);
  expect((await readBackup(new File([envelope.replace('"version":1','"version":2')], 'backup.json')))?.notebooks).toBe(0);
  expect((await readBackup(new File([envelope.replace('"version":1','"version":3')], 'backup.json')))?.notebooks).toBe(0);
  await expect(readBackup(new File([new Uint8Array([255])], 'backup.json'))).rejects.toThrow('UTF-8');
  await expect(readBackup(new File(['{'], 'backup.json'))).rejects.toThrow('JSON');
  await expect(readBackup(new File([envelope.replace('"version":1','"version":4')], 'backup.json'))).rejects.toThrow('version');
});
it('rejects oversized files before reading, and handles read failure', async () => {
  const file = new File([], 'large.json'); const read = vi.spyOn(file,'arrayBuffer');
  Object.defineProperty(file,'size',{value:BACKUP_LIMITS.bytes+1});
  await expect(readBackup(file)).rejects.toThrow('8 MiB'); expect(read).not.toHaveBeenCalled();
  const failed = new File([], 'bad.json'); vi.spyOn(failed,'arrayBuffer').mockRejectedValue(new Error('read failed'));
  await expect(readBackup(failed)).rejects.toThrow('Could not read');
});
it('initiates a constant safe download and revokes its URL after use', () => {
  vi.useFakeTimers(); const click=vi.fn(), remove=vi.fn(), append=vi.fn();
  const anchor={download:'',href:'',click,remove};
  vi.stubGlobal('document',{createElement:()=>anchor,body:{append}});
  const create=vi.spyOn(URL,'createObjectURL').mockReturnValue('blob:test');
  const revoke=vi.spyOn(URL,'revokeObjectURL').mockImplementation(()=>{});
  downloadBackup(envelope);
  expect(anchor.download).toBe(BACKUP_FILENAME); expect(BACKUP_FILENAME).toMatch(/^[a-z0-9-]+\.json$/);
  expect(create).toHaveBeenCalledOnce(); expect(click).toHaveBeenCalledOnce(); expect(remove).toHaveBeenCalledOnce();
  expect(revoke).not.toHaveBeenCalled(); vi.runAllTimers(); expect(revoke).toHaveBeenCalledWith('blob:test');
});
it('cleans up failed downloads and reports unsupported browsers', () => {
  vi.useFakeTimers(); const remove=vi.fn();
  vi.stubGlobal('document',{createElement:()=>({download:'',remove,click:()=>{throw Error('blocked');}}),body:{append:()=>{}}});
  vi.spyOn(URL,'createObjectURL').mockReturnValue('blob:failed');
  const revoke=vi.spyOn(URL,'revokeObjectURL').mockImplementation(()=>{});
  expect(()=>downloadBackup(envelope)).toThrow('blocked'); vi.runAllTimers(); expect(remove).toHaveBeenCalled(); expect(revoke).toHaveBeenCalledWith('blob:failed');
  vi.stubGlobal('document',{createElement:()=>({})}); expect(()=>downloadBackup(envelope)).toThrow('cannot initiate');
});
