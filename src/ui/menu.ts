// Menu: uploading songs, the saved-song library, and the decode → (AI separation) → analysis flow.
import { $, fmtTime } from '../core/util';
import { settings } from '../core/settings';
import { audioCtx, ensureAudio } from '../core/audio';
import { analyzeBuffer } from '../workers/dsp';
import { separateVocals, cancelSeparation, type SepProgress } from '../ml/separate';
import { VOCAL_MODEL } from '../ml/model';
import { hydrate, ANALYSIS_VERSION, type Analysis } from '../analysis/analyze';
import { DIFFS, generateChart, chartStats, type Chart } from '../chart/generate';
import { Lib, plainAnalysis, type SongData } from '../data/library';
import { show, onShow, current, setSong, resetPractice, bestKeyFor, readBest, GRADE_COLOR, type Song } from './state';
import { renderSelect } from './select';

export function updateKeyHint(){ $('#keyHint').textContent = 'Keys: ' + settings.keys.map(k => k.label).join(' '); }

const fileInput = $<HTMLInputElement>('#file');
const drop = $('#drop');
fileInput.addEventListener('change', () => { const f = fileInput.files?.[0]; if(f) loadFile(f); fileInput.value = ''; });
const openPicker = () => { $('#uploadErr').textContent = ''; fileInput.click(); };
drop.addEventListener('click', openPicker);
drop.addEventListener('keydown', e => { if(e.code === 'Enter' || e.code === 'Space'){ e.preventDefault(); openPicker(); } });
// the whole menu screen accepts drops; a depth counter avoids flicker from child elements
let dragDepth = 0;
window.addEventListener('dragenter', e => { e.preventDefault(); if(current === 'menu' && ++dragDepth === 1) drop.classList.add('over'); });
window.addEventListener('dragleave', e => { e.preventDefault(); if(--dragDepth <= 0){ dragDepth = 0; drop.classList.remove('over'); } });
window.addEventListener('dragover', e => e.preventDefault());
window.addEventListener('drop', e => {
  e.preventDefault(); dragDepth = 0; drop.classList.remove('over');
  if(current !== 'menu') return;
  const f = e.dataTransfer?.files[0];
  if(f) loadFile(f);
});
function uploadError(msg: string){ $('#uploadErr').textContent = msg; show('menu'); }
export function setProgress(p: number, msg?: string){ $('#loadBar').style.transform = `scaleX(${p})`; if(msg) $('#loadStatus').textContent = msg; }

const mb = (b: number) => (b / 1048576).toFixed(1);
function sepMessage(m: SepProgress){
  if(m.stage === 'download') return [0.02 + 0.3*(m.p || 0), `Downloading the AI vocal model, one time only… ${mb(m.loaded || 0)} / ${mb(m.total || VOCAL_MODEL.bytes)} MB`] as const;
  if(m.stage === 'verify') return [0.33, 'Checking the AI model…'] as const;
  if(m.stage === 'load') return [0.35, 'Starting the AI model…'] as const;
  return [0.36 + 0.5*(m.p || 0), `Separating vocals with AI${m.backend === 'webgpu' ? ' (GPU)' : ''}… ${Math.round((m.p || 0)*100)}%`] as const;
}

/** Analyze a decoded song, optionally isolating the vocals with the ML model first.
 *  `mlSkipped` is true when the player pressed "Skip AI separation"; that isn't an error. */
