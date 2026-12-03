// Gameplay: timing, judging, scoring, rendering and practice/loop handling.
import { $, clamp, fmtTime } from '../core/util';
import { settings } from '../core/settings';
import { audioCtx, musicGain, ensureAudio, playHitSound, ctxTimeAt } from '../core/audio';
import { stretchBuffer } from '../workers/dsp';
import { song, selDiff, practice, practiceActive, show, getBest, bestKey, diffInfo, GRADE_COLOR } from '../ui/state';
import { setProgress } from '../ui/menu';
import { renderSelect, MODS } from '../ui/select';
import { returnToEditor } from '../editor/editor';

const WIN = { perfect: 0.045, great: 0.090, good: 0.135 };
const WEIGHT = { perfect: 1, great: 0.7, good: 0.4, miss: 0 };
const JCOLOR = { perfect: '#7df9ff', great: '#5ef0a0', good: '#ffcf4d', miss: '#ff4d6a' };
export const laneColor = (i: number) => (i===0||i===3) ? '#ff4d8d' : '#4dd2ff';

export const cv = $<HTMLCanvasElement>('#cv'), cx = cv.getContext('2d')!;
let dpr = 1, VW = 0, VH = 0;
function resize(){
  dpr = Math.min(2, window.devicePixelRatio || 1);
  VW = window.innerWidth; VH = window.innerHeight;
  cv.width = VW*dpr; cv.height = VH*dpr;
}
window.addEventListener('resize', resize); resize();

async function audioForSpeed(speed: number){
  const s = song!;
  if(speed >= 0.999) return s.buffer;
  if(s.stretched && s.stretched.speed === speed) return s.stretched.buf;
  $('#loadName').textContent = s.name;
  show('loading'); setProgress(0, `Slowing to ${speed.toFixed(2)}× (pitch stays the same)…`);
  const buf = await stretchBuffer(s.buffer, speed, p => setProgress(p));
  s.stretched = { speed, buf };   // keep one speed cached; these buffers are big
  return buf;
}

export let G: any = null;
let starting = false;
export async function startGame(opts: { loopRestart?: boolean; loopN?: number; lastLoopAcc?: number | null; returnTo?: string } = {}){
  const returnTo = opts.returnTo ?? (opts.loopRestart && G ? G.returnTo : null) ?? 'select';
  if(!song || starting) return;
  ensureAudio();
  stopAudio();
  const P = practice, speed = P.speed, from = P.start, loopEnd = P.loopEnd;
  const practicing = practiceActive();
  let buffer;
  starting = true;
  try{ buffer = await audioForSpeed(speed); }
  finally{ starting = false; }
  const chart = song!.charts[selDiff];
  // lane mods
  let perm = [0,1,2,3];
  if(settings.mods.mirror) perm = [3,2,1,0];
  if(settings.mods.random){
    do{ for(let i=3;i>0;i--){ const j = Math.floor(Math.random()*(i+1)); [perm[i], perm[j]] = [perm[j], perm[i]]; } }
    while(perm.join() === '0,1,2,3');
  }
  const notes = chart.notes
    .filter(n => n.t >= from - 0.001 && (loopEnd == null || n.t < loopEnd - 0.02))
    .map(n => ({...n, lane: perm[n.lane], end: n.end && loopEnd != null ? Math.min(n.end, loopEnd) : n.end, state: null}));
  const lanes: any[][] = [[],[],[],[]];
  notes.forEach(n => lanes[n.lane].push(n));
  const total = notes.length + notes.filter(n=>n.end).length;
  const firstGap = notes[0] ? (notes[0].t - from)/speed : 3;
  const lead = opts.loopRestart ? Math.max(0.9, 1.8 - firstGap) : Math.max(1.5, 2.5 - firstGap);
  const src = audioCtx.createBufferSource();
  src.buffer = buffer; src.connect(musicGain);
  const startAt = audioCtx.currentTime + lead;
  src.start(startAt, Math.max(0, from/speed));
  G = { notes, lanes, ptr:[0,0,0,0], holding:[null,null,null,null], keys:[false,false,false,false],
        flash:[0,0,0,0], src, startAt, total, drawStart:0, paused:false, over:false,
        score:0, wsum:0, judged:0, combo:0, maxCombo:0, counts:{perfect:0,great:0,good:0,miss:0},
        errors:[], ticks:[], errAvg:null, popup:null, particles:[], lastPerf: performance.now(), comboPulse:0,
        speed, from, loopEnd, practicing, perm, returnTo,
        loopN: opts.loopN || 1, lastLoopAcc: opts.lastLoopAcc ?? null,
        endTime: loopEnd != null ? loopEnd + 0.35 : song!.an.duration + 0.6 };
  $('#pause').classList.remove('active');
  show('game'); resize();
  cancelAnimationFrame(rafId); rafId = requestAnimationFrame(loop);
}
export function stopAudio(){
  if(G && G.src){ try{ G.src.stop(); }catch(e){} try{ G.src.disconnect(); }catch(e){} G.src = null; }
}

