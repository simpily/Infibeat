// Song select: difficulty cards, vocal focus, AI re-analysis, practice controls, edit and export.
import { $, fmtTime, fmtTimeD } from '../core/util';
import { settings, saveSettings, type Mods } from '../core/settings';
import { DIFFS, generateChart } from '../chart/generate';
import { Lib, plainAnalysis } from '../data/library';
import { song, selDiff, setSelDiff, practice, practiceActive, show, onShow, getBest, diffInfo, diffKeys } from './state';
import { drawTimeline, resetView } from './timeline';
import { startGame } from '../game/game';
import { analyzeSong, buildCharts, setProgress } from './menu';
import { openEditor } from '../editor/editor';
import { exportOsz } from '../export/osu';

export const MODS: [keyof Mods, string, string][] = [
  ['mirror','Mirror','Lanes flipped left to right'], ['random','Random','Lanes shuffled each play'],
  ['hidden','Hidden','Notes fade out before the hit line'], ['sudden','Sudden','Notes appear late, near the hit line']];

export function renderSelect(){
  const s = song!;
  if(!s.charts[selDiff]) setSelDiff('normal');
  $('#selName').textContent = s.name;
  $('#selMeta').textContent = `${fmtTime(s.an.duration)} · ~${Math.round(s.an.bpm)} BPM`;
  const hasVocals = s.an.vocal.score >= 0.3;
  $('#vocalRow').classList.toggle('show', hasVocals);
  $('#vocalSwitch').setAttribute('aria-checked', String(settings.vocalFocus));
  $('#vocalText').innerHTML = settings.vocalFocus
    ? '<b>Vocals detected.</b> Charts follow the singer: sung syllables come first and long notes become holds.'
    : '<b>Vocals detected.</b> Vocal focus is off, so charts follow the instruments.';
  // AI separation: offered when the setting is on, or shown as a status once used
  $('#aiRow').classList.toggle('show', settings.mlVocals || s.an.ml);
  $('#aiText').innerHTML = s.an.ml
    ? '<b>AI vocal separation used.</b> Vocals were isolated with a neural network before charting.'
    : '<b>Standard vocal detection.</b> Re-analyze with the AI model for cleaner vocal charts (takes about a minute).';
  $('#aiBtn').hidden = s.an.ml;
  const box = $('#diffs'); box.innerHTML = '';
  diffKeys().forEach((k, i) => {
    const D = diffInfo(k), c = s.charts[k], best = getBest(k);
    const b = document.createElement('button');
    b.className = 'diff' + (k===selDiff ? ' sel' : '');
    b.style.setProperty('--c', D.color);
    b.innerHTML = `<span class="key">${i+1}</span><div class="name">${D.name}</div>
      <div class="stars">★ ${c.stars.toFixed(1)}</div>
      <div class="meta">${c.notes.length} notes · ${c.holds} holds<br>${c.nps.toFixed(1)} notes/s${best ? `<br>Best: ${best.grade} · ${best.acc.toFixed(2)}%` : ''}</div>`;
    b.onclick = () => { setSelDiff(k); renderSelect(); };
    b.ondblclick = () => startGame();
    box.appendChild(b);
  });
  $('#editBtn').textContent = selDiff === 'custom' ? 'Edit custom chart' : `Edit ${diffInfo(selDiff).name} chart`;
  renderPractice();
}

