export const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector(s) as T;
export const $$ = <T extends HTMLElement = HTMLElement>(s: string) => [...document.querySelectorAll(s)] as T[];
export const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
export const clone = <T>(o: T): T => JSON.parse(JSON.stringify(o));
/** Let the event loop breathe (MessageChannel isn't throttled in background tabs like timers are). */
export const yieldUI = () => new Promise<void>(r => { const c = new MessageChannel(); c.port1.onmessage = () => r(); c.port2.postMessage(0); });
export function pct(arr: ArrayLike<number>, q: number){ const s = Float32Array.from(arr).sort(); return s.length ? s[clamp(Math.floor(q*(s.length-1)), 0, s.length-1)] : 0; }
/** Index of the last beat at or before t. */
export function locateBeat(beats: number[], t: number){
  let lo = 0, hi = beats.length - 2;
  if(t <= beats[0]) return 0;
  while(lo < hi){ const m = (lo + hi + 1) >> 1; if(beats[m] <= t) lo = m; else hi = m - 1; }
  return lo;
}
export function mulberry32(a: number){ return () => { a|=0; a=a+0x6D2B79F5|0; let t=Math.imul(a^a>>>15,1|a); t=t+Math.imul(t^t>>>7,61|t)^t; return ((t^t>>>14)>>>0)/4294967296; }; }
export function quantile(sorted: number[], q: number){ if(!sorted.length) return Infinity; return sorted[clamp(Math.floor(q*(sorted.length-1)), 0, sorted.length-1)]; }
export const median = (a: number[]) => { const s = [...a].sort((x,y)=>x-y); return s.length ? (s.length % 2 ? s[(s.length-1)/2] : (s[s.length/2-1] + s[s.length/2])/2) : 0; };
export const fmtTime = (s: number) => `${Math.floor(s/60)}:${String(Math.floor(s%60)).padStart(2,'0')}`;
export const fmtTimeD = (s: number) => `${Math.floor(s/60)}:${(s%60).toFixed(1).padStart(4,'0')}`;
export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