// position in the (original-speed) song; slowed playback maps real seconds → song seconds × speed
export function songTime(perf = performance.now()){
  return (ctxTimeAt(perf) - settings.offset/1000 - G.startAt) * G.speed + G.from;
}

function judge(kind, lane){
  G.counts[kind]++; G.judged++;
  G.wsum += WEIGHT[kind];
  if(kind === 'miss'){ G.combo = 0; }
  else { G.combo++; G.maxCombo = Math.max(G.maxCombo, G.combo); G.comboPulse = 1; }
  G.score = Math.round(1e6 * G.wsum / G.total);
  G.popup = { kind, t: performance.now() };
}
function burst(lane, color){
  const { x0, lw, hitY } = layout();
  const cxp = x0 + lw*(lane+0.5);
  for(let i=0;i<10;i++){
    const a = -Math.PI*Math.random(), sp = 120 + Math.random()*260;
    G.particles.push({ x:cxp, y:hitY, vx:Math.cos(a)*sp, vy:Math.sin(a)*sp, life:1, color });
  }
}
export function nextNote(lane){
  const arr = G.lanes[lane];
  while(G.ptr[lane] < arr.length && arr[G.ptr[lane]].state) G.ptr[lane]++;
  return arr[G.ptr[lane]];
}
// timing windows are in real seconds, so a slowed song isn't easier to judge
export function press(lane: number, t: number){
  G.keys[lane] = true;
  playHitSound();
  const n = nextNote(lane);
  if(!n) return;
  const err = (t - n.t) / G.speed, ae = Math.abs(err);
  if(ae > WIN.good) return; // too early: ignore (no ghost-tap penalty)
  const kind = ae <= WIN.perfect ? 'perfect' : ae <= WIN.great ? 'great' : 'good';
  G.errors.push(err);
  G.ticks.push({ err, kind, at: performance.now() });
  if(G.ticks.length > 40) G.ticks.shift();
  G.errAvg = G.errAvg == null ? err : G.errAvg*0.85 + err*0.15;
  judge(kind, lane);
  G.flash[lane] = 1;
  burst(lane, JCOLOR[kind]);
  if(n.end){ n.state = 'holding'; G.holding[lane] = n; }
  else n.state = 'hit';
  G.ptr[lane]++;
}
export function release(lane: number, t: number){
  G.keys[lane] = false;
  const h = G.holding[lane];
  if(!h) return;
  G.holding[lane] = null;
  if(t >= h.end - WIN.good*G.speed){ h.state = 'done'; judge('perfect', lane); burst(lane, JCOLOR.perfect); }
  else { h.state = 'dropped'; judge('miss', lane); }
}

