import { clamp, yieldUI } from '../core/util';

// ---- pitch-preserving slow-down (WSOLA) ----
// Frames of 2048 samples are overlap-added every 1024 output samples; each frame is taken from
// near its nominal input position, nudged (±9 ms) to line up with the previous frame's natural
// continuation, so the waveform stays coherent and the pitch doesn't drop.
export async function stretchChannels(ins: Float32Array[], speed: number, onProgress?: (p: number) => void): Promise<Float32Array[]>{
  const nCh = ins.length, len = ins[0].length;
  const W = 2048, Hs = W/2, Ha = Hs*speed, TOL = 384, D = 4;
  const nOut = Math.ceil(len/speed);
  const outs: Float32Array[] = []; for(let c=0;c<nCh;c++) outs.push(new Float32Array(nOut));
  const dl = Math.floor(len/D), dm = new Float32Array(dl);           // decimated mono, used only for the search
  for(let i=0;i<dl;i++){ let a = 0; for(let c=0;c<nCh;c++){ const x = ins[c]; const j = i*D; a += x[j] + x[j+1] + x[j+2] + x[j+3]; } dm[i] = a; }
  const win = new Float32Array(W); for(let i=0;i<W;i++) win[i] = 0.5 - 0.5*Math.cos(2*Math.PI*i/W);
  const nFr = Math.ceil(nOut / Hs) + 1, cl = Hs/D, maxPos = len - W;
  let prev = 0;
  for(let k=0; k<nFr; k++){
    const op = k*Hs;
    // centre of output frame ↔ the same song time in the input
    const nominal = Math.round(k*Ha - W*(1-speed)/2);
    let pos = clamp(nominal, 0, maxPos);
    if(k > 0){
      const ref = Math.round((prev + Hs)/D);
      let best = -Infinity, bestP = pos, eRef = 0;
      for(let i=0;i<cl && ref+i<dl;i+=2) eRef += dm[ref+i]*dm[ref+i];
      const lo = Math.max(0, Math.round((nominal - TOL)/D)), hi = Math.min(Math.floor(maxPos/D), Math.round((nominal + TOL)/D));
      for(let q=lo; q<=hi; q++){
        let s = 0;
        for(let i=0;i<cl;i+=2) s += dm[q+i] * dm[ref+i];
        // among equally good matches (any periodic sound has many), prefer staying on schedule
        s -= 0.35 * eRef * Math.abs(q*D - nominal) / TOL;
        if(s > best){ best = s; bestP = q*D; }
      }
      if(ref + cl < dl && hi >= lo) pos = clamp(bestP, 0, maxPos);
    }
    if(pos < 0) pos = 0;
    for(let c=0;c<nCh;c++){
      const x = ins[c], y = outs[c];
      const n = Math.min(W, nOut - op, len - pos);
      // the very first frame has no predecessor to cross-fade with, so it starts at full level
      for(let i=0;i<n;i++) y[op+i] += x[pos+i] * (k === 0 && i < Hs ? 1 : win[i]);
    }
    prev = pos;
    if((k & 255) === 0){ onProgress && onProgress(k/nFr); await yieldUI(); }
  }
  return outs;
}