export function renderPractice(){
  const s = song!, an = s.an, P = practice;
  $<HTMLInputElement>('#pSpeed').value = String(P.speed);
  $('#oPSpeed').textContent = P.speed.toFixed(2) + '×';
  $('#oPStart').textContent = P.start > 0 ? fmtTimeD(P.start) : 'Beginning';
  $<HTMLButtonElement>('#pStartReset').disabled = P.start <= 0;
  $('#oPLoop').textContent = P.loopEnd != null ? `${fmtTimeD(P.start)} → ${fmtTimeD(P.loopEnd)}, repeating` : 'Off';
  $<HTMLButtonElement>('#pLoopClear').disabled = P.loopEnd == null;
  const mods = $('#mods'); mods.innerHTML = '';
  for(const [k, label, desc] of MODS){
    const b = document.createElement('button');
    b.className = 'chip'; b.textContent = label; b.title = desc;
    b.setAttribute('aria-pressed', String(settings.mods[k]));
    b.onclick = () => {
      settings.mods[k] = !settings.mods[k];
      if(k === 'mirror' && settings.mods.mirror) settings.mods.random = false;
      if(k === 'random' && settings.mods.random) settings.mods.mirror = false;
      saveSettings(); renderPractice();
    };
    mods.appendChild(b);
  }
  const on = MODS.filter(([k]) => settings.mods[k]).map(m => m[1]);
  const parts: string[] = [];
  if(P.speed < 0.999) parts.push(P.speed.toFixed(2) + '×');
  if(P.start > 0) parts.push('from ' + fmtTime(P.start));
  if(P.loopEnd != null) parts.push('loop');
  $('#toolsSum').textContent = [...parts, ...on].join(' · ');
  $('#pracNote').textContent = practiceActive() ? 'Practice mode: scores from this run won\'t count as a personal best.' : '';
  $('#playBtn').textContent = practiceActive() ? 'Practice ▶' : 'Play ▶';
  const vs = an.vocal;
  const ev = an.events, bands = [0,0,0]; ev.forEach(e => bands[e.band]++);
  $('#anStats').textContent = `${an.bpm.toFixed(1)} BPM${an.tripletFeel ? ' · swing/triplet feel' : ''} · ${ev.length} rhythm events (low ${bands[0]}, mid ${bands[1]}, high ${bands[2]}) · ` +
    (vs.score >= 0.3 ? `vocals: ${vs.notes.length} sung notes, score ${vs.score.toFixed(2)}` : `no lead vocal found (score ${vs.score.toFixed(2)})`) +
    (an.ml ? ' · AI-separated' : '');
  drawTimeline();
}

$('#playBtn').onclick = () => startGame();
$('#vocalSwitch').onclick = () => {
  settings.vocalFocus = !settings.vocalFocus; saveSettings();
  const s = song!;
  for(const k in DIFFS) s.charts[k] = generateChart(s.an, k, { vocalFocus: settings.vocalFocus });
  renderSelect();
};
$('#aiBtn').onclick = async () => {
  const s = song!;
  $('#selErr').textContent = '';
  $('#loadName').textContent = s.name;
  show('loading');
  try{
    const { an, mlError, mlSkipped } = await analyzeSong(s.buffer, true);
    if(mlSkipped){ show('select'); return; }
    if(mlError){ show('select'); $('#selErr').textContent = `AI vocal separation didn't work: ${mlError}`; return; }
    s.an = an;
    const custom = s.charts.custom;
    s.charts = buildCharts(an);
    if(custom) s.charts.custom = custom;
    resetView();
    if(s.id) await Lib.putAnalysis(s.id, plainAnalysis(an), true).catch(() => {});
  }catch(err){ console.error(err); $('#selErr').textContent = 'Re-analysis failed. Your previous analysis is unchanged.'; }
  setProgress(1);
  renderSelect(); show('select');
};
$('#changeSong').onclick = () => show('menu');
$('#editBtn').onclick = () => openEditor(selDiff);
$('#exportBtn').onclick = async () => {
  const b = $<HTMLButtonElement>('#exportBtn');
  b.disabled = true; b.textContent = 'Exporting…';
  $('#selErr').textContent = '';
  try{ await exportOsz(song!); }
  catch(err: any){ console.error(err); $('#selErr').textContent = `Export failed: ${err && err.message || err}`; }
  b.disabled = false; b.textContent = 'Export to osu!';
};
$<HTMLInputElement>('#pSpeed').oninput = e => { practice.speed = +(e.target as HTMLInputElement).value; renderPractice(); };
$('#pStartReset').onclick = () => { practice.start = 0; practice.loopEnd = null; renderPractice(); };
$('#pLoopClear').onclick = () => { practice.loopEnd = null; renderPractice(); };
$('#tools').addEventListener('toggle', () => requestAnimationFrame(drawTimeline));
onShow('select', () => requestAnimationFrame(drawTimeline));
