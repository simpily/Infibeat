// Main-thread side of AI vocal separation: resampling to the model's rate and talking to the worker.
import { VOCAL_MODEL, MODEL_CACHE } from './model';

export interface SepProgress { stage: 'download' | 'verify' | 'load' | 'separate'; p?: number; loaded?: number; total?: number; backend?: string }
let worker: Worker | null = null, nextId = 1;

async function resample(chans: Float32Array[], from: number, to: number): Promise<Float32Array[]>{
  // always copies: the result is transferred to the worker, which must never detach the song's own audio
  if(from === to) return chans.map(c => c.slice());
  const len = Math.ceil(chans[0].length * to / from);
  const oc = new OfflineAudioContext(chans.length, len, to);
  const b = oc.createBuffer(chans.length, chans[0].length, from);
  chans.forEach((d, c) => b.copyToChannel(d as Float32Array<ArrayBuffer>, c));
  const src = oc.createBufferSource(); src.buffer = b; src.connect(oc.destination); src.start();
  const out = await oc.startRendering();
  return chans.map((_, c) => out.getChannelData(c).slice());
}

// If the worker goes quiet for this long it is treated as stuck: a stalled download, a GPU that stopped
// responding, a crashed engine. Separation reports progress after every ~6 s chunk of audio.
const STALL_MS: Record<SepProgress['stage'], number> = { download: 60_000, verify: 60_000, load: 180_000, separate: 180_000 };
let cancelCurrent: ((reason: string) => void) | null = null;

/** Stop the separation in progress (if any); its promise rejects with an error whose name is 'AbortError'. */
export function cancelSeparation(){ cancelCurrent?.('cancelled'); }

function killWorker(){ if(worker){ worker.terminate(); worker = null; } }

/** Mono vocal stem of `buf`, at the buffer's own sample rate and length. */
export async function separateVocals(buf: AudioBuffer, onProgress: (p: SepProgress) => void): Promise<Float32Array>{
  const L0 = buf.getChannelData(0), R0 = buf.numberOfChannels > 1 ? buf.getChannelData(1) : L0;
  const [L, R] = await resample([L0, R0], buf.sampleRate, VOCAL_MODEL.sampleRate);
  if(!worker) worker = new Worker(new URL('./ml.worker.ts', import.meta.url), { type: 'module' });
  const id = nextId++;
  const vox44 = await new Promise<Float32Array>((res, rej) => {
    const w = worker!;
    let timer = 0, stage: SepProgress['stage'] = 'load';
    const arm = () => { clearTimeout(timer); timer = window.setTimeout(() => finish('stalled'), STALL_MS[stage]); };
    const cleanup = () => { clearTimeout(timer); w.removeEventListener('message', onMsg); w.removeEventListener('error', onErr); cancelCurrent = null; };
    const finish = (why: 'cancelled' | 'stalled' | 'crashed', detail?: string) => {
      cleanup(); killWorker();   // a fresh worker next time; the cached model makes restarting cheap
      const err = new Error(why === 'cancelled' ? 'Skipped' : why === 'stalled'
        ? (stage === 'download' ? 'The model download stopped making progress. Check your connection and try again.' : 'The AI model stopped responding.')
        : detail || 'The AI worker failed to start');
      if(why === 'cancelled') err.name = 'AbortError';
      rej(err);
    };
    const onMsg = (e: MessageEvent) => {
      const m = e.data; if(m.id !== id) return;
      if(m.stage){ stage = m.stage; arm(); onProgress(m); return; }
      cleanup();
      if(m.error) rej(new Error(m.error)); else res(m.result);
    };
    const onErr = (e: ErrorEvent) => finish('crashed', e.message);
    cancelCurrent = why => finish(why as 'cancelled');
    w.addEventListener('message', onMsg);
    w.addEventListener('error', onErr);
    arm();
    w.postMessage({ type: 'separate', id, L, R }, [L.buffer, R.buffer]);
  });
  const [vox] = await resample([vox44], VOCAL_MODEL.sampleRate, buf.sampleRate);
  const out = new Float32Array(buf.length); out.set(vox.subarray(0, buf.length));
  return out;
}
export async function modelIsCached(){
  try{ return !!(await (await caches.open(MODEL_CACHE)).match(VOCAL_MODEL.url)); }catch(e){ return false; }
}
export async function deleteModel(){
  cancelSeparation();
  try{ await caches.delete(MODEL_CACHE); }catch(e){}
  killWorker();
}
