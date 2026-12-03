// Export a song and its charts as an osu!mania 4K beatmap set (.osz).
import { median } from '../core/util';
import { Lib } from '../data/library';
import { diffInfo, diffKeys, type Song } from '../ui/state';
import type { Chart } from '../chart/generate';
import { makeZip, type ZipEntry } from './zip';

const OD: Record<string, number> = { easy: 5, normal: 6.5, hard: 7.5, expert: 8.5, insane: 9, master: 9.5, custom: 7 };
const HP: Record<string, number> = { easy: 6, normal: 7, hard: 7.5, expert: 8, insane: 8.5, master: 9, custom: 7.5 };

/** Split "Artist - Title" file names; otherwise the whole name is the title. */
export function parseName(name: string){
  const m = name.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  return m ? { artist: m[1].trim(), title: m[2].trim() } : { artist: 'Unknown', title: name.trim() || 'Untitled' };
}
const ascii = (s: string) => s.normalize('NFKD').replace(/[^\x20-\x7e]/g, '').replace(/\s+/g, ' ').trim();
const safeFile = (s: string) => s.replace(/[\\/:*?"<>|\x00-\x1f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 120) || 'Infibeat';
/** osu! column centres for 4 keys: 64, 192, 320, 448. */
export const columnX = (lane: number) => Math.floor((lane + 0.5) * 512 / 4);

interface Timing { offset: number; beatLen: number }
function timing(song: Song): Timing {
  const an = song.an, b = an.beats;
  const gaps: number[] = []; for(let i = 1; i < b.length; i++) gaps.push(b[i] - b[i-1]);
  const beatLen = (median(gaps) || an.beat) * 1000;
  // first downbeat, moved back by whole bars to at or before 0 so it covers every note (osu! allows negative offsets)
  let offset = (b[an.downPhase] ?? b[0] ?? 0) * 1000;
  while(offset > 0) offset -= beatLen*4;
  return { offset: Math.round(offset), beatLen };
}
function previewTime(song: Song){
  const fr = song.an.frames, I = fr.intensity;
  // the loudest stretch, averaged over ~8 s, starts the preview
  const win = Math.max(1, Math.round(8 * fr.sr / fr.H));
  let sum = 0, best = -1, at = 0;
  for(let i = 0; i < I.length; i++){
    sum += I[i]; if(i >= win) sum -= I[i - win];
    if(i >= win - 1 && sum > best){ best = sum; at = i - win + 1; }
  }
  return Math.max(0, Math.round(at * fr.H / fr.sr * 1000));
}

export function osuFile(song: Song, key: string, chart: Chart, audioName: string, t = timing(song)){
  const { artist, title } = parseName(song.name);
  const version = diffInfo(key).name;
  const lines = [
    'osu file format v14', '',
    '[General]', `AudioFilename: ${audioName}`, 'AudioLeadIn: 0', `PreviewTime: ${previewTime(song)}`, 'Countdown: 0',
    'SampleSet: Soft', 'StackLeniency: 0.7', 'Mode: 3', 'LetterboxInBreaks: 0', 'SpecialStyle: 0', 'WidescreenStoryboard: 0', '',
    '[Editor]', 'DistanceSpacing: 1', 'BeatDivisor: 4', 'GridSize: 4', 'TimelineZoom: 1', '',
    '[Metadata]', `Title:${ascii(title) || 'Untitled'}`, `TitleUnicode:${title}`, `Artist:${ascii(artist) || 'Unknown'}`, `ArtistUnicode:${artist}`,
    'Creator:Infibeat', `Version:${version}`, 'Source:', `Tags:infibeat generated${song.an.ml ? ' ai-vocals' : ''}`, 'BeatmapID:0', 'BeatmapSetID:-1', '',
    '[Difficulty]', `HPDrainRate:${HP[key] ?? 7}`, 'CircleSize:4', `OverallDifficulty:${OD[key] ?? 7}`, 'ApproachRate:5',
    'SliderMultiplier:1.4', 'SliderTickRate:1', '',
    '[Events]', '//Background and Video events', '//Break Periods', '',
    '[TimingPoints]', `${t.offset},${t.beatLen.toFixed(6)},4,2,0,40,1,0`, '',
    '[HitObjects]',
  ];
  for(const n of [...chart.notes].sort((a, b) => a.t - b.t)){
    const x = columnX(n.lane), ms = Math.round(n.t * 1000);
    if(n.end != null && n.end > n.t) lines.push(`${x},192,${ms},128,0,${Math.round(n.end * 1000)}:0:0:0:0:`);
    else lines.push(`${x},192,${ms},1,0,0:0:0:0:`);
  }
  return { name: `${safeFile(`${artist} - ${title} (Infibeat) [${version}]`)}.osu`, text: lines.join('\r\n') + '\r\n' };
}

/** 16-bit PCM WAV, used when the original file isn't stored (e.g. songs opened from the console). */
export function encodeWav(buf: AudioBuffer){
  const ch = Math.min(2, buf.numberOfChannels), n = buf.length, sr = buf.sampleRate;
  const out = new DataView(new ArrayBuffer(44 + n * ch * 2));
  const str = (o: number, s: string) => { for(let i = 0; i < s.length; i++) out.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); out.setUint32(4, 36 + n*ch*2, true); str(8, 'WAVE'); str(12, 'fmt ');
  out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, ch, true); out.setUint32(24, sr, true);
  out.setUint32(28, sr*ch*2, true); out.setUint16(32, ch*2, true); out.setUint16(34, 16, true); str(36, 'data'); out.setUint32(40, n*ch*2, true);
  const data = Array.from({ length: ch }, (_, c) => buf.getChannelData(c));
  let o = 44;
  for(let i = 0; i < n; i++) for(let c = 0; c < ch; c++){
    const v = Math.max(-1, Math.min(1, data[c][i])); out.setInt16(o, v < 0 ? v * 0x8000 : v * 0x7fff, true); o += 2;
  }
  return new Uint8Array(out.buffer);
}

export async function buildOsz(song: Song){
  let audio: Uint8Array | null = null, ext = song.ext || 'mp3';
  if(song.id){ try{ const rec = await Lib.get(song.id); if(rec){ audio = new Uint8Array(rec.bytes); ext = rec.ext || ext; } }catch(e){} }
  if(!audio){ audio = encodeWav(song.buffer); ext = 'wav'; }
  const audioName = `audio.${ext}`, enc = new TextEncoder(), t = timing(song);
  const entries: ZipEntry[] = [{ name: audioName, data: audio }];
  for(const k of diffKeys()){
    const c = song.charts[k]; if(!c || !c.notes.length) continue;
    const f = osuFile(song, k, c, audioName, t);
    entries.push({ name: f.name, data: enc.encode(f.text) });
  }
  const { artist, title } = parseName(song.name);
  return { blob: makeZip(entries), filename: `${safeFile(`${artist} - ${title}`)}.osz` };
}

export async function exportOsz(song: Song){
  const { blob, filename } = await buildOsz(song);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
