import { clamp, pct, locateBeat, yieldUI } from '../core/util';
import { makeFFT } from './fft';

export interface AnEvent {
  t: number; rawT: number; beat: number; p12: number; level: number; barPos: number; w: number; key: string;
  s: number; sNorm: number; band: number; bl: number; bm: number; bh: number; pitch: number | null; sustain: number;
  vocal?: boolean; vsNorm?: number; vPitch?: number; vEnd?: number;
}
export interface VocalNote { f0: number; t: number; end: number; midi: number; sal: number; wob: number }
export interface RawAnalysis {
  version: number; ml: boolean; duration: number; bpm: number; beat: number; beats: number[]; downPhase: number; tripletFeel: boolean;
  events: AnEvent[]; seed: number; pitchLo: number; pitchHi: number;
  vocal: { score: number; notes: VocalNote[]; voicedFrac: number; wobFrac: number; lo: number; hi: number };
  frames: { sr: number; H: number; N: number; n: number; phrase: Uint8Array; intensity: Float32Array; chroma: Float32Array; rms: Float32Array };
}
export interface Analysis extends RawAnalysis {
  vocalAt(t: number): boolean; intensityAt(t: number): number; chromaOf(t0: number, t1: number): Float32Array; fOf(t: number): number;
}

/** Audio handed to the analyzer: decoded channels, the same shape as an AudioBuffer. */
export interface AudioInput { sampleRate: number; length: number; duration: number; numberOfChannels: number; getChannelData(c: number): Float32Array }
export interface AnalyzeOptions {
  /** Mono vocal stem from the ML separator (same sample rate and length as the mix). */
  vocalStem?: Float32Array | null;
}
export type Progress = (p: number, msg?: string) => void;

