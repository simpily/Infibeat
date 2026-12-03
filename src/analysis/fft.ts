/** In-place radix-2 complex FFT for power-of-two sizes. */
export function makeFFT(n: number){
  const levels = Math.log2(n) | 0;
  const cos = new Float32Array(n/2), sin = new Float32Array(n/2);
  for(let i=0;i<n/2;i++){ cos[i]=Math.cos(2*Math.PI*i/n); sin[i]=Math.sin(2*Math.PI*i/n); }
  const rev = new Uint32Array(n);
  for(let i=0;i<n;i++){ let r=0; for(let b=0;b<levels;b++) r=(r<<1)|((i>>>b)&1); rev[i]=r; }
  return (re, im) => {
    for(let i=0;i<n;i++){ const j=rev[i]; if(j>i){ let t=re[i];re[i]=re[j];re[j]=t; t=im[i];im[i]=im[j];im[j]=t; } }
    for(let size=2; size<=n; size<<=1){
      const half=size>>1, step=n/size;
      for(let i=0;i<n;i+=size){
        for(let j=i,k=0;j<i+half;j++,k+=step){
          const l=j+half, c=cos[k], s=sin[k];
          const tre = re[l]*c + im[l]*s, tim = im[l]*c - re[l]*s;
          re[l]=re[j]-tre; im[l]=im[j]-tim; re[j]+=tre; im[j]+=tim;
        }
      }
    }
  };
}
// yield to the UI between chunks of work (MessageChannel isn't throttled like setTimeout in background tabs)