export async function analyzeSong(buffer: AudioBuffer, useML: boolean): Promise<{ an: Analysis; mlError: string | null; mlSkipped: boolean }>{
  let stem: Float32Array | null = null, mlError: string | null = null, mlSkipped = false;
  if(useML){
    const skip = $<HTMLButtonElement>('#skipAI');
    skip.hidden = false; skip.disabled = false;
    try{
      setProgress(0.02, 'Preparing AI vocal separation…');
      stem = await separateVocals(buffer, m => { const [p, msg] = sepMessage(m); setProgress(p, msg); });
    }catch(err: any){
      if(err && err.name === 'AbortError') mlSkipped = true;
      else { console.warn('AI vocal separation failed', err); mlError = err && err.message ? err.message : String(err); }
    }
    skip.hidden = true;
  }
  const base = stem ? 0.86 : 0;
  const an = await analyzeBuffer(buffer, (p, msg) => setProgress(base + (1 - base)*p, msg), stem);
  return { an, mlError, mlSkipped };
}
$<HTMLButtonElement>('#skipAI').onclick = e => {
  (e.currentTarget as HTMLButtonElement).disabled = true;
  setProgress(0, 'Skipping AI separation…');
  cancelSeparation();
};

export function buildCharts(an: Analysis, custom?: SongData['custom']): Record<string, Chart>{
  const charts: Record<string, Chart> = {};
  for(const k in DIFFS) charts[k] = generateChart(an, k, { vocalFocus: settings.vocalFocus });
  if(custom && custom.notes.length) charts.custom = { ...chartStats(custom.notes), notes: custom.notes, vocalFocus: false, custom: true };
  return charts;
}

async function loadFile(file: File){
  ensureAudio();
  $('#uploadErr').textContent = '';
  if(file.type && !file.type.startsWith('audio/') && !/\.(mp3|wav|ogg|oga|m4a|aac|flac|opus|webm)$/i.test(file.name)){
    uploadError(`“${file.name}” isn't an audio file. Pick an MP3 (or wav, ogg, m4a).`); return;
  }
  const name = file.name.replace(/\.[^.]+$/, '');
  const ext = (file.name.match(/\.([^.]+)$/)?.[1] || 'mp3').toLowerCase();
  $('#loadName').textContent = name;
  show('loading'); setProgress(0, 'Decoding audio…');
  let buffer: AudioBuffer, bytes: ArrayBuffer;
  try{
    const ab = await file.arrayBuffer();
    bytes = ab.slice(0);                       // decodeAudioData detaches its input
    buffer = await audioCtx.decodeAudioData(ab);
  }catch(err){
    uploadError(`Couldn't decode “${file.name}”. The file may be damaged or in an unsupported format.`); return;
  }
  if(buffer.duration < 5){ uploadError('That clip is too short. Use a song at least 5 seconds long.'); return; }
  const id = `${name}|${file.size}`;
  let stored: SongData | undefined;
  try{ stored = await Lib.get(id); }catch(e){}
  try{ await openSong(buffer, name, { id, bytes, stored, ext }); }
  catch(err){ console.error(err); uploadError('Something went wrong while analyzing that song. Try another file.'); }
}

export async function loadFromLibrary(id: string){
  ensureAudio();
  $('#uploadErr').textContent = '';
  let rec: SongData | undefined;
  try{ rec = await Lib.get(id); }catch(e){}
  if(!rec){ uploadError("That song couldn't be found in your library."); renderLibrary(); return; }
  const name = id.slice(0, id.lastIndexOf('|'));
  $('#loadName').textContent = name;
  show('loading'); setProgress(0, 'Decoding audio…');
  let buffer: AudioBuffer;
  try{ buffer = await audioCtx.decodeAudioData(rec.bytes.slice(0)); }
  catch(e){ uploadError(`Couldn't decode “${name}”. You may need to remove it and add it again.`); return; }
  try{ await openSong(buffer, name, { id, stored: rec, ext: rec.ext || 'mp3' }); }
  catch(err){ console.error(err); uploadError('Something went wrong while analyzing that song.'); }
}