function update(t, dt){
  for(let l=0;l<4;l++){
    let n;
    while((n = nextNote(l)) && t > n.t + WIN.good*G.speed){
      n.state = 'miss'; judge('miss', l);
      if(n.end){ G.judged++; } // tail is lost too
      G.ptr[l]++;
    }
    const h = G.holding[l];
    if(h && t >= h.end){ G.holding[l] = null; h.state = 'done'; judge('perfect', l); burst(l, JCOLOR.perfect); }
    G.flash[l] = Math.max(0, G.flash[l] - dt*4);
  }
  G.comboPulse = Math.max(0, G.comboPulse - dt*6);
  for(const p of G.particles){ p.x += p.vx*dt; p.y += p.vy*dt; p.vy += 600*dt; p.life -= dt*2.2; }
  G.particles = G.particles.filter(p => p.life > 0);
  if(t > G.endTime){
    if(G.loopEnd != null){
      const acc = G.judged ? G.wsum / Math.max(G.judged, G.total) * 100 : 0;
      startGame({ loopRestart: true, loopN: G.loopN + 1, lastLoopAcc: acc });
    } else finish();
  }
}

export function layout(){
  const pfw = Math.min(440, VW*0.92);
  const lw = pfw/4;
  const x0 = (VW - pfw)/2;
  const hitY = VH - Math.max(90, VH*0.14);
  return { pfw, lw, x0, hitY };
}
function rrect(x, y, w, h, r){
  cx.beginPath(); cx.moveTo(x+r,y); cx.arcTo(x+w,y,x+w,y+h,r); cx.arcTo(x+w,y+h,x,y+h,r); cx.arcTo(x,y+h,x,y,r); cx.arcTo(x,y,x+w,y,r); cx.closePath();
}
const PF_BG = '#0c0c18';   // playfield colour as composited over the page; lane covers paint with it