export async function analyze(buffer: AudioInput, onProgress: Progress, opts: AnalyzeOptions = {}): Promise<RawAnalysis>{
  const vox = opts.vocalStem || null;
  const sr = buffer.sampleRate, len = buffer.length;
  const mono = new Float32Array(len);
  for(let c=0;c<buffer.numberOfChannels;c++){ const d=buffer.getChannelData(c); for(let i=0;i<len;i++) mono[i]+=d[i]; }
  const inv = 1/buffer.numberOfChannels; for(let i=0;i<len;i++) mono[i]*=inv;
  const stereo = buffer.numberOfChannels >= 2;
  const chL = buffer.getChannelData(0), chR = stereo ? buffer.getChannelData(1) : chL;

  // ---- 1. spectral features per frame ----
  const N = 2048, H = 512;
  const nFrames = Math.max(8, Math.floor((len - N) / H) + 1);
  const fps = sr / H;
  const tOf = f => (f*H + N*0.5) / sr;
  const fOf = t => clamp(Math.round((t*sr - N*0.5) / H), 0, nFrames-1);
  const hann = new Float32Array(N); for(let i=0;i<N;i++) hann[i]=0.5-0.5*Math.cos(2*Math.PI*i/N);
  const fft = makeFFT(N);
  const binHz = sr / N;
  const b1 = Math.max(2, Math.round(180/binHz)), b2 = Math.round(2000/binHz), b3 = Math.min(N/2, Math.round(11000/binHz));
  const fL = new Float32Array(nFrames), fM = new Float32Array(nFrames), fH = new Float32Array(nFrames);   // band flux
  const eL = new Float32Array(nFrames), eM = new Float32Array(nFrames), eH = new Float32Array(nFrames);   // band energy
  const rms = new Float32Array(nFrames);
  // SuperFlux-style: compare against a frequency-max-filtered spectrum from 2 frames back,
  // so steady tones, vibrato and low-frequency beating don't register as onsets
  let p2 = new Float32Array(N/2+1), p1 = new Float32Array(N/2+1), cur = new Float32Array(N/2+1);
  const re = new Float32Array(N), im = new Float32Array(N), reR = new Float32Array(N), imR = new Float32Array(N);
  const reV = new Float32Array(N), imV = new Float32Array(N);
  const MR = new Float32Array(N/2+1), MI = new Float32Array(N/2+1);

  // vocal / lead-melody features. Vocals are almost always mixed dead-centre, so keep only
  // energy that is identical (magnitude *and* phase) in both channels, then keep only its
  // tonal peaks (drums are broadband), then track the pitch with a harmonic sum.
  const kV0 = Math.max(10, Math.round(100/binHz)), kV1 = Math.min(N/2-10, Math.round(5000/binHz));
  const kE0 = Math.round(150/binHz), kE1 = Math.round(4000/binHz);
  const Cv = new Float32Array(N/2+1), cpre = new Float64Array(N/2+2);
  let tv2 = new Float32Array(N/2+1), tv1 = new Float32Array(N/2+1), Tv = new Float32Array(N/2+1);
  const vP = new Float32Array(nFrames), vS = new Float32Array(nFrames), vH = new Float32Array(nFrames);
  const vF = new Float32Array(nFrames), vE = new Float32Array(nFrames), mE = new Float32Array(nFrames);
  const pc: any[] = []; for(let m=43; m<=84; m+=0.5) pc.push(m);                     // candidate f0s (MIDI), G2..C6
  const NH = 6, hw = Array.from({length:NH}, (_,h) => Math.pow(h+1, -0.6));
  const pcBin = pc.map(m => { const f0 = 440*Math.pow(2,(m-69)/12); return Array.from({length:NH}, (_,h) => (h+1)*f0/binHz); });
  const Sc = new Float32Array(pc.length);
  // chroma (pitch-class energy) for finding repeated sections
  const chroma = new Float32Array(nFrames*12);
  const pcOf = new Int8Array(N/2+1).fill(-1);
  for(let k=Math.round(60/binHz); k<=Math.round(2000/binHz); k++) pcOf[k] = ((Math.round(12*Math.log2(k*binHz/440)) + 69) % 12 + 12) % 12;

  for(let f=0; f<nFrames; f++){
    const off = f*H; let e = 0;
    for(let i=0;i<N;i++){ const v = mono[off+i] || 0; e += v*v; }
    rms[f] = Math.sqrt(e/N);
    for(let i=0;i<N;i++){ re[i] = (chL[off+i] || 0)*hann[i]; im[i] = 0; }
    fft(re, im);
    if(stereo){ for(let i=0;i<N;i++){ reR[i] = (chR[off+i] || 0)*hann[i]; imR[i] = 0; } fft(reR, imR); }
    if(vox){ for(let i=0;i<N;i++){ reV[i] = (vox[off+i] || 0)*hann[i]; imV[i] = 0; } fft(reV, imV); }
    for(let k=0;k<=N/2;k++){ MR[k] = stereo ? (re[k]+reR[k])*0.5 : re[k]; MI[k] = stereo ? (im[k]+imR[k])*0.5 : im[k]; }

    let l=0, m=0, h=0, el=0, em=0, eh=0;
    const cb = f*12;
    for(let k=1;k<b3;k++){
      const a = Math.sqrt(MR[k]*MR[k]+MI[k]*MI[k]);
      const mag = Math.log1p(100*a);
      cur[k] = mag;
      if(k<b1) el+=a; else if(k<b2) em+=a; else eh+=a;
      if(pcOf[k] >= 0) chroma[cb + pcOf[k]] += Math.sqrt(a);
      const d = mag - Math.max(p2[k-1], p2[k], p2[k+1]);
      if(d > 0){ if(k<b1) l+=d; else if(k<b2) m+=d; else h+=d; }
    }
    fL[f]=l; fM[f]=m; fH[f]=h; eL[f]=el; eM[f]=em; eH[f]=eh;
    const t = p2; p2 = p1; p1 = cur; cur = t;

    // --- centre channel + tonal peaks ---
    let ce = 0, me = 0;
    for(let k=kV0-8;k<=kV1+8;k++){
      const mag = Math.sqrt(MR[k]*MR[k]+MI[k]*MI[k]);
      let sim = 1;
      if(vox){
        // the separator already isolated the voice: use its spectrum as the "centre" signal
        const c = Math.sqrt(reV[k]*reV[k]+imV[k]*imV[k]);
        Cv[k] = Math.sqrt(c);
        if(k>=kE0 && k<=kE1){ ce += c; me += mag; }
        continue;
      }
      if(stereo){
        const pl = re[k]*re[k]+im[k]*im[k], pr = reR[k]*reR[k]+imR[k]*imR[k];
        sim = Math.max(0, 2*(re[k]*reR[k]+im[k]*imR[k]) / (pl+pr+1e-12));
      }
      const c = mag*sim*sim;
      Cv[k] = Math.sqrt(c);
      if(k>=kE0 && k<=kE1){ ce += c; me += mag; }
    }
    cpre[kV0-8] = 0; for(let k=kV0-8;k<=kV1+8;k++) cpre[k+1] = cpre[k] + Cv[k];
    let tsum = 0;
    for(let k=kV0;k<=kV1;k++){
      const loc = (cpre[k+7] - cpre[k-6]) / 13;
      const v = Cv[k] - 1.4*loc;
      Tv[k] = (v > 0 && Cv[k] >= Cv[k-1] && Cv[k] >= Cv[k+1]) ? v : 0;
      tsum += Tv[k];
    }
    // harmonic-sum pitch
    let bS = 0, bi = -1;
    for(let c=0;c<pc.length;c++){
      const bins = pcBin[c]; let s = 0;
      for(let hh=0; hh<NH; hh++){ const x = bins[hh]; if(x >= kV1) break; const i = x|0; s += Math.max(Tv[i], Tv[i+1]) * hw[hh]; }
      Sc[c] = s; if(s > bS){ bS = s; bi = c; }
    }
    if(bi >= 0){
      let hs = 0; const bins = pcBin[bi];
      for(let hh=0; hh<NH; hh++){ const x = bins[hh]; if(x >= kV1) break; const i = x|0; hs += Math.max(Tv[i], Tv[i+1]); }
      let d = 0;
      if(bi > 0 && bi < pc.length-1){ const den = Sc[bi-1] - 2*Sc[bi] + Sc[bi+1]; if(den < 0) d = clamp(0.5*(Sc[bi-1]-Sc[bi+1])/den, -0.5, 0.5); }
      vP[f] = pc[bi] + d*0.5; vS[f] = bS; vH[f] = hs / (tsum + 1e-9);
    }
    // tonal flux (new sung syllables), tolerant to vibrato via a ±2-bin max filter
    let tf = 0;
    for(let k=kV0;k<=kV1;k++){ if(Tv[k] > 0){ const r = Math.max(tv2[k-2], tv2[k-1], tv2[k], tv2[k+1], tv2[k+2]); if(Tv[k] > r) tf += Tv[k] - r; } }
    vF[f] = tf; vE[f] = ce; mE[f] = me;
    const tt = tv2; tv2 = tv1; tv1 = Tv; Tv = tt; Tv.fill(0);

    if((f & 511) === 0){ onProgress(0.62 * f / nFrames); await yieldUI(); }
  }
  fL[0]=fM[0]=fH[0]=fL[1]=fM[1]=fH[1]=0;
  let maxRms = 0; for(let i=0;i<nFrames;i++) if(rms[i]>maxRms) maxRms=rms[i];

  // ---- 1b. vocal notes ----
  onProgress(0.64, 'Listening for vocals…'); await yieldUI();
  const vocal = (() => {
    const sThr = 0.35 * pct(vS, 0.95);
    let voiced = new Uint8Array(nFrames), active = 0;
    for(let f=0; f<nFrames; f++){
      if(rms[f] < maxRms*0.04) continue;
      active++;
      if(vS[f] > sThr && vH[f] > 0.2 && vE[f] > 0.12*mE[f]) voiced[f] = 1;
    }
    // close 1–2 frame dropouts at a steady pitch, drop blips shorter than 70 ms
    for(let f=1; f<nFrames-3; f++){
      if(voiced[f] || !voiced[f-1]) continue;
      const nx = voiced[f+1] ? f+1 : voiced[f+2] ? f+2 : -1;
      if(nx > 0 && Math.abs(vP[nx] - vP[f-1]) < 1) for(let j=f;j<nx;j++){ voiced[j] = 1; vP[j] = vP[f-1]; }
    }
    for(let f=0; f<nFrames;){
      if(!voiced[f]){ f++; continue; }
      let g = f; while(g < nFrames && voiced[g]) g++;
      if(g - f < 6) for(let j=f;j<g;j++) voiced[j] = 0;
      f = g;
    }
    // median-smoothed pitch
    const pm = new Float32Array(nFrames), win: any[] = [];
    for(let f=0; f<nFrames; f++){
      if(!voiced[f]) continue;
      win.length = 0; for(let j=f-2;j<=f+2;j++) if(j>=0 && j<nFrames && voiced[j]) win.push(vP[j]);
      win.sort((a,b)=>a-b); pm[f] = win[win.length>>1];
      // fold octave errors (harmonic-sum trackers sometimes jump exactly ±12)
      if(f > 0 && voiced[f-1]){ const d = pm[f] - pm[f-1]; if(Math.abs(Math.abs(d) - 12) < 0.8) pm[f] -= 12*Math.sign(d); }
    }
    const vfV: any[] = []; for(let f=0; f<nFrames; f++) if(voiced[f]) vfV.push(vF[f]);
    const vfThr = 0.6 * pct(vfV, 0.9);
    const notes: any[] = [];
    let st = -1, sum = 0, n = 0;
    const flush = endF => {
      if(st >= 0 && endF - st >= 6){
        const ps: any[] = []; for(let j=st;j<endF;j++) ps.push(pm[j]); ps.sort((a,b)=>a-b);
        const med = ps[ps.length>>1];
        let sal = 0, cnt = 0; for(let j=st;j<Math.min(endF, st+8);j++){ sal += vS[j]; cnt++; }
        let wv = 0, wc = 0; for(let j=st+3;j<endF-3;j++){ wv += (pm[j]-med)**2; wc++; }
        // the attack: first frame where the centre energy reaches half of the note's early peak
        let pkE = 0; for(let j=st;j<Math.min(endF, st+6);j++) pkE = Math.max(pkE, vE[j]);
        let af = st; for(let j=Math.max(0, st-4); j<=st+2; j++) if(vE[j] >= 0.5*pkE){ af = j; break; }
        notes.push({ f0: st, t: tOf(af), end: tOf(endF), midi: med, sal: sal/cnt, wob: wc ? Math.sqrt(wv/wc) : 0 });
      }
      st = -1; sum = 0; n = 0;
    };
    for(let f=0; f<nFrames; f++){
      if(!voiced[f]){ if(st >= 0) flush(f); continue; }
      if(st < 0){ st = f; sum = pm[f]; n = 1; continue; }
      const ref = sum/n;
      const moved = j => j < nFrames && voiced[j] && Math.abs(pm[j]-ref) > 0.8;
      if(moved(f) && moved(f+1) && moved(f+2)){ flush(f); st = f; sum = pm[f]; n = 1; continue; }        // pitch change
      // new syllable on the same pitch: a tonal-flux peak right after a real energy dip
      // (vibrato also makes tonal flux, but it doesn't dip the energy)
      if(f - st >= 9 && vF[f] > vfThr && vF[f] >= vF[f-1] && vF[f] >= (vF[f+1]||0)){
        let dip = Infinity, top = 0;
        for(let j=f-4;j<f;j++) dip = Math.min(dip, vE[j]);
        for(let j=st;j<f-4;j++) top = Math.max(top, vE[j]);
        if(dip < 0.55*top && vE[Math.min(nFrames-1, f+2)] > 1.4*dip){ flush(f); st = f; sum = pm[f]; n = 1; continue; }
      }
      sum += pm[f]; n++;
    }
    flush(nFrames);

    let nv = 0; for(let f=0; f<nFrames; f++) nv += voiced[f];
    const longN = notes.filter(x => x.end - x.t >= 0.25);
    const wobFrac = longN.length ? longN.filter(x => x.wob > 0.1).length / longN.length : 0;
    const voicedFrac = nv / Math.max(1, active);
    // vocals: a centre-panned pitched line present for a good part of the song, with the
    // natural pitch movement (vibrato, scoops) that fixed-pitch instruments don't have
    const score = notes.length < 8 ? 0 : clamp((voicedFrac - 0.06)*3, 0, 1) * clamp(wobFrac*2.5, 0, 1);
    // phrase mask: inside a sung phrase (gaps under 0.7 s are bridged)
    const phrase = new Uint8Array(nFrames);
    for(let i=0;i<notes.length;i++){
      const a = fOf(notes[i].t - 0.15), b = fOf(Math.max(notes[i].end + 0.15, i+1 < notes.length && notes[i+1].t - notes[i].end < 0.7 ? notes[i+1].t : 0));
      for(let j=a;j<=b;j++) phrase[j] = 1;
    }
    const mids = notes.map(x => x.midi).sort((a,b)=>a-b);
    return { notes, score, voicedFrac, wobFrac, phrase,
      lo: mids.length ? pct(mids, 0.1) : 60, hi: mids.length ? pct(mids, 0.9) : 72 };
  })();
  const midiToLog2 = m => Math.log2(440) + (m - 69)/12;

  // scale each band so its strong hits are ~1 — keeps kicks from drowning out hats and melody
  const normalize = a => { const ref = pct(a, 0.98) || 1; for(let i=0;i<a.length;i++) a[i]/=ref; };
  normalize(fL); normalize(fM); normalize(fH);
  const env = new Float32Array(nFrames);
  for(let i=0;i<nFrames;i++) env[i] = (1.3*fL[i] + fM[i] + 0.8*fH[i]) / 3.1;

  // ---- 2. onsets (adaptive peak picking) ----
  onProgress(0.7, 'Finding onsets…'); await yieldUI();
  const W = Math.round(0.4*fps), LW = Math.round(0.75*fps);
  const pre = new Float64Array(nFrames+1); for(let i=0;i<nFrames;i++) pre[i+1]=pre[i]+env[i];
  const delta = 0.06 * pct(env, 0.995);
  const onsets: any[] = [];
  for(let i=1;i<nFrames-1;i++){
    const v = env[i];
    if(v < delta) continue;
    let isMax = true;
    for(let j=Math.max(0,i-3); j<=Math.min(nFrames-1,i+3); j++) if(env[j]>v || (env[j]===v && j<i)){ isMax=false; break; }
    if(!isMax) continue;
    const a=Math.max(0,i-W), b=Math.min(nFrames,i+W+1);
    const mean = (pre[b]-pre[a])/(b-a);
    if(v < mean*1.15 + 0.05) continue;
    let localMax = 0;
    for(let j=Math.max(0,i-LW); j<Math.min(nFrames,i+LW); j++) if(env[j]>localMax) localMax=env[j];
    if(v < localMax*0.05) continue;
    if(Math.max(rms[i], rms[Math.min(nFrames-1,i+2)]) < maxRms*0.03) continue;
    if(rms[Math.min(nFrames-1,i+2)] < 0.8*rms[Math.max(0,i-3)]) continue;   // energy falling: a release, not an attack
    const bands = [fL[i], fM[i], fH[i]];
    // salience: prominence above the local average
    onsets.push({ f: i, t: tOf(i), s: v - mean, band: bands.indexOf(Math.max(...bands)),
      bl: fL[i], bm: fM[i], bh: fH[i] });
  }

  // tonal pitch per onset: the strongest *new*, *sustained*, *peaky* spectral component below 2 kHz.
  // min over the next ~60 ms drops short percussive noise; peak prominence drops broadband noise.
  {
    const kLo = Math.max(2, Math.round(70/binHz)), SL = Math.min(N/2, b2*4 + 4);
    const spec = f => {
      const off = clamp(f, 0, nFrames-1)*H, out = new Float32Array(SL);
      for(let i=0;i<N;i++){ re[i] = (mono[off+i] || 0)*hann[i]; im[i] = 0; }
      fft(re, im);
      for(let k=0;k<SL;k++) out[k] = Math.log1p(100*Math.sqrt(re[k]*re[k]+im[k]*im[k]));
      return out;
    };
    for(let q=0;q<onsets.length;q++){
      const o = onsets[q];
      const post = spec(o.f+1); for(let j=2;j<=5;j++){ const s = spec(o.f+j); for(let k=0;k<post.length;k++) post[k] = Math.min(post[k], s[k]); }
      const before = spec(o.f-3), b4 = spec(o.f-2); for(let k=0;k<before.length;k++) before[k] = Math.max(before[k], b4[k]);
      const gain = new Float32Array(post.length);
      for(let k=0;k<post.length;k++) gain[k] = Math.max(0, post[k] - before[k]);
      const pk = new Float32Array(post.length);
      for(let k=kLo+3;k<post.length-3;k++)
        if(gain[k] >= gain[k-1] && gain[k] >= gain[k+1]) pk[k] = Math.max(0, gain[k] - 0.5*(gain[k-3] + gain[k+3]));
      const pkAt = x => { const k = Math.round(x); return Math.max(pk[k-1]||0, pk[k]||0, pk[k+1]||0); };
      // fundamental = prominent peak whose harmonics are also present (avoids locking onto overtones)
      const score = k => { let sc = pkAt(k); for(let hm=2; hm<=5 && k*hm < post.length-1; hm++) sc += 0.6*pkAt(k*hm); return sc; };
      let bestK = -1, bestV = 0;
      for(let k=kLo+3;k<b2;k++){
        if(pk[k] < 0.5) continue;
        const sc = score(k);
        if(sc > bestV){ bestV = sc; bestK = k; }
      }
      // a strong peak at 1/2 or 1/3 of the pick that explains it as a harmonic is the real fundamental
      for(let again=true; again && bestK > 0;){
        again = false;
        for(const dv of [2, 3]){
          const kk = bestK/dv;
          if(kk >= kLo+3 && pkAt(kk) >= 0.5*pk[bestK] && score(kk) >= 0.85*score(bestK)){ bestK = Math.round(kk); again = true; break; }
        }
      }
      o.tonal = bestK > 0 ? Math.log2(bestK*binHz) : null;
      if((q & 63) === 63){ onProgress(0.72 + 0.06*q/onsets.length); await yieldUI(); }
    }
  }

  // sustain: how long the event's band keeps ringing (cut at the next real onset in that band)
  const E = [eL, eM, eH];
  for(let k=0;k<onsets.length;k++){
    const o = onsets[k], Eb = E[o.band];
    let peak = 0; for(let j=o.f; j<Math.min(nFrames, o.f+4); j++) peak = Math.max(peak, Eb[j]);
    let cap = Math.min(nFrames, o.f + Math.round(6*fps));
    for(let q=k+1; q<onsets.length && onsets[q].f < cap; q++)
      if(onsets[q].band === o.band && onsets[q].s >= 0.35*o.s){ cap = onsets[q].f; break; }
    let j = o.f + 4;
    while(j < cap && Eb[j] >= 0.55*peak) j++;
    o.sustain = Math.max(0, (j - o.f) / fps);
  }

  // ---- 3. global tempo (autocorrelation + whole-song refinement) ----
  onProgress(0.8, 'Estimating tempo…'); await yieldUI();
  // onset peaks are 1-2 frames wide; smooth them so periodicity survives frame quantisation
  const envS = new Float32Array(nFrames);
  const gk = [0.05, 0.12, 0.2, 0.26, 0.2, 0.12, 0.05];
  for(let i=0;i<nFrames;i++){ let s=0; for(let k=-3;k<=3;k++) s += (env[i+k]||0)*gk[k+3]; envS[i]=s; }
  let envMean = 0; for(let i=0;i<nFrames;i++) envMean += envS[i]; envMean /= nFrames;
  const e2 = new Float32Array(nFrames); for(let i=0;i<nFrames;i++) e2[i]=envS[i]-envMean;
  const minLag = fps*60/200, maxLag = fps*60/60;
  const span = Math.min(nFrames, Math.round(fps*150));
  const startF = Math.max(0, Math.floor((nFrames-span)/2));
  const acMax = Math.min(span-1, Math.ceil(maxLag*4)+2);
  const ac = new Float32Array(acMax+1);
  for(let lag=1; lag<=acMax; lag++){
    let s=0; for(let i=startF;i+lag<startF+span;i++) s+=e2[i]*e2[i+lag];
    ac[lag] = s / (span-lag);
    if((lag & 63) === 0) await yieldUI();
  }
  const acI = x => { if(x >= acMax) return 0; const i = Math.floor(x), f = x - i; return ac[i]*(1-f) + ac[i+1]*f; };
  let best=-Infinity, bestLag=fps*0.5;
  for(let lag=minLag; lag<=maxLag; lag+=0.25){
    const s = acI(lag) + 0.5*acI(2*lag) + 0.25*acI(4*lag);       // beat + 2 beats + bar
    const w = Math.exp(-0.5*Math.pow(Math.log2(60*fps/lag/120)/0.9, 2));
    if(s*w > best){ best=s*w; bestLag=lag; }
  }
  const envMax = new Float32Array(nFrames);
  for(let i=0;i<nFrames;i++) envMax[i]=Math.max(env[i], env[i-1]||0, env[i+1]||0);
  let P = bestLag, bestScore = -Infinity;
  for(let p=bestLag*0.98; p<=bestLag*1.02; p+=0.02){
    for(let ph=0; ph<p; ph+=0.5){
      let s=0, c=0;
      for(let x=ph; x<nFrames; x+=p){ s+=envS[Math.round(x)]||0; c++; }
      s/=c;
      if(s>bestScore){ bestScore=s; P=p; }
    }
  }
  while(60*fps/P < 85) P /= 2;
  while(60*fps/P > 200) P *= 2;

  // ---- 4. beat tracking (dynamic programming, follows tempo drift) ----
  onProgress(0.86, 'Tracking beats…'); await yieldUI();
  let sq = 0; for(let i=0;i<nFrames;i++) sq += e2[i]*e2[i];
  const sd = Math.sqrt(sq/nFrames) || 1;
  const C = new Float32Array(nFrames), back = new Int32Array(nFrames).fill(-1);
  const lo = Math.max(1, Math.round(P*0.5)), hi = Math.round(P*2);
  const pen = new Float32Array(hi+1); for(let d=lo; d<=hi; d++) pen[d] = 100*Math.pow(Math.log(d/P), 2);
  for(let t=0;t<nFrames;t++){
    let bst = -Infinity, bi = -1;
    for(let d=lo; d<=hi && d<=t; d++){ const v = C[t-d] - pen[d]; if(v > bst){ bst = v; bi = t-d; } }
    const o = envS[t]/sd;
    if(bi >= 0 && bst > 0){ C[t] = o + bst; back[t] = bi; } else C[t] = o;
  }
  let endF = nFrames-1, bc = -Infinity;
  for(let t=Math.max(0, nFrames-Math.round(P)); t<nFrames; t++) if(C[t] > bc){ bc = C[t]; endF = t; }
  const bf: any[] = []; for(let t=endF; t>=0; t=back[t]) bf.push(t);
  bf.reverse();
  let beats = bf.map(tOf);
  if(beats.length >= 5){   // smooth frame-quantisation jitter (exact for steady tempo)
    beats = beats.map((_, i) => { const r = Math.min(2, i, beats.length-1-i); let s=0; for(let k=-r;k<=r;k++) s+=beats[i+k]; return s/(2*r+1); });
  }
  if(beats.length < 2) beats = [0, P/fps];
  const p0 = beats[1]-beats[0], pe = beats[beats.length-1]-beats[beats.length-2];
  while(beats[0] > -p0) beats.unshift(beats[0]-p0);
  while(beats[beats.length-1] < buffer.duration + pe) beats.push(beats[beats.length-1]+pe);
  const ivals = beats.slice(1).map((b,i)=>b-beats[i]).sort((a,b)=>a-b);
  const beatLen = ivals[Math.floor(ivals.length/2)];

  // downbeat phase: which of the 4 beat positions carries the most bass/kick onsets
  const ph = [0,0,0,0];
  beats.forEach((b, i) => { const f = fOf(b); const v = Math.max(fL[f], fL[f-1]||0, fL[f+1]||0) + 0.3*envMax[f]; ph[i%4] += v; });
  const downPhase = ph.indexOf(Math.max(...ph));

  // ---- 5. place onsets on the rhythmic grid (16ths + triplets, in 12ths of a beat) ----
  onProgress(0.92, 'Mapping rhythm…'); await yieldUI();
  const prep = o => {
    const i = locateBeat(beats, o.t), L = beats[i+1]-beats[i], fr = (o.t-beats[i])/L;
    o._i = i; o._fr = fr;
    o._d16 = Math.abs(fr - Math.round(fr*4)/4)*L;
    o._j3 = Math.round(fr*3); o._d3 = Math.abs(fr - o._j3/3)*L;
  };
  // triplet / swing feel: a meaningful share of onsets sit on 1/3-beat positions, away from 16ths
  let tripHits = 0;
  for(const o of onsets){ prep(o); if(o._j3%3 !== 0 && o._d3 < 0.02 && o._d16 > 0.035) tripHits++; }
  const tripletFeel = onsets.length > 16 && tripHits/onsets.length > 0.12;
  const place = (o, snapTol) => {
    // triplet slot if the song swings, or if this onset is unmistakably a triplet
    const useT = o._j3%3 !== 0 && o._d3 < o._d16 && (tripletFeel || (o._d3 < 0.015 && o._d16 > 0.04));
    let bi = o._i, p12 = useT ? o._j3*4 : Math.round(o._fr*4)*3;
    if(p12 >= 12){ p12 -= 12; bi++; }
    const dist = useT ? o._d3 : o._d16;
    let level, t, key;
    if(dist > 0.06){ level = 8; t = o.t; key = 'r'+o.f; }
    else {
      level = p12===0 ? 1 : p12===6 ? 2 : (p12===4||p12===8) ? 3 : 4;
      // sit on the grid when it agrees with the audio; otherwise trust the audio
      const gridT = beats[bi] + (p12/12)*(beats[bi+1]-beats[bi]);
      t = Math.abs(gridT - o.t) <= snapTol ? gridT : o.t;
      key = bi*12 + p12;
    }
    const barPos = (((bi - downPhase) % 4) + 4) % 4;
    const w = level===1 ? (barPos===0 ? 1 : barPos===2 ? 0.85 : 0.75) : level===2 ? 0.5 : level===3 ? 0.42 : level===4 ? 0.3 : 0.2;
    return { t, rawT: o.t, beat: bi, p12, level, barPos, w, key };
  };
  // salience as mostly rank-based so a few huge hits (bass drops) don't flatten everything else
  const sSorted = onsets.map(o=>o.s).sort((a,b)=>a-b), p90 = pct(sSorted, 0.9) || 1;
  const rankIn = (arr, v) => { let lo=0, hi=arr.length; while(lo<hi){ const m=(lo+hi)>>1; if(arr[m]<v) lo=m+1; else hi=m; } return arr.length > 1 ? lo/(arr.length-1) : 1; };
  const evMap = new Map();
  for(const o of onsets){
    const g = place(o, 0.03);
    const ev = { ...g, s: o.s, sNorm: 0.7*rankIn(sSorted, o.s) + 0.3*Math.min(1.5, o.s/p90), band: o.band,
      bl: o.bl, bm: o.bm, bh: o.bh, pitch: o.tonal, sustain: o.sustain, vocal: false };
    const old = evMap.get(g.key);
    if(!old) evMap.set(g.key, ev);
    else {
      const keep = old.s >= ev.s ? old : ev, other = keep === old ? ev : old;
      if(keep.pitch == null) keep.pitch = other.pitch;
      keep.bl = Math.max(keep.bl, other.bl); keep.bm = Math.max(keep.bm, other.bm); keep.bh = Math.max(keep.bh, other.bh);
      evMap.set(g.key, keep);
    }
  }
  // sung notes join the event list: merged into the instrument onset they coincide with
  // (usually the consonant), otherwise added as their own event. Vocals are quantised harder.
  const inst = [...evMap.values()].sort((a,b)=>a.rawT-b.rawT);
  const salSorted = vocal.notes.map(n=>n.sal).sort((a,b)=>a-b);
  for(const vn of vocal.notes){
    const vs = 0.4 + 0.6*rankIn(salSorted, vn.sal);
    const vfields = { vocal: true, vsNorm: vs, vPitch: midiToLog2(vn.midi), vEnd: vn.end };
    let lo2 = 0, hi2 = inst.length; while(lo2<hi2){ const m=(lo2+hi2)>>1; if(inst[m].rawT < vn.t) lo2=m+1; else hi2=m; }
    let near: any = null;
    for(const j of [lo2-1, lo2]) if(inst[j] && Math.abs(inst[j].rawT - vn.t) < 0.045 && (!near || Math.abs(inst[j].rawT - vn.t) < Math.abs(near.rawT - vn.t))) near = inst[j];
    if(near && !near.vocal){ Object.assign(near, vfields); continue; }
    const o = { t: vn.t, f: fOf(vn.t) }; prep(o);
    const g = place(o, 0.07);
    const old = evMap.get(g.key);
    if(old){ if(!old.vocal) Object.assign(old, vfields); continue; }
    evMap.set(g.key, { ...g, s: 0, sNorm: vs*0.8, band: 1, bl: 0, bm: 0, bh: 0, pitch: null, sustain: 0, ...vfields });
  }
  const events = [...evMap.values()].sort((a,b)=>a.t-b.t);

  // ---- 6. loudness / section intensity (0..1) ----
  const rp = new Float64Array(nFrames+1); for(let i=0;i<nFrames;i++) rp[i+1]=rp[i]+rms[i];
  const IW = Math.round(1.5*fps), loud = new Float32Array(nFrames);
  for(let i=0;i<nFrames;i++){ const a=Math.max(0,i-IW), b=Math.min(nFrames,i+IW+1); loud[i] = Math.log((rp[b]-rp[a])/(b-a) + 1e-4); }
  const lLo = pct(loud, 0.05), lHi = pct(loud, 0.97);
  const intensity = Float32Array.from(loud, v => clamp((v - lLo)/((lHi - lLo) || 1), 0, 1));

  const pitches = events.map(e=>e.pitch).filter(p=>p != null);
  let seed = 0; for(let i=0;i<onsets.length;i+=7) seed = (seed*31 + Math.round(onsets[i].t*1000)) | 0;
  onProgress(1, 'Building charts…');
  // plain data only (typed arrays + objects) so it can be stored in IndexedDB; hydrate() adds the lookups
  return ({ version: ANALYSIS_VERSION, ml: !!vox, duration: buffer.duration, bpm: 60/beatLen, beat: beatLen, beats, downPhase, tripletFeel, events, seed,
    pitchLo: pct(pitches, 0.1), pitchHi: pct(pitches, 0.9),
    vocal: { score: vocal.score, notes: vocal.notes, voicedFrac: vocal.voicedFrac, wobFrac: vocal.wobFrac,
             lo: midiToLog2(vocal.lo), hi: midiToLog2(vocal.hi) },
    frames: { sr, H, N, n: nFrames, phrase: vocal.phrase, intensity, chroma, rms } }) as RawAnalysis;
}
export const ANALYSIS_VERSION = 2;
export function hydrate(raw: RawAnalysis): Analysis {
  const { sr, H, N, n, phrase, intensity, chroma } = raw.frames;
  const fOf = t => clamp(Math.round((t*sr - N*0.5) / H), 0, n-1);
  // chroma prefix sums → average pitch-class profile of any time span (for repeated sections)
  const cpS = new Float64Array((n+1)*12);
  for(let f=0; f<n; f++) for(let c=0;c<12;c++) cpS[(f+1)*12+c] = cpS[f*12+c] + chroma[f*12+c];
  const chromaOf = (t0, t1) => {
    const a = fOf(t0), b = Math.max(a+1, fOf(t1)); const v = new Float32Array(12); let n2 = 0;
    for(let c=0;c<12;c++){ v[c] = cpS[b*12+c] - cpS[a*12+c]; n2 += v[c]*v[c]; }
    n2 = Math.sqrt(n2) || 1; for(let c=0;c<12;c++) v[c] /= n2;
    return v;
  };
  return Object.assign(Object.create({
    vocalAt: t => phrase[fOf(t)] === 1,
    intensityAt: t => intensity[fOf(t)],
    chromaOf, fOf,
  }), raw);
}

