// Shared app state. Other modules read these live bindings directly and change them through the setters.
import type { Analysis } from '../analysis/analyze';
import { DIFFS, type Chart, type DiffDef } from '../chart/generate';
import { $$ } from '../core/util';

export interface Song {
  buffer: AudioBuffer; name: string; an: Analysis; charts: Record<string, Chart>;
  id: string | null; ext: string; stretched: { speed: number; buf: AudioBuffer } | null;
}
export interface Practice { speed: number; start: number; loopEnd: number | null }

export let song: Song | null = null;
export let selDiff = 'normal';
export let practice: Practice = { speed: 1, start: 0, loopEnd: null };
export let current = 'menu';

export const CUSTOM_DIFF: DiffDef = { name: 'Custom', level: 4, nps: 0, minGap: 0, jackGap: 0, chord: 0, chordGap: 0, triple: 0,
  holdMin: 0, holdDuring: 'any', alt: 0, maxHold: 0, color: '#b388ff' };
export const diffInfo = (k: string) => DIFFS[k] || CUSTOM_DIFF;
/** Difficulties offered for the current song: the generated four, plus an edited chart if there is one. */
export const diffKeys = () => [...Object.keys(DIFFS), ...(song && song.charts.custom ? ['custom'] : [])];

export function setSong(s: Song | null){ song = s; }
export function setSelDiff(k: string, persist = true){
  selDiff = k;
  if(persist && DIFFS[k]) try{ localStorage.setItem('infibeat.diff', k); }catch(e){}
}
export function resetPractice(){ practice = { speed: 1, start: 0, loopEnd: null }; }
export const practiceActive = () => practice.speed < 0.999 || practice.start > 0 || practice.loopEnd != null;

try{ const d = localStorage.getItem('infibeat.diff'); if(d && DIFFS[d]) selDiff = d; }catch(e){}

const showHooks: Record<string, () => void> = {};
/** Run `fn` every time the screen `id` is shown. */
export function onShow(id: string, fn: () => void){ showHooks[id] = fn; }
export function show(id: string){
  $$('.screen').forEach(s => { if(!s.classList.contains('overlay-screen')) s.classList.toggle('active', s.id === id); });
  current = id;
  showHooks[id]?.();
}

export const GRADE_COLOR: Record<string,string> = {SS:'#7df9ff',S:'#ffcf4d',A:'#5ef0a0',B:'#4dd2ff',C:'#b388ff',D:'#ff4d6a'};
export const bestKeyFor = (name: string, dur: number, diff: string, vf: boolean) => `infibeat.best.${name}|${Math.round(dur)}|${diff}${vf ? '|v' : ''}`;
export function bestKey(diff: string){
  const s = song!;
  if(diff === 'custom') return `infibeat.best.${s.name}|${Math.round(s.an.duration)}|custom`;
  return bestKeyFor(s.name, s.an.duration, diff, s.charts[diff].vocalFocus);
}
export const readBest = (k: string) => { try{ return JSON.parse(localStorage.getItem(k) || 'null'); }catch(e){ return null; } };
export function getBest(diff: string){ return readBest(bestKey(diff)); }
