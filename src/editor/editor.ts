// Chart editor: a vertical timeline like the playfield (time runs upward), snapped to the song's
// detected beat grid. Edits are saved as the song's "Custom" difficulty.
import { $, clamp, fmtTime, locateBeat } from '../core/util';
import { settings, laneForCode } from '../core/settings';
import { audioCtx, musicGain, ensureAudio, ctxTimeAt, playHitSound } from '../core/audio';
import { chartStats, type ChartNote } from '../chart/generate';
import { Lib } from '../data/library';
import { song, selDiff, setSelDiff, practice, show, onShow, diffInfo } from '../ui/state';
import { renderSelect } from '../ui/select';
import { startGame, laneColor } from '../game/game';

type Note = ChartNote;
interface Drag {
  kind: 'move' | 'hold' | 'scrub' | 'overview';
  note?: Note; t0?: number; lane0?: number; y0: number; x0: number; snapshot: Note[]; moved: boolean;
  group?: { n: Note; t: number; lane: number; end?: number }[];
}

const cvs = $<HTMLCanvasElement>('#edCv'), g = cvs.getContext('2d')!;
const E = {
  base: 'normal', notes: [] as Note[], dirty: false,
  t: 0, pps: 260, snap: 4, rate: 1,
  playing: false, src: null as AudioBufferSourceNode | null, playCtx0: 0, playT0: 0, lastTick: 0,
  undo: [] as Note[][], redo: [] as Note[][], sel: new Set<Note>(), clip: [] as Note[],
  drag: null as Drag | null, hover: null as { lane: number; t: number } | null,
  saved: null as { selDiff: string; start: number; loopEnd: number | null; speed: number } | null,
  discardArmed: 0,
};
const cloneNotes = (a: Note[]) => a.map(n => ({ ...n }));

/* ---------- time grid ---------- */
const beats = () => song!.an.beats;
const dur = () => song!.an.duration;
function snapTime(t: number, div = E.snap){
  if(!div) return clamp(Math.round(t*1000)/1000, 0, dur());
  const b = beats(), i = locateBeat(b, t), L = b[i+1] - b[i];
  const r = Math.round((t - b[i]) / L * div) / div;
  return clamp(b[i] + r*L, 0, dur());
}
function stepTime(t: number, dir: number){
  const b = beats(), i = locateBeat(b, t), L = b[i+1] - b[i], div = E.snap || 4;
  let c = snapTime(t + dir * L/div, div);
  if(Math.abs(c - t) < 1e-4) c = snapTime(t + dir * 1.5 * L/div, div);
  return clamp(c, 0, dur());
}

/* ---------- layout ---------- */
function L(){
  const W = cvs.clientWidth, H = cvs.clientHeight;
  const lw = clamp(W*0.085, 54, 86), fw = lw*4;
  const x0 = Math.round((W - fw)/2), playY = Math.round(H*0.78);
  return { W, H, lw, fw, x0, playY, waveX: x0 - 130, ovX: W - 52, ovW: 36 };
}
const yOf = (t: number) => { const { playY } = L(); return playY - (t - E.t)*E.pps; };
const tOf = (y: number) => { const { playY } = L(); return E.t + (playY - y)/E.pps; };
const laneAt = (x: number) => { const { x0, lw } = L(); const l = Math.floor((x - x0)/lw); return l >= 0 && l < 4 ? l : -1; };

