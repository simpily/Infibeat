import { planFFT } from './fftAny';

/**
 * MDX-Net pre/post-processing (the model family behind UVR's vocal models).
 * The network sees a stereo complex spectrogram — channels [L.re, L.im, R.re, R.im],
 * `dimF` frequency bins × `dimT` frames — and returns the spectrogram of the separated
 * stem in the same layout. This mirrors torch.stft/istft with center=True, reflect
 * padding and a periodic Hann window, which is what these models were trained on.
 */
export interface MdxConfig { nFft: number; hop: number; dimF: number; dimT: number; overlap: number }
export type ModelRun = (spec: Float32Array) => Promise<Float32Array>;

export async function demix(L: Float32Array, R: Float32Array, cfg: MdxConfig, run: ModelRun,
                            onProgress?: (p: number) => void): Promise<[Float32Array, Float32Array]>{
  const { nFft, hop, dimF, dimT } = cfg;
  const trim = nFft / 2, chunk = hop * (dimT - 1), gen = chunk - 2*trim;
  const nSample = L.length;
  const pad = gen + trim - (nSample % gen);
  const total = trim + nSample + pad;
  const mixL = new Float32Array(total), mixR = new Float32Array(total);
  mixL.set(L, trim); mixR.set(R, trim);
  const step = Math.max(1, Math.floor((1 - cfg.overlap) * chunk));
  const outL = new Float32Array(total), outR = new Float32Array(total), div = new Float32Array(total);
  const fft = planFFT(nFft);
  const win = new Float64Array(nFft); for(let i=0;i<nFft;i++) win[i] = 0.5 - 0.5*Math.cos(2*Math.PI*i/nFft);   // periodic Hann
  const nBins = nFft/2 + 1, plane = dimF * dimT;
  const spec = new Float32Array(4 * plane);
  const re = new Float64Array(nFft), im = new Float64Array(nFft);
  const padded = new Float64Array(chunk + nFft), padR = new Float64Array(chunk + nFft);
  const olaL = new Float64Array(chunk + nFft), olaR = new Float64Array(chunk + nFft), wsum = new Float64Array(chunk + nFft);
  const starts: number[] = []; for(let i=0; i<total; i+=step) starts.push(i);

  for(let ci=0; ci<starts.length; ci++){
    const start = starts[ci], end = Math.min(start + chunk, total), actual = end - start;
    // reflect-pad the chunk by nFft/2 on both sides (torch center=True)
    const at = (src: Float32Array, i: number) => (i >= 0 && i < chunk && start + i < total) ? src[start + i] : 0;
    const refl = (i: number) => i < 0 ? -i : i >= chunk ? 2*(chunk-1) - i : i;
    for(let i=0;i<chunk + nFft;i++){ const j = refl(i - trim); padded[i] = at(mixL, j); padR[i] = at(mixR, j); }
    // STFT: L and R packed into one complex FFT (L real, R imaginary)
    spec.fill(0);
    for(let f=0; f<dimT; f++){
      const o = f*hop;
      for(let i=0;i<nFft;i++){ re[i] = padded[o+i]*win[i]; im[i] = padR[o+i]*win[i]; }
      fft.forward(re, im);
      for(let k=3; k<dimF; k++){                     // the lowest 3 bins are zeroed, as in UVR
        const kr = (nFft - k) % nFft;
        const xr = re[k], xi = im[k], yr = re[kr], yi = -im[kr];   // conj(X[n-k])
        const lr = (xr + yr)/2, li = (xi + yi)/2;                  // L = (X + conj X')/2
        const rr = (xi - yi)/2, ri = -(xr - yr)/2;                 // R = (X - conj X')/(2i)
        const idx = k*dimT + f;
        spec[idx] = lr; spec[plane + idx] = li; spec[2*plane + idx] = rr; spec[3*plane + idx] = ri;
      }
    }
    const pred = await run(spec);
    // inverse STFT with overlap-add and window-power normalisation
    olaL.fill(0); olaR.fill(0); wsum.fill(0);
    for(let f=0; f<dimT; f++){
      re.fill(0); im.fill(0);
      for(let k=0; k<dimF && k<nBins; k++){
        const idx = k*dimT + f;
        const lr = pred[idx], li = pred[plane + idx], rr = pred[2*plane + idx], ri = pred[3*plane + idx];
        // Z = L + iR, with Hermitian halves for both so z = l + i r
        re[k] = lr - ri; im[k] = li + rr;
        if(k > 0){ const kr = nFft - k; re[kr] = lr + ri; im[kr] = -li + rr; }
      }
      fft.inverse(re, im);
      const o = f*hop;
      for(let i=0;i<nFft;i++){ const w = win[i]; olaL[o+i] += re[i]*w; olaR[o+i] += im[i]*w; wsum[o+i] += w*w; }
    }
    // crossfade overlapping chunks with a Hann window (np.hanning: symmetric)
    for(let i=0;i<actual;i++){
      const w = cfg.overlap > 0 ? 0.5 - 0.5*Math.cos(2*Math.PI*i/Math.max(1, actual-1)) : 1;
      const j = i + trim, ws = wsum[j] > 1e-11 ? wsum[j] : 1;
      outL[start+i] += (olaL[j]/ws)*w; outR[start+i] += (olaR[j]/ws)*w; div[start+i] += w;
    }
    onProgress?.((ci+1)/starts.length);
  }
  const vL = new Float32Array(nSample), vR = new Float32Array(nSample);
  for(let i=0;i<nSample;i++){ const j = i + trim, d = div[j] > 1e-8 ? div[j] : 1; vL[i] = outL[j]/d; vR[i] = outR[j]/d; }
  return [vL, vR];
}
