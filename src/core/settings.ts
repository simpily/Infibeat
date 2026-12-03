import { clone } from './util';

export interface KeyBind { code: string; label: string }
export interface Mods { mirror: boolean; random: boolean; hidden: boolean; sudden: boolean }
export interface Settings {
  keys: KeyBind[]; speed: number; offset: number; volume: number; hitsound: boolean; hitVolume: number;
  vocalFocus: boolean; errorBar: boolean; mods: Mods; mlVocals: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  keys: [{code:'KeyD',label:'D'},{code:'KeyF',label:'F'},{code:'KeyJ',label:'J'},{code:'KeyK',label:'K'}],
  speed: 6, offset: 0, volume: 0.8, hitsound: true, hitVolume: 0.35, vocalFocus: true,
  errorBar: true, mods: { mirror: false, random: false, hidden: false, sudden: false },
  mlVocals: false,
};

// the game used to be called Beatdrop: carry saved settings and best scores over to the new keys
try{
  for(const k of Object.keys(localStorage)){
    if(!k.startsWith('beatdrop.')) continue;
    const nk = 'infibeat.' + k.slice(9);
    if(localStorage.getItem(nk) === null) localStorage.setItem(nk, localStorage.getItem(k)!);
    localStorage.removeItem(k);
  }
}catch(e){}

function loadSettings(): Settings {
  try{
    const s = JSON.parse(localStorage.getItem('infibeat.settings') || 'null');
    if(s) return {...clone(DEFAULT_SETTINGS), ...s, mods: {...DEFAULT_SETTINGS.mods, ...(s.mods||{})},
                  keys: Array.isArray(s.keys) && s.keys.length===4 ? s.keys : clone(DEFAULT_SETTINGS.keys)};
  }catch(e){}
  return clone(DEFAULT_SETTINGS);
}
/** One shared object: modules mutate it in place, so everyone sees the same settings. */
export const settings: Settings = loadSettings();
export function saveSettings(){ try{ localStorage.setItem('infibeat.settings', JSON.stringify(settings)); }catch(e){} }
export function resetSettings(){ Object.assign(settings, clone(DEFAULT_SETTINGS)); saveSettings(); }
export function laneForCode(code: string){ return settings.keys.findIndex(k => k.code === code); }
export function keyLabel(e: KeyboardEvent){
  if(e.code.startsWith('Key')) return e.code.slice(3);
  if(e.code.startsWith('Digit')) return e.code.slice(5);
  if(e.code.startsWith('Numpad')) return 'N' + e.code.slice(6);
  const map: Record<string,string> = {Space:'Spc',Semicolon:';',Quote:"'",Comma:',',Period:'.',Slash:'/',BracketLeft:'[',BracketRight:']',
    Backslash:'\\',Minus:'-',Equal:'=',Backquote:'`',ShiftLeft:'LShf',ShiftRight:'RShf',ArrowLeft:'←',ArrowRight:'→',ArrowUp:'↑',ArrowDown:'↓'};
  return map[e.code] || (e.key.length===1 ? e.key.toUpperCase() : e.code.slice(0,4));
}