/* ---------- editing ---------- */
function snapshot(){ E.undo.push(cloneNotes(E.notes)); if(E.undo.length > 200) E.undo.shift(); E.redo = []; }
function commit(){ normalize(); E.dirty = true; updateInfo(); draw(); }
/** Keep the chart playable: sorted, no duplicates, holds end before the next note in their lane. */
function normalize(){
  E.notes.sort((a, b) => a.t - b.t || a.lane - b.lane);
  const out: Note[] = [], last: (Note | null)[] = [null, null, null, null];
  for(const n of E.notes){
    const p = last[n.lane];
    if(p && Math.abs(p.t - n.t) < 0.01){ if(E.sel.has(n)) E.sel.add(p); continue; }   // duplicate
    if(p && p.end != null && p.end > n.t - 0.06){ p.end = n.t - 0.06; if(p.end - p.t < 0.08) delete p.end; }
    out.push(n); last[n.lane] = n;
  }
  E.notes = out;
  for(const s of [...E.sel]) if(!out.includes(s)) E.sel.delete(s);
}
function noteAt(x: number, y: number){
  const lane = laneAt(x); if(lane < 0) return null;
  let best: { n: Note; part: 'head' | 'tail' | 'body' } | null = null, bd = 1e9;
  for(const n of E.notes){
    if(n.lane !== lane) continue;
    const hy = yOf(n.t);
    if(Math.abs(y - hy) <= 10 && Math.abs(y - hy) < bd){ bd = Math.abs(y - hy); best = { n, part: 'head' }; }
    if(n.end != null){
      const ey = yOf(n.end);
      if(Math.abs(y - ey) <= 8 && Math.abs(y - ey) < bd){ bd = Math.abs(y - ey); best = { n, part: 'tail' }; }
      else if(y < hy - 10 && y > ey && !best) best = { n, part: 'body' };
    }
  }
  return best;
}
function deleteSel(){
  if(!E.sel.size) return;
  snapshot();
  E.notes = E.notes.filter(n => !E.sel.has(n)); E.sel.clear();
  commit();
}
function undo(){ if(!E.undo.length) return; E.redo.push(cloneNotes(E.notes)); E.notes = E.undo.pop()!; E.sel.clear(); E.dirty = true; updateInfo(); draw(); }
function redo(){ if(!E.redo.length) return; E.undo.push(cloneNotes(E.notes)); E.notes = E.redo.pop()!; E.sel.clear(); E.dirty = true; updateInfo(); draw(); }
function addNote(lane: number, t: number){
  const ex = E.notes.find(n => n.lane === lane && Math.abs(n.t - t) < 0.01);
  if(ex) return ex;
  const n: Note = { t, lane }; E.notes.push(n); return n;
}
function copySel(){
  const s = [...E.sel].sort((a, b) => a.t - b.t);
  if(!s.length) return;
  const t0 = s[0].t;
  E.clip = s.map(n => ({ t: n.t - t0, lane: n.lane, ...(n.end != null ? { end: n.end - t0 } : {}) }));
}
function paste(){
  if(!E.clip.length) return;
  snapshot();
  const at = snapTime(E.t);
  E.sel.clear();
  for(const c of E.clip){
    const n: Note = { t: snapTime(at + c.t, 0) , lane: c.lane };
    if(c.end != null) n.end = at + c.end;
    if(n.t <= dur()){ E.notes.push(n); E.sel.add(n); }
  }
  commit();
}

/* ---------- playback ---------- */
function playT(perf = performance.now()){
  return E.playT0 + (ctxTimeAt(perf) - settings.offset/1000 - E.playCtx0) * E.rate;
}
function play(){
  ensureAudio();
  stop();
  const src = audioCtx.createBufferSource();
  src.buffer = song!.buffer; src.playbackRate.value = E.rate; src.connect(musicGain);
  const at = audioCtx.currentTime + 0.05;
  src.start(at, clamp(E.t, 0, dur() - 0.05));
  src.onended = () => { if(E.src === src){ E.playing = false; E.src = null; updateButtons(); } };
  E.src = src; E.playing = true; E.playCtx0 = at; E.playT0 = E.t; E.lastTick = E.t;
  updateButtons();
  requestAnimationFrame(tick);
}
function stop(){
  if(E.src){ try{ E.src.stop(); }catch(e){} try{ E.src.disconnect(); }catch(e){} }
  E.src = null; E.playing = false; updateButtons();
}
function tick(){
  if(!E.playing) return;
  const t = playT();
  if(t >= E.playT0){
    // hit sounds for notes crossing the playhead
    for(const n of E.notes) if(n.t > E.lastTick && n.t <= t){ playHitSound(); break; }
    E.lastTick = t; E.t = Math.min(t, dur());
  }
  draw();
  requestAnimationFrame(tick);
}

