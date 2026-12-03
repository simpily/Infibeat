// Practice & analysis timeline: waveform, beats, onsets, sung notes and the chart, with start/loop markers.
import { $, clamp, fmtTime, fmtTimeD, locateBeat } from '../core/util';
import { song, practice, selDiff, current } from './state';
import { laneColor } from '../game/game';
import { renderPractice } from './select';

const anCv = $<HTMLCanvasElement>('#anCv'), ax = anCv.getContext('2d')!;
let view: any = null, hoverT: number | null = null;
export function resetView(){ view = null; }
const BAND_COLOR = ['#ff4d8d', '#4dd2ff', '#ffcf4d'];
function tlLayout(){
  const W = anCv.clientWidth, Hh = anCv.clientHeight;
  return { W, Hh, gx: 54, ruler: [0, 16], wave: [18, 76], ev: [80, 120], voc: [124, 184], chart: [188, 248], mini: [254, 268] };
}
export function drawTimeline(){
  if(!song || current !== 'select' || !$<HTMLDetailsElement>('#tools').open) return;
  const L = tlLayout(); if(!L.W) return;
  const d = Math.min(2, window.devicePixelRatio || 1);
  if(anCv.width !== Math.round(L.W*d) || anCv.height !== Math.round(L.Hh*d)){ anCv.width = Math.round(L.W*d); anCv.height = Math.round(L.Hh*d); }
  const an = song!.an, dur = an.duration;
  const S = song;
  if(!view) view = { t0: 0, span: Math.min(dur, 24) };
  view.span = clamp(view.span, 2, dur); view.t0 = clamp(view.t0, 0, Math.max(0, dur - view.span));
  const { W, gx } = L, pw = W - gx;
  const X = t => gx + (t - view.t0) / view.span * pw;
  const t0 = view.t0, t1 = view.t0 + view.span;
  ax.setTransform(d,0,0,d,0,0); ax.clearRect(0,0,W,L.Hh);
  ax.font = '600 11px Outfit, system-ui, sans-serif'; ax.textBaseline = 'middle';

  // row labels + backgrounds
  const rows: [string, number[]][] = [['Audio', L.wave], ['Onsets', L.ev], ['Vocals', L.voc], ['Chart', L.chart]];
  for(const [name, [a, b]] of rows){
    ax.fillStyle = '#ffffff05'; ax.fillRect(gx, a, pw, b-a);
    ax.fillStyle = '#ffffff66'; ax.textAlign = 'left'; ax.fillText(name, 6, (a+b)/2);
  }
  ax.save(); ax.beginPath(); ax.rect(gx, 0, pw, L.mini[0]-2); ax.clip();

  // practice region
  const P = practice;
  if(P.start > 0 || P.loopEnd != null){
    const xa = X(P.start), xb = P.loopEnd != null ? X(P.loopEnd) : W;
    ax.fillStyle = P.loopEnd != null ? '#5ef0a014' : '#5ef0a00a'; ax.fillRect(xa, L.wave[0], xb-xa, L.chart[1]-L.wave[0]);
  }

  // beat grid
  const bi0 = Math.max(0, locateBeat(an.beats, t0));
  const pxPerBeat = an.beat / view.span * pw;
  for(let i=bi0; i<an.beats.length && an.beats[i] <= t1; i++){
    const down = (i % 4) === an.downPhase;
    if(!down && pxPerBeat < 6) continue;
    const x = Math.round(X(an.beats[i])) + 0.5;
    ax.fillStyle = down ? '#ffffff38' : '#ffffff14';
    ax.fillRect(x, L.wave[0], 1, L.chart[1]-L.wave[0]);
  }
  // ruler
  const step = [0.5,1,2,5,10,15,30,60].find(s => s/view.span*pw > 60) || 120;
  ax.fillStyle = '#ffffff88'; ax.textAlign = 'left';
  for(let s = Math.ceil(t0/step)*step; s <= t1; s += step){ const x = X(s); ax.fillRect(x, 10, 1, 6); ax.fillText(fmtTime(s) + (step < 1 && s%1 ? '.5' : ''), x+3, 7); }

  // waveform (frame rms) + intensity
  const fr = an.frames, fps = fr.sr / fr.H;
  const [wa, wb] = L.wave, wm = (wa+wb)/2, wh = (wb-wa)/2 - 2;
  let rmax = 0; for(let i=0;i<fr.n;i++) if(fr.rms[i] > rmax) rmax = fr.rms[i];
  ax.fillStyle = '#b388ff66';
  for(let x = gx; x < W; x++){
    const ta = t0 + (x-gx)/pw*view.span, tb = ta + view.span/pw;
    const fa = an.fOf(ta), fb = Math.max(fa, an.fOf(tb));
    let m = 0; for(let f=fa; f<=fb; f++) if(fr.rms[f] > m) m = fr.rms[f];
    const h = Math.sqrt(m / (rmax || 1)) * wh;
    ax.fillRect(x, wm - h, 1, 2*h);
  }
  ax.strokeStyle = '#ffcf4dcc'; ax.lineWidth = 1.5; ax.beginPath();
  for(let x = gx; x < W; x += 2){ const t = t0 + (x-gx)/pw*view.span; const y = wb - 2 - an.intensityAt(t)*(wb-wa-4); x===gx ? ax.moveTo(x,y) : ax.lineTo(x,y); }
  ax.stroke();

  // onsets: height = strength, colour = dominant band, violet = sung
  const [ea, eb] = L.ev;
  for(const e of an.events){
    if(e.t < t0 - 0.1) continue; if(e.t > t1) break;
    const x = X(e.t), h = Math.max(3, Math.min(1, e.sNorm) * (eb-ea-4));
    ax.fillStyle = e.vocal && !e.s ? '#b388ff' : BAND_COLOR[e.band] || '#fff';
    ax.globalAlpha = e.level >= 8 ? 0.55 : 1;
    ax.fillRect(x-1, eb-2-h, pxPerBeat > 40 ? 3 : 2, h);
  }
  ax.globalAlpha = 1;

  // vocal piano roll
  const [va, vb] = L.voc, vn = an.vocal.notes;
  if(vn.length){
    let lo = Infinity, hi = -Infinity; for(const n of vn){ lo = Math.min(lo, n.midi); hi = Math.max(hi, n.midi); }
    lo -= 1; hi += 1; const Y = m => vb - 3 - (m - lo)/(hi - lo || 1)*(vb - va - 6);
    for(const n of vn){
      if(n.end < t0) continue; if(n.t > t1) break;
      const xa = X(n.t), xb = Math.max(xa + 2, X(n.end));
      ax.fillStyle = an.vocal.score >= 0.3 ? '#b388ff' : '#b388ff55';
      ax.fillRect(xa, Y(n.midi) - 2, xb - xa, 4);
    }
  } else { ax.fillStyle = '#ffffff44'; ax.textAlign = 'left'; ax.fillText('no sung notes detected', gx + 8, (va+vb)/2); }

  // chart for the selected difficulty
  const [ca, cb] = L.chart, lh = (cb - ca)/4;
  const notes = S.charts[selDiff].notes;
  for(const n of notes){
    const end = n.end || n.t;
    if(end < t0 - 0.1) continue; if(n.t > t1) break;
    const y = ca + n.lane*lh, x = X(n.t);
    ax.fillStyle = laneColor(n.lane);
    if(n.end){ ax.globalAlpha = 0.5; ax.fillRect(x, y + lh*0.3, X(n.end) - x, lh*0.4); ax.globalAlpha = 1; }
    ax.fillRect(x - 1.5, y + 2, 3, lh - 4);
  }

  // practice markers
  const mark = (t, col, label) => { const x = X(t); ax.fillStyle = col; ax.fillRect(x-1, L.wave[0], 2, L.chart[1]-L.wave[0]); ax.textAlign='left'; ax.fillText(label, x+4, L.wave[0]+8); };
  if(P.start > 0) mark(P.start, '#5ef0a0', 'start');
  if(P.loopEnd != null) mark(P.loopEnd, '#5ef0a0', 'loop end');
  if(hoverT != null && hoverT >= t0 && hoverT <= t1){
    const x = X(hoverT); ax.fillStyle = '#ffffffaa'; ax.fillRect(x, L.wave[0], 1, L.chart[1]-L.wave[0]);
    ax.fillStyle = '#fff'; ax.textAlign = x > W - 60 ? 'right' : 'left'; ax.fillText(fmtTimeD(hoverT), x + (x > W-60 ? -4 : 4), L.chart[1] - 6);
  }
  ax.restore();

  // minimap: whole song intensity + current window
  const [ma, mb] = L.mini;
  ax.fillStyle = '#ffffff08'; ax.fillRect(gx, ma, pw, mb-ma);
  ax.fillStyle = '#ffcf4d55';
  for(let x = gx; x < W; x += 2){ const v = an.intensityAt((x-gx)/pw*dur); ax.fillRect(x, mb - v*(mb-ma), 2, v*(mb-ma)); }
  if(P.start > 0){ ax.fillStyle = '#5ef0a0'; ax.fillRect(gx + P.start/dur*pw - 1, ma, 2, mb-ma); }
  ax.strokeStyle = '#ffffffcc'; ax.lineWidth = 1;
  ax.strokeRect(gx + t0/dur*pw + 0.5, ma + 0.5, Math.max(3, view.span/dur*pw) - 1, mb-ma-1);
  ax.fillStyle = '#ffffff66'; ax.textAlign = 'left'; ax.fillText('Song', 6, (ma+mb)/2);
}
function tlTimeAt(clientX){
  const r = anCv.getBoundingClientRect(), L = tlLayout();
  return view.t0 + (clientX - r.left - L.gx) / (L.W - L.gx) * view.span;
}
const snapBeat = t => { const b = song!.an.beats; const i = locateBeat(b, t); const c = [b[i], b[i+1]].filter(x => x != null); return c.reduce((p, x) => Math.abs(x-t) < Math.abs(p-t) ? x : p, c[0]); };
anCv.addEventListener('wheel', e => {
  if(!view) return; e.preventDefault();
  const r = anCv.getBoundingClientRect(), L = tlLayout();
  if(Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.shiftKey){ view.t0 += (e.deltaX || e.deltaY) / (L.W - L.gx) * view.span; }
  else {
    const tm = tlTimeAt(e.clientX), k = Math.exp(e.deltaY * 0.0025);
    const ns = clamp(view.span * k, 2, song!.an.duration);
    view.t0 = tm - (tm - view.t0) * ns / view.span; view.span = ns;
  }
  drawTimeline();
}, { passive: false });
let tlDrag: any = null;
anCv.addEventListener('pointerdown', e => {
  if(!view) return;
  const r = anCv.getBoundingClientRect(), L = tlLayout(), y = e.clientY - r.top;
  anCv.setPointerCapture(e.pointerId);
  tlDrag = { x: e.clientX, t0: view.t0, moved: false, mini: y >= L.mini[0] - 2, shift: e.shiftKey };
  if(tlDrag.mini) moveMini(e.clientX);
});
function moveMini(clientX){
  const r = anCv.getBoundingClientRect(), L = tlLayout();
  const t = (clientX - r.left - L.gx) / (L.W - L.gx) * song!.an.duration;
  view.t0 = t - view.span/2; drawTimeline();
}
anCv.addEventListener('pointermove', e => {
  if(!view) return;
  if(tlDrag){
    if(tlDrag.mini){ moveMini(e.clientX); return; }
    const dx = e.clientX - tlDrag.x;
    if(Math.abs(dx) > 4) tlDrag.moved = true;
    if(tlDrag.moved){ const L = tlLayout(); view.t0 = tlDrag.t0 - dx / (L.W - L.gx) * view.span; }
  }
  hoverT = tlTimeAt(e.clientX); drawTimeline();
});
anCv.addEventListener('pointerleave', () => { hoverT = null; drawTimeline(); });
anCv.addEventListener('pointerup', e => {
  const d = tlDrag; tlDrag = null;
  if(!d || d.moved || d.mini) return;
  const L = tlLayout(); if(e.clientX - anCv.getBoundingClientRect().left < L.gx) return;
  const t = clamp(snapBeat(clamp(tlTimeAt(e.clientX), 0, song!.an.duration)), 0, song!.an.duration - 2);
  let msg = '';
  if(d.shift || e.shiftKey){
    if(t > practice.start + 1) practice.loopEnd = t;
    else msg = 'A loop has to end at least a second after the start point.';
  } else {
    practice.start = t < 0.3 ? 0 : t;
    if(practice.loopEnd != null && practice.loopEnd < practice.start + 1) practice.loopEnd = null;
  }
  renderPractice();
  if(msg) $('#pracNote').textContent = msg;
});
window.addEventListener('resize', () => { if(current === 'select') drawTimeline(); });
