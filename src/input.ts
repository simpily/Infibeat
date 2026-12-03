// Global keyboard routing between overlays, the editor and the game, plus touch/mouse lanes.
import { laneForCode } from './core/settings';
import { current, selDiff, setSelDiff, show, diffKeys } from './ui/state';
import { rebindKey, rebindLane, settingsOpen, closeSettings } from './ui/settingsPanel';
import { calOpen, closeCalib, calTap } from './ui/calibration';
import { renderSelect } from './ui/select';
import { G, cv, layout, press, release, songTime, startGame, pauseGame, resumeGame } from './game/game';
import { editorKey } from './editor/editor';

window.addEventListener('keydown', e => {
  if(rebindLane >= 0 && settingsOpen()){ rebindKey(e); return; }
  if(calOpen()){
    if(e.code === 'Escape'){ closeCalib(); return; }
    if(e.repeat || e.code === 'Tab' || e.code === 'Enter') return;
    e.preventDefault(); calTap(e.timeStamp); return;
  }
  if(settingsOpen()){ if(e.code === 'Escape') closeSettings(); return; }

  if(current === 'game' && G && !G.over){
    if(e.code === 'Escape'){ e.preventDefault(); G.paused ? resumeGame() : pauseGame(); return; }
    if(G.paused) return;
    const lane = laneForCode(e.code);
    if(lane < 0) return;
    e.preventDefault();
    if(e.repeat || G.keys[lane]) return;
    press(lane, songTime(e.timeStamp));
    return;
  }
  if(current === 'editor'){ editorKey(e); return; }
  const target = e.target as HTMLElement;
  if(current === 'select'){
    // let focused controls (sliders, buttons, the practice toggle) handle their own keys
    if(target.closest && target.closest('input, button, summary, select') && /^(Enter|Space|Arrow)/.test(e.code)) return;
    const keys = diffKeys();
    const idx = ['Digit1','Digit2','Digit3','Digit4','Digit5'].indexOf(e.code);
    if(idx >= 0 && idx < keys.length){ setSelDiff(keys[idx]); renderSelect(); }
    else if(e.code === 'ArrowRight' || e.code === 'ArrowLeft'){
      const i = keys.indexOf(selDiff) + (e.code === 'ArrowRight' ? 1 : -1);
      setSelDiff(keys[(i+keys.length)%keys.length]); renderSelect();
    }
    else if(e.code === 'Enter'){ e.preventDefault(); startGame(); }
    else if(e.code === 'Escape') show('menu');
  } else if(current === 'results'){
    if(e.code === 'Enter'){ e.preventDefault(); startGame(); }
    else if(e.code === 'Escape'){ renderSelect(); show('select'); }
  }
});
window.addEventListener('keyup', e => {
  if(current !== 'game' || !G || G.over || G.paused) return;
  const lane = laneForCode(e.code);
  if(lane < 0) return;
  release(lane, songTime(e.timeStamp));
});
window.addEventListener('blur', () => { if(current === 'game') pauseGame(); });

// touch / mouse: tap lanes on the canvas
const pointerLane = new Map<number, number>();
cv.addEventListener('pointerdown', e => {
  if(!G || G.paused || G.over) return;
  const { x0, lw } = layout();
  const lane = Math.floor((e.clientX - x0) / lw);
  if(lane < 0 || lane > 3 || G.keys[lane]) return;
  pointerLane.set(e.pointerId, lane);
  press(lane, songTime(e.timeStamp));
});
const endPointer = (e: PointerEvent) => {
  const lane = pointerLane.get(e.pointerId);
  if(lane === undefined) return;
  pointerLane.delete(e.pointerId);
  if(G && !G.paused && !G.over) release(lane, songTime(e.timeStamp));
};
cv.addEventListener('pointerup', endPointer);
cv.addEventListener('pointercancel', endPointer);