/* ---------- drawing ---------- */
function draw(){
  if(!song) return;
  const d = Math.min(2, window.devicePixelRatio || 1);
  const { W, H, lw, fw, x0, playY, waveX, ovX, ovW } = L();
  if(cvs.width !== Math.round(W*d) || cvs.height !== Math.round(H*d)){ cvs.width = Math.round(W*d); cvs.height = Math.round(H*d); }
  g.setTransform(d,0,0,d,0,0);
  g.clearRect(0,0,W,H);
  const an = song.an, tTop = tOf(0), tBot = tOf(H);
  g.font = '600 11px Outfit, system-ui, sans-serif'; g.textBaseline = 'middle';

  // field + waveform
  g.fillStyle = '#0d0d1a'; g.fillRect(x0, 0, fw, H);
  const fr = an.frames; let rmax = 0; for(let i=0;i<fr.n;i++) if(fr.rms[i] > rmax) rmax = fr.rms[i];
  g.fillStyle = '#b388ff40';
  for(let y=0; y<H; y+=2){
    const t = tOf(y); if(t < 0 || t > dur()) continue;
    const w = Math.sqrt(fr.rms[an.fOf(t)] / (rmax || 1)) * 110;
    g.fillRect(x0 - 12 - w, y, w, 2);
  }
  // grid: downbeats, beats, snap subdivisions
  const b = an.beats, div = E.snap || 4;
  const subCol: Record<number,string> = { 2: '#ff6b6b33', 3: '#c77dff33', 4: '#4dd2ff2a', 6: '#c77dff26', 8: '#ffcf4d22' };
  for(let i = Math.max(0, locateBeat(b, Math.max(0, tBot)) - 1); i < b.length - 1 && b[i] <= tTop; i++){
    const down = (i % 4) === an.downPhase, y = Math.round(yOf(b[i])) + 0.5;
    g.fillStyle = down ? '#ffffff55' : '#ffffff26'; g.fillRect(x0, y, fw, down ? 2 : 1);
    if(down){ g.fillStyle = '#ffffff66'; g.textAlign = 'right'; g.fillText(String(Math.floor((i - an.downPhase)/4) + 1), x0 - 128 > 0 ? x0 - 140 + 10 : 4, y); }
    if(E.pps * (b[i+1]-b[i]) / div > 7) for(let k=1;k<div;k++){
      const yy = Math.round(yOf(b[i] + (b[i+1]-b[i])*k/div)) + 0.5;
      const kind = div % 3 === 0 && k % (div/3) === 0 ? 3 : (k*2) % div === 0 ? 2 : div;
      g.fillStyle = subCol[kind] || '#ffffff14'; g.fillRect(x0, yy, fw, 1);
    }
  }
  for(let l=0;l<=4;l++){ g.fillStyle = '#ffffff14'; g.fillRect(x0 + l*lw, 0, 1, H); }
  // song bounds
  g.fillStyle = '#05050b'; const y0 = yOf(0), yEnd = yOf(dur());
  if(y0 < H) g.fillRect(x0, y0, fw, H - y0);
  if(yEnd > 0) g.fillRect(x0, 0, fw, yEnd);

  // notes
  for(const n of E.notes){
    const end = n.end ?? n.t;
    if(end < tBot - 0.2 || n.t > tTop + 0.2) continue;
    const x = x0 + n.lane*lw + 5, w = lw - 10, y = yOf(n.t), c = laneColor(n.lane), sel = E.sel.has(n);
    if(n.end != null){
      const ye = yOf(n.end), bw = w*0.45;
      g.fillStyle = c + (sel ? 'cc' : '77'); rr(x + (w-bw)/2, ye, bw, y - ye, bw/2); g.fill();
      g.fillStyle = sel ? '#fff' : c; g.fillRect(x + (w-bw)/2, ye - 2, bw, 4);
    }
    rr(x, y - 8, w, 16, 6); g.fillStyle = c; g.fill();
    if(sel){ g.lineWidth = 2; g.strokeStyle = '#fff'; g.stroke(); }
  }
  // ghost note under the cursor
  if(E.hover && !E.drag){
    const x = x0 + E.hover.lane*lw + 5, y = yOf(E.hover.t);
    rr(x, y - 8, lw - 10, 16, 6); g.fillStyle = laneColor(E.hover.lane) + '44'; g.fill();
  }
  // playhead
  g.fillStyle = '#ffcf4d'; g.fillRect(x0 - 16, playY - 1, fw + 32, 2);
  g.textAlign = 'left'; g.fillStyle = '#ffcf4d'; g.font = '700 13px Outfit, system-ui, sans-serif';
  const bi = locateBeat(b, E.t), bar = Math.floor((bi - an.downPhase)/4) + 1, beat = (((bi - an.downPhase) % 4) + 4) % 4 + 1;
  g.fillText(`${fmtTime(E.t)}.${String(Math.floor((E.t % 1)*100)).padStart(2,'0')}`, x0 + fw + 22, playY - 9);
  g.fillStyle = '#ffffff88'; g.font = '600 12px Outfit, system-ui, sans-serif';
  g.fillText(`bar ${bar} · beat ${beat}`, x0 + fw + 22, playY + 9);

  // overview strip: the whole chart, with the visible window
  const ovH = H - 24, ovY = 12;
  g.fillStyle = '#ffffff08'; g.fillRect(ovX, ovY, ovW, ovH);
  const oy = (t: number) => ovY + ovH - t/dur()*ovH;
  for(const n of E.notes){ g.fillStyle = laneColor(n.lane) + 'aa'; g.fillRect(ovX + 2 + n.lane*(ovW-4)/4, oy(n.t), (ovW-4)/4 - 1, 1.5); }
  g.strokeStyle = '#ffffffcc'; g.lineWidth = 1;
  const a = oy(clamp(tTop, 0, dur())), z = oy(clamp(tBot, 0, dur()));
  g.strokeRect(ovX + 0.5, a + 0.5, ovW - 1, Math.max(3, z - a) - 1);
  g.fillStyle = '#ffcf4d'; g.fillRect(ovX - 3, oy(E.t) - 1, ovW + 6, 2);
  void waveX;
}
function rr(x: number, y: number, w: number, h: number, r: number){
  r = Math.min(r, Math.abs(h)/2, w/2);
  g.beginPath(); g.moveTo(x+r,y); g.arcTo(x+w,y,x+w,y+h,r); g.arcTo(x+w,y+h,x,y+h,r); g.arcTo(x,y+h,x,y,r); g.arcTo(x,y,x+w,y,r); g.closePath();
}