function render(t){
  const { pfw, lw, x0, hitY } = layout();
  cx.setTransform(dpr,0,0,dpr,0,0);
  cx.clearRect(0,0,VW,VH);

  // playfield
  cx.fillStyle = '#0d0d1acc'; cx.fillRect(x0, 0, pfw, VH);
  for(let l=0;l<4;l++){
    const x = x0 + l*lw;
    if(G.keys[l]){
      const g = cx.createLinearGradient(0, hitY, 0, hitY-320);
      g.addColorStop(0, laneColor(l)+'40'); g.addColorStop(1, laneColor(l)+'00');
      cx.fillStyle = g; cx.fillRect(x, hitY-320, lw, 320);
    }
    if(G.flash[l] > 0){
      const g = cx.createLinearGradient(0, hitY, 0, 0);
      g.addColorStop(0, `rgba(255,255,255,${0.25*G.flash[l]})`); g.addColorStop(1, 'rgba(255,255,255,0)');
      cx.fillStyle = g; cx.fillRect(x, 0, lw, hitY);
    }
    cx.fillStyle = '#ffffff10'; cx.fillRect(x, 0, 1, VH);
  }
  cx.fillStyle = '#ffffff10'; cx.fillRect(x0+pfw, 0, 1, VH);

  // notes (scroll speed is in real time, so slowed songs scroll at the usual pace)
  const pps = settings.speed * 110 / G.speed;
  const ahead = (hitY + 40) / pps;
  const notes = G.notes;
  while(G.drawStart < notes.length){
    const n = notes[G.drawStart];
    const last = n.end || n.t;
    if(last < t - 0.5 && n.state && n.state !== 'holding') G.drawStart++; else break;
  }
  for(let i=G.drawStart;i<notes.length;i++){
    const n = notes[i];
    if(n.t - t > ahead) break;
    if(n.state === 'hit' || n.state === 'done') continue;
    const c = laneColor(n.lane), x = x0 + n.lane*lw + 6, w = lw - 12;
    let y = hitY - (n.t - t)*pps;
    const dim = n.state === 'miss' || n.state === 'dropped';
    if(n.end){
      const yEnd = hitY - (n.end - t)*pps;
      const yHead = n.state === 'holding' ? hitY : y;
      if(yHead > yEnd){
        const bw = w*0.5;
        rrect(x + (w-bw)/2, yEnd, bw, yHead-yEnd, bw/2);
        cx.fillStyle = dim ? '#ffffff18' : (n.state==='holding' ? c+'cc' : c+'77'); cx.fill();
      }
      if(n.state === 'holding') continue;
    }
    rrect(x, y-11, w, 22, 8);
    if(dim){ cx.fillStyle = '#ffffff22'; cx.fill(); continue; }
    const g = cx.createLinearGradient(0, y-11, 0, y+11);
    g.addColorStop(0, '#ffffff'); g.addColorStop(0.35, c); g.addColorStop(1, c);
    cx.fillStyle = g; cx.fill();
  }

  // visibility mods: lane covers in the playfield colour
  const M = settings.mods;
  if(M.hidden){   // notes vanish as they get close
    const a = hitY*0.28, b = hitY*0.42, g = cx.createLinearGradient(0, hitY - b, 0, hitY - a);
    g.addColorStop(0, PF_BG + '00'); g.addColorStop(1, PF_BG);
    cx.fillStyle = g; cx.fillRect(x0, hitY - b, pfw, b - a);
    cx.fillStyle = PF_BG; cx.fillRect(x0, hitY - a, pfw, a - 14);
  }
  if(M.sudden){   // notes appear late
    const a = hitY*0.58, b = hitY*0.72, g = cx.createLinearGradient(0, hitY - b, 0, hitY - a);
    g.addColorStop(0, PF_BG); g.addColorStop(1, PF_BG + '00');
    cx.fillStyle = PF_BG; cx.fillRect(x0, 0, pfw, hitY - b);
    cx.fillStyle = g; cx.fillRect(x0, hitY - b, pfw, b - a);
  }

  // receptors
  for(let l=0;l<4;l++){
    const x = x0 + l*lw + 6, c = laneColor(l);
    rrect(x, hitY-12, lw-12, 24, 8);
    cx.lineWidth = 2; cx.strokeStyle = G.keys[l] ? c : c+'66'; cx.stroke();
    if(G.keys[l]){ cx.fillStyle = c+'55'; cx.fill(); }
    cx.fillStyle = G.keys[l] ? '#fff' : '#ffffff55';
    cx.font = '600 15px Outfit, system-ui, sans-serif'; cx.textAlign = 'center'; cx.textBaseline = 'middle';
    cx.fillText(settings.keys[l].label, x0 + lw*(l+0.5), hitY + 40);
  }

  // hit line
  cx.fillStyle = '#ffffff30'; cx.fillRect(x0, hitY+14, pfw, 2);

  // hit-error bar: early on the left, late on the right
  if(settings.errorBar){
    const bw = Math.min(pfw*0.8, 280), bx = x0 + (pfw - bw)/2, by = hitY + 64, sc = bw/2/WIN.good, mid = bx + bw/2;
    cx.fillStyle = JCOLOR.good + '30'; cx.fillRect(bx, by, bw, 4);
    cx.fillStyle = JCOLOR.great + '40'; cx.fillRect(mid - WIN.great*sc, by, 2*WIN.great*sc, 4);
    cx.fillStyle = JCOLOR.perfect + '55'; cx.fillRect(mid - WIN.perfect*sc, by, 2*WIN.perfect*sc, 4);
    cx.fillStyle = '#ffffffaa'; cx.fillRect(mid - 1, by - 6, 2, 16);
    const now = performance.now();
    for(const k of G.ticks){
      const age = (now - k.at)/1000; if(age > 4) continue;
      cx.globalAlpha = 1 - age/4; cx.fillStyle = JCOLOR[k.kind];
      cx.fillRect(mid + clamp(k.err, -WIN.good, WIN.good)*sc - 1, by - 5, 2, 14);
    }
    cx.globalAlpha = 1;
    if(G.errAvg != null){
      const ax2 = mid + clamp(G.errAvg, -WIN.good, WIN.good)*sc;
      cx.fillStyle = '#fff'; cx.beginPath(); cx.moveTo(ax2, by - 7); cx.lineTo(ax2 - 5, by - 14); cx.lineTo(ax2 + 5, by - 14); cx.closePath(); cx.fill();
    }
    cx.fillStyle = '#ffffff55'; cx.font = '600 11px Outfit, system-ui, sans-serif'; cx.textBaseline = 'middle';
    cx.textAlign = 'right'; cx.fillText('early', bx - 6, by + 2);
    cx.textAlign = 'left'; cx.fillText('late', bx + bw + 6, by + 2);
  }

  // particles
  for(const p of G.particles){ cx.globalAlpha = Math.max(0,p.life); cx.fillStyle = p.color; cx.fillRect(p.x-2, p.y-2, 4, 4); }
  cx.globalAlpha = 1;

  // judgement popup
  cx.textAlign = 'center'; cx.textBaseline = 'middle';
  if(G.popup){
    const age = (performance.now() - G.popup.t)/1000;
    if(age < 0.6){
      const s = 1 + Math.max(0, 0.25 - age)*1.2;
      cx.globalAlpha = Math.min(1, (0.6-age)*4);
      cx.fillStyle = JCOLOR[G.popup.kind];
      cx.font = `800 ${Math.round(30*s)}px Outfit, system-ui, sans-serif`;
      cx.fillText(G.popup.kind.toUpperCase(), x0 + pfw/2, hitY - 170);
      cx.globalAlpha = 1;
    }
  }
  if(G.combo >= 3){
    cx.fillStyle = '#ffffffdd';
    cx.font = `800 ${Math.round(46 + G.comboPulse*10)}px Outfit, system-ui, sans-serif`;
    cx.fillText(G.combo, x0 + pfw/2, hitY - 240);
    cx.fillStyle = '#ffffff66'; cx.font = '600 13px Outfit, system-ui, sans-serif';
    cx.fillText('COMBO', x0 + pfw/2, hitY - 208);
  }

  // HUD
  const acc = G.judged ? G.wsum/G.judged*100 : 100;
  cx.textAlign = 'right'; cx.textBaseline = 'top';
  cx.fillStyle = '#fff'; cx.font = '800 30px Outfit, system-ui, sans-serif';
  cx.fillText(String(G.score).padStart(7,'0'), VW - 20, 18);
  cx.fillStyle = '#ffffffaa'; cx.font = '600 16px Outfit, system-ui, sans-serif';
  cx.fillText(acc.toFixed(2) + '%', VW - 20, 54);
  cx.textAlign = 'left';
  cx.fillStyle = '#ffffffcc'; cx.font = '600 16px Outfit, system-ui, sans-serif';
  cx.fillText(song!.name.length > 40 ? song!.name.slice(0,38)+'…' : song!.name, 20, 20);
  cx.fillStyle = diffInfo(selDiff).color; cx.font = '600 13px Outfit, system-ui, sans-serif';
  cx.fillText(diffInfo(selDiff).name.toUpperCase() + '  ·  ESC to pause', 20, 44);
  const tags: string[] = [];
  if(G.practicing) tags.push('PRACTICE' + (G.speed < 0.999 ? ` ${G.speed.toFixed(2)}×` : ''));
  for(const [k, label] of MODS) if(settings.mods[k]) tags.push(label.toUpperCase());
  if(G.loopEnd != null) tags.push(`LOOP ${G.loopN}` + (G.lastLoopAcc != null ? ` · last ${G.lastLoopAcc.toFixed(1)}%` : ''));
  if(tags.length){ cx.fillStyle = '#5ef0a0'; cx.fillText(tags.join('  ·  '), 20, 64); }
  const span0 = G.from, span1 = G.loopEnd ?? song!.an.duration;
  const prog = Math.max(0, Math.min(1, (t - span0) / (span1 - span0)));
  cx.fillStyle = '#ffffff14'; cx.fillRect(0, 0, VW, 4);
  cx.fillStyle = diffInfo(selDiff).color; cx.fillRect(0, 0, VW*prog, 4);

  if(t < G.from){
    cx.textAlign = 'center'; cx.textBaseline = 'middle';
    cx.fillStyle = '#ffffffcc'; cx.font = '800 28px Outfit, system-ui, sans-serif';
    cx.fillText(G.loopN > 1 ? `Loop ${G.loopN}` : 'Get ready', x0 + pfw/2, VH*0.4);
  }
}

