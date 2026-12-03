// Song library in IndexedDB: small 'meta' rows for the menu list, and 'data' rows
// with the original file bytes, the analysis and any hand-edited chart.
import type { RawAnalysis, Analysis } from '../analysis/analyze';
import type { ChartNote } from '../chart/generate';

export interface SongMeta { id: string; name: string; duration: number; bpm: number; vocal: boolean; added: number; lastPlayed: number; ext?: string; ml?: boolean }
export interface CustomChart { notes: ChartNote[]; base: string; edited: number }
export interface SongData { id: string; bytes: ArrayBuffer; added?: number; analysis: RawAnalysis | null; ext?: string; custom?: CustomChart | null }

let dbp: Promise<IDBDatabase> | null = null;
const req = <T>(r: IDBRequest<T>) => new Promise<T>((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

// copy songs saved under the old name (Beatdrop) into the new database, then drop the old one
async function migrateOld(db: IDBDatabase){
  try{
    if(!indexedDB.databases || !(await indexedDB.databases()).some(d => d.name === 'beatdrop')) return;
    const old = await new Promise<IDBDatabase>((res, rej) => { const o = indexedDB.open('beatdrop'); o.onsuccess = () => res(o.result); o.onerror = () => rej(o.error); });
    if(old.objectStoreNames.contains('meta') && old.objectStoreNames.contains('data')){
      const tx = old.transaction(['meta', 'data'], 'readonly');
      const [meta, data] = await Promise.all(['meta', 'data'].map(n => req(tx.objectStore(n).getAll())));
      const wt = db.transaction(['meta', 'data'], 'readwrite');
      meta.forEach(m => wt.objectStore('meta').put(m)); data.forEach(d => wt.objectStore('data').put(d));
      await new Promise((res, rej) => { wt.oncomplete = res; wt.onerror = () => rej(wt.error); });
    }
    old.close(); indexedDB.deleteDatabase('beatdrop');
  }catch(e){ console.warn('Library migration skipped', e); }
}
function open(){
  return dbp ||= new Promise<IDBDatabase>((res, rej) => {
    if(!window.indexedDB) return rej(new Error('no indexedDB'));
    const r = indexedDB.open('infibeat', 1);
    let created = false;
    r.onupgradeneeded = () => { created = true; const d = r.result; d.createObjectStore('meta', { keyPath: 'id' }); d.createObjectStore('data', { keyPath: 'id' }); };
    r.onsuccess = () => { const db = r.result; (created ? migrateOld(db) : Promise.resolve()).finally(() => res(db)); };
    r.onerror = () => rej(r.error);
  });
}
async function run<T>(stores: string | string[], mode: IDBTransactionMode, fn: (...s: IDBObjectStore[]) => T | Promise<T>): Promise<T>{
  const db = await open(); const tx = db.transaction(stores, mode);
  const out = await fn(...([] as string[]).concat(stores).map(s => tx.objectStore(s)));
  await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error); });
  return out;
}
async function patch(store: string, id: string, fn: (r: any) => void){
  return run(store, 'readwrite', async s => { const r = await req(s.get(id)); if(r){ fn(r); s.put(r); } });
}

export const Lib = {
  list: () => run('meta', 'readonly', m => req(m.getAll() as IDBRequest<SongMeta[]>)).then(a => a.sort((x, y) => y.lastPlayed - x.lastPlayed)),
  get: (id: string) => run('data', 'readonly', d => req(d.get(id) as IDBRequest<SongData | undefined>)),
  getMeta: (id: string) => run('meta', 'readonly', m => req(m.get(id) as IDBRequest<SongMeta | undefined>)),
  save: (meta: SongMeta, data: SongData) => run(['meta', 'data'], 'readwrite', (m, d) => { m.put(meta); d.put(data); }),
  touch: (id: string) => patch('meta', id, r => { r.lastPlayed = Date.now(); }),
  putAnalysis: async (id: string, analysis: RawAnalysis, ml: boolean) => {
    await patch('data', id, r => { r.analysis = analysis; });
    await patch('meta', id, r => { r.ml = ml; r.bpm = analysis.bpm; r.vocal = analysis.vocal.score >= 0.3; });
  },
  putCustom: (id: string, custom: CustomChart | null) => patch('data', id, r => { r.custom = custom; }),
  remove: (id: string) => run(['meta', 'data'], 'readwrite', (m, d) => { m.delete(id); d.delete(id); }),
};
/** Own data only; hydrate() rebuilds the lookup functions on load. */
export const plainAnalysis = (an: Analysis): RawAnalysis => ({ ...an });