/* ---------- UI chrome ---------- */
function updateInfo(){
  const st = chartStats(E.notes);
  $('#edInfo').textContent = `${E.saved ? '' : ''}Editing ${E.base === 'custom' ? 'custom chart' : `from ${diffInfo(E.base).name}`} · ${E.notes.length} notes · ${st.holds} holds · ★ ${st.stars.toFixed(1)}${E.dirty ? ' · unsaved' : ''}`;
  $<HTMLButtonElement>('#edUndo').disabled = !E.undo.length;
  $<HTMLButtonElement>('#edRedo').disabled = !E.redo.length;
}
function updateButtons(){ $('#edPlay').textContent = E.playing ? 'Pause' : 'Play'; }

export function openEditor(diffKey: string){
  if(!song) return;
  const src = song.charts[diffKey];
  E.base = diffKey; E.notes = cloneNotes(src.notes).map(n => { delete n.v; return n; });
  E.undo = []; E.redo = []; E.sel.clear(); E.dirty = false; E.t = Math.max(0, (E.notes[0]?.t ?? 0) - 0.5);
  E.hover = null; E.drag = null;
  $('#edName').textContent = song.name;
  $<HTMLSelectElement>('#edSnap').value = String(E.snap);
  $<HTMLSelectElement>('#edRate').value = String(E.rate);
  resetDiscard();
  updateInfo(); updateButtons();
  show('editor');
  requestAnimationFrame(() => { draw(); cvs.focus(); });
}
function resetDiscard(){ E.discardArmed = 0; $('#edBack').textContent = '← Back'; }
function leave(){
  stop();
  if(E.dirty && !E.discardArmed){
    $('#edBack').textContent = 'Discard changes?';
    E.discardArmed = window.setTimeout(resetDiscard, 3000);
    return;
  }
  clearTimeout(E.discardArmed); resetDiscard();
  renderSelect(); show('select');
}
async function save(){
  if(!song) return;
  normalize();
  const notes = cloneNotes(E.notes);
  song.charts.custom = { ...chartStats(notes), notes, vocalFocus: false, custom: true };
  E.base = 'custom'; E.dirty = false;
  setSelDiff('custom');
  if(song.id){ try{ await Lib.putCustom(song.id, { notes, base: E.base, edited: Date.now() }); }catch(e){ console.warn('Could not save chart', e); } }
  $('#edSave').textContent = 'Saved'; setTimeout(() => { $('#edSave').textContent = 'Save'; }, 1200);
  updateInfo();
}
function testFromHere(){
  if(!song) return;
  stop(); normalize();
  E.saved = { selDiff, start: practice.start, loopEnd: practice.loopEnd, speed: practice.speed };
  song.charts.__test = { ...chartStats(E.notes), notes: cloneNotes(E.notes), vocalFocus: false, custom: true };
  setSelDiff('__test', false);
  practice.start = Math.max(0, snapTime(E.t) - 0.01); practice.loopEnd = null; practice.speed = E.rate < 1 ? E.rate : 1;
  startGame({ returnTo: 'editor' });
}
/** Called by the game when a test play ends or is quit. */
export function returnToEditor(){
  if(song) delete song.charts.__test;
  if(E.saved){ setSelDiff(E.saved.selDiff, false); practice.start = E.saved.start; practice.loopEnd = E.saved.loopEnd; practice.speed = E.saved.speed; E.saved = null; }
  show('editor');
  requestAnimationFrame(() => { draw(); cvs.focus(); });
}

