/**
 * Mixed-radix complex FFT (radices 2, 3, 4, 5) using the Stockham autosort
 * decimation-in-frequency scheme, so output comes out in natural order with no
 * bit-reversal pass. Built once per size; `forward`/`inverse` work in place on
 * separate real/imaginary arrays.
 */
export interface FFTPlan { n: number; forward(re: Float64Array, im: Float64Array): void; inverse(re: Float64Array, im: Float64Array): void }

export function planFFT(n: number): FFTPlan {
  const radices: number[] = [];
  let r = n;
  while(r % 4 === 0){ radices.push(4); r /= 4; }
  for(const p of [2, 3, 5]) while(r % p === 0){ radices.push(p); r /= p; }
  if(r !== 1) throw new Error(`FFT size ${n} must factor into 2, 3 and 5`);
  // per-stage twiddles: stage with length L (current sub-transform size) and radix p
  const stages: { p: number; L: number; m: number; s: number; wr: Float64Array; wi: Float64Array }[] = [];
  let L = n, s = 1;
  for(const p of radices){
    const m = L / p, wr = new Float64Array(m*p), wi = new Float64Array(m*p);
    for(let q=0;q<m;q++) for(let k=0;k<p;k++){ const a = -2*Math.PI*q*k/L; wr[q*p+k] = Math.cos(a); wi[q*p+k] = Math.sin(a); }
    stages.push({ p, L, m, s, wr, wi });
    L = m; s *= p;
  }
  const br = new Float64Array(n), bi = new Float64Array(n);
  const c3 = Math.cos(2*Math.PI/3), s3 = Math.sin(2*Math.PI/3);
  const c51 = Math.cos(2*Math.PI/5), s51 = Math.sin(2*Math.PI/5), c52 = Math.cos(4*Math.PI/5), s52 = Math.sin(4*Math.PI/5);

  function run(re: Float64Array, im: Float64Array, sign: number){
    let xr: Float64Array = re, xi: Float64Array = im, yr: Float64Array = br, yi: Float64Array = bi;
    for(const st of stages){
      const { p, m, s, wr, wi } = st;
      const ms = m*s;
      for(let q=0;q<m;q++){
        const tw = q*p;
        for(let t=0;t<s;t++){
          const i0 = t + s*q, o0 = t + s*p*q;
          if(p === 4){
            const a0r=xr[i0], a0i=xi[i0], a1r=xr[i0+ms], a1i=xi[i0+ms], a2r=xr[i0+2*ms], a2i=xi[i0+2*ms], a3r=xr[i0+3*ms], a3i=xi[i0+3*ms];
            const t0r=a0r+a2r, t0i=a0i+a2i, t1r=a0r-a2r, t1i=a0i-a2i, t2r=a1r+a3r, t2i=a1i+a3i;
            // -i*sign*(a1-a3)
            const dr=a1r-a3r, di=a1i-a3i, t3r= sign*di, t3i=-sign*dr;
            let b0r=t0r+t2r, b0i=t0i+t2i, b1r=t1r+t3r, b1i=t1i+t3i, b2r=t0r-t2r, b2i=t0i-t2i, b3r=t1r-t3r, b3i=t1i-t3i;
            let w1r=wr[tw+1], w1i=sign*wi[tw+1], w2r=wr[tw+2], w2i=sign*wi[tw+2], w3r=wr[tw+3], w3i=sign*wi[tw+3];
            yr[o0]=b0r; yi[o0]=b0i;
            yr[o0+s]=b1r*w1r-b1i*w1i; yi[o0+s]=b1r*w1i+b1i*w1r;
            yr[o0+2*s]=b2r*w2r-b2i*w2i; yi[o0+2*s]=b2r*w2i+b2i*w2r;
            yr[o0+3*s]=b3r*w3r-b3i*w3i; yi[o0+3*s]=b3r*w3i+b3i*w3r;
          } else if(p === 2){
            const a0r=xr[i0], a0i=xi[i0], a1r=xr[i0+ms], a1i=xi[i0+ms];
            const b1r=a0r-a1r, b1i=a0i-a1i, w1r=wr[tw+1], w1i=sign*wi[tw+1];
            yr[o0]=a0r+a1r; yi[o0]=a0i+a1i;
            yr[o0+s]=b1r*w1r-b1i*w1i; yi[o0+s]=b1r*w1i+b1i*w1r;
          } else if(p === 3){
            const a0r=xr[i0], a0i=xi[i0], a1r=xr[i0+ms], a1i=xi[i0+ms], a2r=xr[i0+2*ms], a2i=xi[i0+2*ms];
            const sr=a1r+a2r, si=a1i+a2i, dr=a1r-a2r, di=a1i-a2i;
            const mr=a0r+c3*sr, mi=a0i+c3*si, k=-sign*s3;   // e^{-i2π/3} for forward
            const b1r=mr - k*di, b1i=mi + k*dr, b2r=mr + k*di, b2i=mi - k*dr;
            const w1r=wr[tw+1], w1i=sign*wi[tw+1], w2r=wr[tw+2], w2i=sign*wi[tw+2];
            yr[o0]=a0r+sr; yi[o0]=a0i+si;
            yr[o0+s]=b1r*w1r-b1i*w1i; yi[o0+s]=b1r*w1i+b1i*w1r;
            yr[o0+2*s]=b2r*w2r-b2i*w2i; yi[o0+2*s]=b2r*w2i+b2i*w2r;
          } else { // p === 5
            const a0r=xr[i0], a0i=xi[i0], a1r=xr[i0+ms], a1i=xi[i0+ms], a2r=xr[i0+2*ms], a2i=xi[i0+2*ms],
                  a3r=xr[i0+3*ms], a3i=xi[i0+3*ms], a4r=xr[i0+4*ms], a4i=xi[i0+4*ms];
            const s14r=a1r+a4r, s14i=a1i+a4i, d14r=a1r-a4r, d14i=a1i-a4i, s23r=a2r+a3r, s23i=a2i+a3i, d23r=a2r-a3r, d23i=a2i-a3i;
            const m1r=a0r+c51*s14r+c52*s23r, m1i=a0i+c51*s14i+c52*s23i, m2r=a0r+c52*s14r+c51*s23r, m2i=a0i+c52*s14i+c51*s23i;
            const k1=-sign*s51, k2=-sign*s52;
            const n1r=-(k1*d14i + k2*d23i), n1i=k1*d14r + k2*d23r;     // i*(k1*d14 + k2*d23)
            const n2r=-(k2*d14i - k1*d23i), n2i=k2*d14r - k1*d23r;     // i*(k2*d14 - k1*d23)
            const b = [m1r+n1r, m1i+n1i, m2r+n2r, m2i+n2i, m2r-n2r, m2i-n2i, m1r-n1r, m1i-n1i];
            yr[o0]=a0r+s14r+s23r; yi[o0]=a0i+s14i+s23i;
            for(let kk=1;kk<5;kk++){
              const vr=b[2*kk-2], vi=b[2*kk-1], w_r=wr[tw+kk], w_i=sign*wi[tw+kk];
              yr[o0+kk*s]=vr*w_r-vi*w_i; yi[o0+kk*s]=vr*w_i+vi*w_r;
            }
          }
        }
      }
      const tr = xr, ti = xi; xr = yr; xi = yi; yr = tr; yi = ti;
    }
    if(xr !== re){ re.set(xr); im.set(xi); }
  }
  return {
    n,
    forward(re, im){ run(re, im, 1); },
    inverse(re, im){ run(re, im, -1); const k = 1/n; for(let i=0;i<n;i++){ re[i] *= k; im[i] *= k; } },
  };
}