let rafId = 0;
function loop(now){
  if(!G || G.over) return;
  rafId = requestAnimationFrame(loop);
  const dt = Math.min(0.05, (performance.now() - G.lastPerf)/1000);
  G.lastPerf = performance.now();
  if(G.paused) return;
  const t = songTime();
  const g = G;
  update(t, dt);
  if(G === g && !G.over) render(t);
}

export function pauseGame(){
  if(!G || G.paused || G.over) return;
  G.paused = true;
  audioCtx.suspend();
  for(let l=0;l<4;l++) G.keys[l] = false;
  $('#pause').classList.add('active');
}
export async function resumeGame(){
  if(!G || !G.paused) return;
  $('#pause').classList.remove('active');
  await audioCtx.resume();
  G.lastPerf = performance.now();
  // give the output timestamp a moment to refresh
  setTimeout(() => { if(G) G.paused = false; }, 30);
}
$('#resumeBtn').onclick = resumeGame;
$('#restartBtn').onclick = async () => { await audioCtx.resume(); startGame(); };
$('#quitBtn').onclick = async () => { await audioCtx.resume(); quitGame(); };
export function quitGame(){
  const back = G ? G.returnTo : 'select';
  stopAudio(); if(G) G.over = true; G = null;
  if(back === 'editor') returnToEditor(); else { renderSelect(); show('select'); }
}