$('#edBack').onclick = leave;
$('#edSave').onclick = save;
$('#edPlay').onclick = () => { E.playing ? stop() : play(); cvs.focus(); };
$('#edUndo').onclick = undo;
$('#edRedo').onclick = redo;
$('#edTest').onclick = testFromHere;
$<HTMLSelectElement>('#edSnap').onchange = e => { E.snap = +(e.target as HTMLSelectElement).value; draw(); cvs.focus(); };
$<HTMLSelectElement>('#edRate').onchange = e => { E.rate = +(e.target as HTMLSelectElement).value; if(E.playing) play(); cvs.focus(); };
onShow('editor', () => requestAnimationFrame(draw));
window.addEventListener('resize', () => draw());

/* ---------- pointer ---------- */
cvs.addEventListener('contextmenu', e => e.preventDefault());
cvs.addEventListener('pointerdown', e => {
  if(!song) return;
  cvs.focus();
  const r = cvs.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
  const { ovX, ovW } = L();
  if(x >= ovX - 4 && x <= ovX + ovW + 4){
    E.drag = { kind: 'overview', x0: x, y0: y, snapshot: [], moved: false };
    jumpOverview(y); cvs.setPointerCapture(e.pointerId); return;
  }
  const hit = noteAt(x, y), lane = laneAt(x);
  if(e.button === 2){
    if(hit){ snapshot(); if(hit.part === 'tail' || (hit.part === 'body' && e.shiftKey)) delete hit.n.end; else { E.notes = E.notes.filter(n => n !== hit.n); E.sel.delete(hit.n); } commit(); }
    return;
  }
  if(lane < 0){ E.drag = { kind: 'scrub', x0: x, y0: y, snapshot: [], moved: false, t0: E.t }; cvs.setPointerCapture(e.pointerId); return; }
  const snap = cloneNotes(E.notes);
  if(hit){
    if(e.shiftKey){ E.sel.has(hit.n) ? E.sel.delete(hit.n) : E.sel.add(hit.n); draw(); return; }
    if(!E.sel.has(hit.n)){ E.sel.clear(); E.sel.add(hit.n); }
    const grabTop = hit.part === 'tail' || (hit.part === 'head' && y < yOf(hit.n.t) - 4) || e.altKey;
    E.drag = grabTop
      ? { kind: 'hold', note: hit.n, x0: x, y0: y, snapshot: snap, moved: false }
      : { kind: 'move', note: hit.n, t0: hit.n.t, lane0: hit.n.lane, x0: x, y0: y, snapshot: snap, moved: false,
          group: [...E.sel].map(n => ({ n, t: n.t, lane: n.lane, end: n.end })) };
  } else {
    // empty spot: place a note, then dragging upward stretches it into a hold
    E.sel.clear();
    const n = addNote(lane, snapTime(tOf(y)));
    E.sel.add(n);
    E.drag = { kind: 'hold', note: n, x0: x, y0: y, snapshot: snap, moved: true };
    E.dirty = true; normalize(); updateInfo();
  }
  cvs.setPointerCapture(e.pointerId);
  draw();
});
function jumpOverview(y: number){
  const { H } = L(), ovH = H - 24;
  E.t = clamp((12 + ovH - y)/ovH * dur(), 0, dur()); draw();
}
cvs.addEventListener('pointermove', e => {
  if(!song) return;
  const r = cvs.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
  const D = E.drag;
  if(!D){
    const lane = laneAt(x);
    E.hover = lane >= 0 && !noteAt(x, y) ? { lane, t: snapTime(tOf(y)) } : null;
    draw(); return;
  }
  if(D.kind === 'overview'){ jumpOverview(y); return; }
  if(D.kind === 'scrub'){ E.t = clamp(D.t0! + (y - D.y0)/E.pps, 0, dur()); draw(); return; }
  if(Math.abs(y - D.y0) + Math.abs(x - D.x0) > 3) D.moved = true;
  if(D.kind === 'hold' && D.note){
    const end = snapTime(tOf(y));
    if(end - D.note.t >= 0.08) D.note.end = end; else delete D.note.end;
  } else if(D.kind === 'move' && D.group){
    const dt = snapTime(D.t0! + (D.y0 - y)/E.pps) - D.t0!;
    const dl = laneAt(x) >= 0 ? laneAt(x) - D.lane0! : 0;
    const minL = Math.min(...D.group.map(q => q.lane)), maxL = Math.max(...D.group.map(q => q.lane));
    const dLane = clamp(dl, -minL, 3 - maxL);
    for(const q of D.group){
      q.n.t = clamp(q.t + dt, 0, dur()); q.n.lane = q.lane + dLane;
      if(q.end != null) q.n.end = q.end + dt;
    }
  }
  draw();
});
const endDrag = () => {
  const D = E.drag; E.drag = null;
  if(!D) return;
  if((D.kind === 'move' || D.kind === 'hold') && D.moved){
    E.undo.push(D.snapshot); E.redo = [];
    commit();
  } else draw();
};
cvs.addEventListener('pointerup', endDrag);
cvs.addEventListener('pointercancel', endDrag);
cvs.addEventListener('pointerleave', () => { E.hover = null; draw(); });
cvs.addEventListener('wheel', e => {
  e.preventDefault();
  if(e.ctrlKey || e.metaKey){ E.pps = clamp(E.pps * Math.exp(-e.deltaY*0.002), 60, 1400); draw(); return; }
  if(E.playing) return;
  // one grid step per ~40px of scrolling, so trackpads and mouse wheels both feel right;
  // wheel down moves back in time, like scrolling down a page
  wheelAcc += e.deltaMode === 1 ? e.deltaY * 40 : e.deltaY;
  let steps = 0;
  while(Math.abs(wheelAcc) >= 40 && steps < 16){ E.t = stepTime(E.t, wheelAcc > 0 ? -1 : 1); wheelAcc -= Math.sign(wheelAcc) * 40; steps++; }
  if(steps === 16) wheelAcc = 0;
  draw();
}, { passive: false });
let wheelAcc = 0;

