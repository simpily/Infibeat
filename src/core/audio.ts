import { settings } from './settings';

export let audioCtx: AudioContext = null as unknown as AudioContext;
export let musicGain: GainNode = null as unknown as GainNode;
export function ensureAudio(){
  if(!audioCtx){
    audioCtx = new (window.AudioContext || (window as any).webkitAudioContext)();
    musicGain = audioCtx.createGain();
    musicGain.connect(audioCtx.destination);
  }
  musicGain.gain.value = settings.volume;
  if(audioCtx.state === 'suspended') audioCtx.resume();
  return audioCtx;
}
export function playHitSound(){
  if(!settings.hitsound || !audioCtx || settings.hitVolume <= 0) return;
  const t = audioCtx.currentTime;
  const o = audioCtx.createOscillator(), g = audioCtx.createGain();
  o.type = 'triangle';
  o.frequency.setValueAtTime(1800, t);
  o.frequency.exponentialRampToValueAtTime(600, t + 0.04);
  g.gain.setValueAtTime(settings.hitVolume * 0.5, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.06);
  o.connect(g).connect(audioCtx.destination);
  o.start(t); o.stop(t + 0.07);
}
/** Audio-context time of the sound reaching the speakers at a given performance.now() instant. */
export function ctxTimeAt(perf = performance.now()){
  if(audioCtx.getOutputTimestamp){
    const ts = audioCtx.getOutputTimestamp();
    const dt = (perf - (ts.performanceTime ?? 0))/1000;
    if((ts.performanceTime ?? 0) > 0 && dt > -0.05 && dt < 0.1) return (ts.contextTime ?? 0) + dt;
  }
  return audioCtx.currentTime - (audioCtx.outputLatency || audioCtx.baseLatency || 0);
}