function finish(){
  if(G.returnTo === 'editor'){ quitGame(); return; }
  G.over = true;
  stopAudio();
  const acc = G.judged ? G.wsum / Math.max(G.judged, G.total) * 100 : 0;
  const c = G.counts;
  const grade = c.miss===0 && c.good===0 && c.great===0 && G.total>0 ? 'SS' : acc>=95 ? 'S' : acc>=90 ? 'A' : acc>=80 ? 'B' : acc>=70 ? 'C' : 'D';
  const prev = getBest(selDiff);
  const isBest = !G.practicing && (!prev || G.score > prev.score);
  if(isBest){ try{ localStorage.setItem(bestKey(selDiff), JSON.stringify({score:G.score, acc, grade})); }catch(e){} }
  $('#resSong').textContent = `${song!.name} · ${diffInfo(selDiff).name}`;
  $('#resGrade').textContent = grade; $('#resGrade').style.color = GRADE_COLOR[grade];
  $('#resScore').textContent = G.score.toLocaleString();
  $('#resBest').textContent = G.practicing
    ? `Practice run (${[G.speed < 0.999 ? G.speed.toFixed(2) + '× speed' : '', G.from > 0 ? 'from ' + fmtTime(G.from) : ''].filter(Boolean).join(', ')}), so it isn't saved as a best.`
    : isBest ? (prev ? 'New personal best!' : 'First clear!') : `Best: ${prev.score.toLocaleString()}`;
  const stat = (v: any, l: string, col?: string) => `<div class="stat"><b style="color:${col||'inherit'}">${v}</b><span>${l}</span></div>`;
  $('#resStats').innerHTML = stat(acc.toFixed(2)+'%','Accuracy') + stat(G.maxCombo,'Max combo') +
    stat(c.perfect,'Perfect',JCOLOR.perfect) + stat(c.great,'Great',JCOLOR.great) + stat(c.good,'Good',JCOLOR.good) + stat(c.miss,'Miss',JCOLOR.miss);
  if(G.errors.length >= 10){
    const avg = G.errors.reduce((a,b)=>a+b,0)/G.errors.length*1000;
    const r = Math.round(avg);
    $('#resTiming').textContent = Math.abs(r) < 8 ? `Average timing: ${r} ms — nicely centered.` :
      `Average timing: ${r>0?'+':''}${r} ms (${r>0?'late':'early'}). Try setting audio offset to ${settings.offset + r} ms, or run Calibrate in Settings.`;
  } else $('#resTiming').textContent = '';
  show('results');
}
$('#resRetry').onclick = () => startGame();
$('#resBack').onclick = () => { renderSelect(); show('select'); };