/* ---------- keyboard (routed from input.ts) ---------- */
export function editorKey(e: KeyboardEvent){
  const tgt = e.target as HTMLElement;
  if(tgt && tgt.closest('select')) return;
  const mod = e.metaKey || e.ctrlKey;
  if(mod && e.code === 'KeyZ'){ e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if(mod && e.code === 'KeyY'){ e.preventDefault(); redo(); return; }
  if(mod && e.code === 'KeyS'){ e.preventDefault(); save(); return; }
  if(mod && e.code === 'KeyC'){ e.preventDefault(); copySel(); return; }
  if(mod && e.code === 'KeyV'){ e.preventDefault(); paste(); return; }
  if(mod && e.code === 'KeyA'){ e.preventDefault(); E.notes.forEach(n => E.sel.add(n)); draw(); return; }
  if(e.code === 'Space'){ e.preventDefault(); E.playing ? stop() : play(); return; }
  if(e.code === 'Delete' || e.code === 'Backspace'){ e.preventDefault(); deleteSel(); return; }
  if(e.code === 'Escape'){ if(E.sel.size){ E.sel.clear(); draw(); } else leave(); return; }
  if(e.code === 'ArrowUp' || e.code === 'ArrowDown'){ e.preventDefault(); if(!E.playing){ E.t = stepTime(E.t, e.code === 'ArrowUp' ? 1 : -1); draw(); } return; }
  if((e.code === 'ArrowLeft' || e.code === 'ArrowRight') && E.sel.size){
    e.preventDefault();
    const d = e.code === 'ArrowRight' ? 1 : -1, s = [...E.sel];
    if(s.every(n => n.lane + d >= 0 && n.lane + d <= 3)){ snapshot(); s.forEach(n => n.lane += d); commit(); }
    return;
  }
  const lane = laneForCode(e.code);
  if(lane >= 0 && !e.repeat && !mod){
    e.preventDefault();
    snapshot();
    if(E.playing){
      const n = addNote(lane, snapTime(playT(e.timeStamp)));   // recording
      E.sel.clear(); E.sel.add(n);
    } else {
      const t = snapTime(E.t), ex = E.notes.find(n => n.lane === lane && Math.abs(n.t - t) < 0.01);
      if(ex){ E.notes = E.notes.filter(n => n !== ex); E.sel.delete(ex); }
      else { const n = addNote(lane, t); E.sel.clear(); E.sel.add(n); }
    }
    commit();
  }
}
