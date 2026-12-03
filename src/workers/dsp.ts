// Main-thread side of the DSP worker.
import { hydrate, type Analysis, type RawAnalysis } from '../analysis/analyze';
import { audioCtx } from '../core/audio';

let worker: Worker | null = null, nextId = 1;
const pending = new Map<number, { res: (v: any) => void; rej: (e: Error) => void; prog?: (p: number, msg?: string) => void }>();
function getWorker(){
  if(worker) return worker;
  worker = new Worker(new URL('./dsp.worker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = e => {
    const m = e.data, p = pending.get(m.id); if(!p) return;
    if('progress' in m){ p.prog?.(m.progress, m.msg); return; }
    pending.delete(m.id);
    if(m.error) p.rej(new Error(m.error)); else p.res(m.result);
  };
  return worker;
}
function call<T>(msg: any, transfer: Transferable[], prog?: (p: number, msg?: string) => void): Promise<T>{
  const id = nextId++;
  return new Promise<T>((res, rej) => { pending.set(id, { res, rej, prog }); getWorker().postMessage({ ...msg, id }, transfer); });
}
/** Copies of the decoded channels (AudioBuffer memory can't be transferred). */
const channelsOf = (buf: AudioBuffer) => Array.from({ length: Math.min(2, buf.numberOfChannels) }, (_, c) => buf.getChannelData(c).slice());

export async function analyzeBuffer(buf: AudioBuffer, onProgress: (p: number, msg?: string) => void, vocalStem?: Float32Array | null): Promise<Analysis>{
  const ch = channelsOf(buf);
  const stem = vocalStem ? vocalStem.slice() : null;
  const raw = await call<RawAnalysis>({ type: 'analyze', channels: ch, sampleRate: buf.sampleRate, vocalStem: stem },
    [...ch.map(a => a.buffer), ...(stem ? [stem.buffer] : [])], onProgress);
  return hydrate(raw);
}
export async function stretchBuffer(buf: AudioBuffer, speed: number, onProgress?: (p: number) => void): Promise<AudioBuffer>{
  const ch = channelsOf(buf);
  const out = await call<Float32Array[]>({ type: 'stretch', channels: ch, speed }, ch.map(a => a.buffer), onProgress);
  const ab = audioCtx.createBuffer(out.length, out[0].length, buf.sampleRate);
  out.forEach((d, c) => ab.copyToChannel(d as Float32Array<ArrayBuffer>, c));
  return ab;
}
