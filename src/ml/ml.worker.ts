/// <reference lib="webworker" />
// Runs the vocal-separation network with ONNX Runtime (WebGPU when available, otherwise WASM).
import * as ort from 'onnxruntime-web/webgpu';
// The webgpu bundle (1.31+) runs on the asyncify build; it must be paired with that exact .wasm.
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';
import { demix } from './mdx';
import { VOCAL_MODEL, MODEL_CACHE } from './model';

// In the production build ONNX Runtime is bundled into this file, so its CPU threads ("em-pthread"
// workers) load this same script. Inside those threads ONNX Runtime installs its own message handler
// while importing; everything below must stay out of its way, or the threads never start and
// creating the session hangs forever.
const IS_ORT_THREAD = (self as any).name === 'em-pthread';

if(!IS_ORT_THREAD){
  ort.env.wasm.wasmPaths = { wasm: wasmUrl };
  ort.env.wasm.numThreads = (self as any).crossOriginIsolated ? Math.min(8, navigator.hardwareConcurrency || 4) : 1;
}

const post = (msg: any, transfer: Transferable[] = []) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(msg, transfer);
let session: ort.InferenceSession | null = null, backend = '';

async function sha256Hex(buf: ArrayBuffer){
  const d = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}
async function modelBytes(id: number): Promise<ArrayBuffer>{
  const cache = await caches.open(MODEL_CACHE);
  const hit = await cache.match(VOCAL_MODEL.url);
  if(hit) return hit.arrayBuffer();
  post({ id, stage: 'download', p: 0 });
  const res = await fetch(VOCAL_MODEL.url);
  if(!res.ok || !res.body) throw new Error(`Model download failed (HTTP ${res.status})`);
  const total = +(res.headers.get('content-length') || VOCAL_MODEL.bytes);
  const reader = res.body.getReader(), parts: Uint8Array[] = [];
  let got = 0, lastPost = 0;
  for(;;){
    const { done, value } = await reader.read();
    if(done) break;
    parts.push(value); got += value.length;
    if(got - lastPost > 512*1024){ lastPost = got; post({ id, stage: 'download', p: got/total, loaded: got, total }); }
  }
  const bytes = new Uint8Array(got); let o = 0; for(const p of parts){ bytes.set(p, o); o += p.length; }
  post({ id, stage: 'verify' });
  const hash = await sha256Hex(bytes.buffer);
  if(hash !== VOCAL_MODEL.sha256) throw new Error('The downloaded model failed its integrity check. Try again later.');
  await cache.put(VOCAL_MODEL.url, new Response(bytes, { headers: { 'content-type': 'application/octet-stream' } }));
  return bytes.buffer;
}
async function getSession(id: number){
  if(session) return session;
  const bytes = await modelBytes(id);
  post({ id, stage: 'load' });
  const tryEP = async (ep: string) => { const s = await ort.InferenceSession.create(bytes, { executionProviders: [ep], graphOptimizationLevel: 'all' }); backend = ep; return s; };
  if((navigator as any).gpu){
    try{ session = await tryEP('webgpu'); }catch(e){ console.warn('WebGPU unavailable for the model, using WASM', e); }
  }
  if(!session) session = await tryEP('wasm');
  return session;
}

// ONNX Runtime can fail inside its own detached promises, which would leave a request hanging forever.
// Report those as errors for the request in progress so the app falls back to standard analysis.
let currentId = -1;
const failCurrent = (err: any) => {
  if(currentId < 0) return;
  post({ id: currentId, error: String(err && err.message || err || 'The AI model crashed') });
  currentId = -1; session = null;
};
if(!IS_ORT_THREAD){
  self.addEventListener('unhandledrejection', e => failCurrent((e as PromiseRejectionEvent).reason));
  self.addEventListener('error', e => failCurrent((e as ErrorEvent).error || (e as ErrorEvent).message));
  self.onmessage = onMessage;
}

async function onMessage(e: MessageEvent){
  const m = e.data;
  currentId = m.id;
  try{
    if(m.type === 'separate'){
      const s = await getSession(m.id);
      const { dimF, dimT } = VOCAL_MODEL.mdx;
      const input = s.inputNames[0], output = s.outputNames[0];
      post({ id: m.id, stage: 'separate', p: 0, backend });
      const run = async (spec: Float32Array) => {
        const out = await s.run({ [input]: new ort.Tensor('float32', spec, [1, 4, dimF, dimT]) });
        const t = out[output];
        const data = (t.location === 'gpu-buffer' ? await t.getData() : t.data) as Float32Array;
        return data;
      };
      const [vL, vR] = await demix(m.L, m.R, VOCAL_MODEL.mdx, run, p => post({ id: m.id, stage: 'separate', p, backend }));
      const mono = new Float32Array(vL.length); for(let i=0;i<mono.length;i++) mono[i] = 0.5*(vL[i] + vR[i]);
      if(currentId === m.id) post({ id: m.id, result: mono, backend }, [mono.buffer]);
    }
  }catch(err: any){
    if(currentId === m.id) post({ id: m.id, error: String(err && err.message || err) });
  }
  if(currentId === m.id) currentId = -1;
}