interface LibInfo { id?: string; bytes?: ArrayBuffer; stored?: SongData; ext?: string }
export async function openSong(buffer: AudioBuffer, name: string, lib: LibInfo = {}){
  ensureAudio();
  $('#loadName').textContent = name;
  show('loading');
  let an: Analysis, fresh = false, mlError: string | null = null;
  const st = lib.stored && lib.stored.analysis;
  if(st && st.version === ANALYSIS_VERSION && Math.abs(st.duration - buffer.duration) < 0.5){
    setProgress(1, 'Loading from your library…');
    an = hydrate(st);
  } else {
    ({ an, mlError } = await analyzeSong(buffer, settings.mlVocals));
    fresh = true;
  }
  const song: Song = { buffer, name, an, charts: buildCharts(an, lib.stored?.custom), id: lib.id || null, ext: lib.ext || 'wav', stretched: null };
  setSong(song);
  resetPractice();
  renderSelect(); show('select');
  if(mlError) $('#selErr').textContent = `AI vocal separation didn't work (${mlError}), so standard vocal detection was used.`;
  if(lib.id){
    const meta = { id: lib.id, name, duration: an.duration, bpm: an.bpm, vocal: an.vocal.score >= 0.3,
                   added: Date.now(), lastPlayed: Date.now(), ext: song.ext, ml: an.ml };
    try{
      if(lib.stored){
        await Lib.touch(lib.id);
        if(fresh) await Lib.putAnalysis(lib.id, plainAnalysis(an), an.ml);
      } else await Lib.save(meta, { id: lib.id, bytes: lib.bytes!, added: meta.added, ext: song.ext, analysis: plainAnalysis(an) });
      navigator.storage?.persist?.().catch(() => {});
    }catch(e){ console.warn('Could not save to library', e); }
  }
}
(window as any).__openSong = openSong; // handy for testing from the console

export async function renderLibrary(){
  let rows;
  try{ rows = await Lib.list(); }catch(e){ $('#libBox').hidden = true; return; }
  $('#libBox').hidden = rows.length === 0;
  $('#libInfo').textContent = rows.length ? `${rows.length} saved` : '';
  const ul = $('#libList'); ul.innerHTML = '';
  for(const r of rows){
    const li = document.createElement('li');
    const item = document.createElement('button');
    item.className = 'lib-item';
    const letters: Record<string,string> = { easy: 'E', normal: 'N', hard: 'H', expert: 'X', insane: 'I', master: 'M' };
    const grades = Object.keys(DIFFS).map(k => {
      const a = readBest(bestKeyFor(r.name, r.duration, k, false)), b = readBest(bestKeyFor(r.name, r.duration, k, true));
      const best = !a ? b : !b ? a : (a.score >= b.score ? a : b);
      return `<span title="${DIFFS[k].name}${best ? ': ' + best.grade : ': not played'}" style="${best ? `color:${GRADE_COLOR[best.grade]};border-color:${DIFFS[k].color}55` : ''}">${best ? best.grade : letters[k]}</span>`;
    }).join('');
    item.innerHTML = `<span class="txt"><span class="nm"></span><span class="mt">${fmtTime(r.duration)} · ~${Math.round(r.bpm)} BPM${r.vocal ? ' · vocals' : ''}${r.ml ? ' · AI' : ''}</span></span><span class="grades">${grades}</span>`;
    item.querySelector('.nm')!.textContent = r.name;
    item.onclick = () => loadFromLibrary(r.id);
    const del = document.createElement('button');
    del.className = 'lib-del'; del.textContent = 'Remove'; del.setAttribute('aria-label', `Remove ${r.name} from your songs`);
    let armed = 0;
    del.onclick = async () => {
      if(!armed){ del.classList.add('confirm'); del.textContent = 'Sure?'; armed = window.setTimeout(() => { armed = 0; del.classList.remove('confirm'); del.textContent = 'Remove'; }, 3000); return; }
      clearTimeout(armed);
      try{ await Lib.remove(r.id); }catch(e){}
      renderLibrary();
    };
    li.append(item, del); ul.appendChild(li);
  }
}
onShow('menu', renderLibrary);
updateKeyHint();
renderLibrary();
