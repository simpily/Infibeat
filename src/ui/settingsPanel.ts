// Settings overlay: key rebinding, sliders, toggles and the AI model status.
import { $, $$ } from '../core/util';
import { settings, saveSettings, resetSettings, keyLabel, laneForCode } from '../core/settings';
import { musicGain, ensureAudio, playHitSound } from '../core/audio';
import { modelIsCached, deleteModel } from '../ml/separate';
import { VOCAL_MODEL } from '../ml/model';
import { song, current } from './state';
import { renderSelect } from './select';
import { updateKeyHint } from './menu';
import { laneColor } from '../game/game';

export let rebindLane = -1;
const input = (id: string) => $<HTMLInputElement>(id);

export function renderSettings(){
  const kb = $('#keyBtns'); kb.innerHTML = '';
  settings.keys.forEach((k, i) => {
    const b = document.createElement('button');
    b.className = 'keybtn' + (rebindLane===i ? ' wait' : '');
    b.textContent = rebindLane===i ? '?' : k.label;
    b.setAttribute('aria-label', `Lane ${i+1} key: ${k.label}. Click to rebind.`);
    b.style.color = rebindLane===i ? '' : laneColor(i);
    b.onclick = () => { rebindLane = rebindLane===i ? -1 : i; renderSettings(); };
    kb.appendChild(b);
  });
  input('#sSpeed').value = String(settings.speed); $('#oSpeed').textContent = settings.speed.toFixed(1);
  input('#sOffset').value = String(settings.offset); $('#oOffset').textContent = (settings.offset>0?'+':'') + settings.offset + ' ms';
  input('#sVol').value = String(settings.volume); $('#oVol').textContent = Math.round(settings.volume*100) + '%';
  input('#sHitVol').value = String(settings.hitVolume); input('#sHit').checked = settings.hitsound;
  input('#sErrBar').checked = settings.errorBar;
  input('#sML').checked = settings.mlVocals;
  updateKeyHint();
  renderModelRow();
}
async function renderModelRow(){
  const cached = await modelIsCached();
  $('#mlModelRow').hidden = !cached;
  $('#mlModelText').textContent = `${VOCAL_MODEL.name} is downloaded (${(VOCAL_MODEL.bytes/1048576).toFixed(0)} MB, stored in this browser).`;
  $('#mlText').textContent = cached
    ? 'Uses a neural network to isolate the singer before charting new songs. Slower, more accurate vocals.'
    : `Uses a neural network to isolate the singer before charting new songs. The model (${(VOCAL_MODEL.bytes/1048576).toFixed(0)} MB) downloads from Hugging Face the first time.`;
}

/** Key handling while rebinding; returns true when the key was used. */
export function rebindKey(e: KeyboardEvent){
  if(rebindLane < 0) return false;
  e.preventDefault();
  if(e.code !== 'Escape'){
    const label = keyLabel(e);
    const other = laneForCode(e.code);
    if(other >= 0 && other !== rebindLane) settings.keys[other] = settings.keys[rebindLane]; // swap
    settings.keys[rebindLane] = { code: e.code, label };
    saveSettings();
  }
  rebindLane = -1; renderSettings();
  return true;
}

export function openSettings(){ rebindLane = -1; renderSettings(); $('#settings').classList.add('active'); }
export function closeSettings(){ rebindLane = -1; $('#settings').classList.remove('active'); saveSettings(); if(current==='select' && song) renderSelect(); }
export const settingsOpen = () => $('#settings').classList.contains('active');

$$('[data-open-settings]').forEach(b => b.onclick = openSettings);
$('#closeSettings').onclick = closeSettings;
$('#settings').addEventListener('click', e => { if((e.target as HTMLElement).id === 'settings') closeSettings(); });
input('#sSpeed').oninput = () => { settings.speed = +input('#sSpeed').value; renderSettings(); };
input('#sOffset').oninput = () => { settings.offset = +input('#sOffset').value; renderSettings(); };
input('#sVol').oninput = () => { settings.volume = +input('#sVol').value; if(musicGain) musicGain.gain.value = settings.volume; renderSettings(); };
input('#sHitVol').oninput = () => { settings.hitVolume = +input('#sHitVol').value; ensureAudio(); playHitSound(); };
input('#sHit').onchange = () => { settings.hitsound = input('#sHit').checked; };
input('#sErrBar').onchange = () => { settings.errorBar = input('#sErrBar').checked; };
input('#sML').onchange = () => { settings.mlVocals = input('#sML').checked; saveSettings(); };
$('#mlRemove').onclick = async () => { await deleteModel(); renderModelRow(); };
$('#resetSettings').onclick = () => { resetSettings(); if(musicGain) musicGain.gain.value = settings.volume; renderSettings(); };
