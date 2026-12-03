// Offset calibration: tap along to a metronome; the median tap error becomes the audio offset.
import { $, clamp, median } from '../core/util';
import { settings, saveSettings } from '../core/settings';
import { audioCtx, ensureAudio, ctxTimeAt } from '../core/audio';
import { renderSettings } from './settingsPanel';

const CAL = { beats: 32, period: 0.5, t0: 0, taps: [] as { i: number; err: number }[], running: false, timer: 0,
              nodes: [] as OscillatorNode[], result: null as number | null };
const calCv = $<HTMLCanvasElement>('#calCv'), calx = calCv.getContext('2d')!;
export const calOpen = () => $('#calib').classList.contains('active');
function openCalib(){ ensureAudio(); CAL.taps = []; CAL.running = false; CAL.result = null; $<HTMLButtonElement>('#calApply').disabled = true; $('#calApply').textContent = 'Apply';
  $('#calStart').textContent = 'Start'; $('#calStatus').textContent = 'Press Start, then tap along.'; $('#calib').classList.add('active'); drawCal(); }
export function closeCalib(){ stopCal(); $('#calib').classList.remove('active'); renderSettings(); }
function stopCal(){ CAL.running = false; clearTimeout(CAL.timer); for(const n of CAL.nodes){ try{ n.stop(); }catch(e){} } CAL.nodes = []; }
function calStart(){
  ensureAudio(); stopCal();
  CAL.taps = []; CAL.running = true; CAL.t0 = audioCtx.currentTime + 1.0;
  for(let i=0;i<CAL.beats;i++){
    const t = CAL.t0 + i*CAL.period, o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.frequency.value = i % 4 === 0 ? 1500 : 1000;
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.6, t + 0.002); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.06);
    o.connect(g).connect(audioCtx.destination); o.start(t); o.stop(t + 0.07);
    CAL.nodes.push(o);
  }
  const endMs = (CAL.t0 + CAL.beats*CAL.period + 0.3 - audioCtx.currentTime)*1000;
  CAL.timer = window.setTimeout(() => { CAL.running = false; updateCal(true); }, endMs);
  $('#calStart').textContent = 'Restart'; $<HTMLButtonElement>('#calApply').disabled = true;
  updateCal(false);
}
export function calTap(perf: number){
  if(!CAL.running) return;
  const c = ctxTimeAt(perf), i = Math.round((c - CAL.t0)/CAL.period);
  if(i < 2 || i >= CAL.beats) return;          // the first two clicks are for finding the beat
  const err = c - (CAL.t0 + i*CAL.period);
  if(Math.abs(err) > 0.2) return;
  if(CAL.taps.some(x => x.i === i)) return;
  CAL.taps.push({ i, err });
  updateCal(false);
}
function calResult(){
  const errs = CAL.taps.map(x => x.err), m = median(errs);
  const mad = median(errs.map(e => Math.abs(e - m)));
  return { n: errs.length, ms: Math.round(m*1000), spread: Math.round(mad*1000) };
}
function updateCal(done){
  const r = calResult();
  if(!done) $('#calStatus').textContent = r.n ? `${r.n} taps · median ${r.ms > 0 ? '+' : ''}${r.ms} ms · spread ±${r.spread} ms` : 'Listen for the clicks and tap along…';
  else if(r.n < 8) $('#calStatus').textContent = `Only ${r.n} taps landed near a click. Try again and tap on every click.`;
  else {
    const off = clamp(Math.round(r.ms/5)*5, -250, 250);
    $('#calStatus').textContent = `Done: ${r.n} taps, median ${r.ms > 0 ? '+' : ''}${r.ms} ms (spread ±${r.spread} ms). Suggested offset: ${off > 0 ? '+' : ''}${off} ms.` +
      (r.spread > 40 ? ' Your taps were spread out, so you may want to run it again.' : '');
    $<HTMLButtonElement>('#calApply').disabled = false; $('#calApply').textContent = `Apply ${off > 0 ? '+' : ''}${off} ms`;
    CAL.result = off;
  }
  drawCal();
}
function drawCal(){
  const d = Math.min(2, window.devicePixelRatio || 1), W = calCv.clientWidth, Hh = calCv.clientHeight; if(!W) return;
  calCv.width = W*d; calCv.height = Hh*d; calx.setTransform(d,0,0,d,0,0);
  calx.clearRect(0,0,W,Hh);
  const mid = W/2, sc = (W/2 - 30)/0.2;
  calx.fillStyle = '#ffffff10'; for(const ms of [-150,-100,-50,50,100,150]) calx.fillRect(mid + ms/1000*sc, 14, 1, Hh - 40);
  calx.fillStyle = '#ffffff66'; calx.fillRect(mid - 1, 10, 2, Hh - 32);
  calx.font = '600 11px Outfit, system-ui, sans-serif'; calx.textAlign = 'center'; calx.textBaseline = 'middle'; calx.fillStyle = '#ffffff66';
  calx.fillText('early', 40, Hh - 12); calx.fillText('on the click', mid, Hh - 12); calx.fillText('late', W - 40, Hh - 12);
  CAL.taps.forEach((x, k) => { calx.fillStyle = '#b388ff'; calx.beginPath(); calx.arc(mid + x.err*sc, 24 + (k % 6)*12, 4, 0, 7); calx.fill(); });
  if(CAL.taps.length >= 3){ const m = median(CAL.taps.map(x => x.err)); calx.fillStyle = '#ffcf4d'; calx.fillRect(mid + m*sc - 1.5, 10, 3, Hh - 32); }
}
$('#openCalib').onclick = openCalib;
$('#calStart').onclick = calStart;
$('#calCancel').onclick = closeCalib;
$('#calApply').onclick = () => { if(CAL.result != null){ settings.offset = CAL.result; saveSettings(); } closeCalib(); };
$('#calPad').addEventListener('pointerdown', e => { if((e.target as HTMLElement).closest('button')) return; calTap(e.timeStamp); });
