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

/** Mono vocal stem of `buf`, at the buffer's own sample rate and length. */
export async function separateVocals(buf: AudioBuffer, onProgress: (p: SepProgress) => void): Promise<Float32Array>{
  const L0 = buf.getChannelData(0), R0 = buf.numberOfChannels > 1 ? buf.getChannelData(1) : L0;
  const [L, R] = await resample([L0, R0], buf.sampleRate, VOCAL_MODEL.sampleRate);
  if(!worker) worker = new Worker(new URL('./ml.worker.ts', import.meta.url), { type: 'module' });
  const id = nextId++;
  const vox44 = await new Promise<Float32Array>((res, rej) => {
    const w = worker!;
    const onMsg = (e: MessageEvent) => {
      const m = e.data; if(m.id !== id) return;
      if(m.stage){ onProgress(m); return; }
      w.removeEventListener('message', onMsg); w.removeEventListener('error', onErr);
      if(m.error) rej(new Error(m.error)); else res(m.result);
    };
    const onErr = (e: ErrorEvent) => { w.removeEventListener('message', onMsg); w.removeEventListener('error', onErr); worker = null; w.terminate(); rej(new Error(e.message || 'The AI worker failed to start')); };
    w.addEventListener('message', onMsg);
    w.addEventListener('error', onErr);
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
  try{ await caches.delete(MODEL_CACHE); }catch(e){}
  if(worker){ worker.terminate(); worker = null; }
}
