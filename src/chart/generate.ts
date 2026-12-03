import { clamp, locateBeat, mulberry32, quantile } from '../core/util';
import type { Analysis } from '../analysis/analyze';

export interface ChartNote { t: number; lane: number; end?: number; v?: number }
export interface Chart { notes: ChartNote[]; nps: number; peak: number; stars: number; holds: number; vocalFocus: boolean; custom?: boolean }

/* ---------------- Chart generation ----------------
   1. pick which musical events become notes: each bar gets a note budget from the
      difficulty's target density × how loud/intense that section is; within a bar the
      most important events win (onset strength × metrical weight: downbeats > beats >
      8ths > 16ths), restricted to the grid resolution the difficulty allows.
   2. accents (strong hits on strong beats, section drops) become chords.
   3. sustained sounds become holds.
   4. lanes follow the melody's pitch contour (higher → right), with costs that keep
      it playable: no fast jacks, hand alternation in streams, balanced lane usage,
      no endless trills, and repeated rhythms get repeated patterns.
   In songs with vocals (centre-channel pitch tracking finds a singer), sung syllables
   are prioritised, long sung notes become holds, and the lanes follow the voice.
   Bars whose harmony + rhythm repeat an earlier bar reuse its lanes (choruses match). */
export interface DiffDef { name: string; level: number; nps: number; minGap: number; jackGap: number; chord: number; chordGap: number;
  triple: number; holdMin: number; holdDuring: string; alt: number; maxHold: number; color: string;
  /** Star rating to aim for: the note budget is scaled per song until the chart lands near it. */
  target?: number;
  /** Fill loud bars with grid notes when the song has too few onsets: 2 = 8ths, 4 = 16ths. */
  fill?: number;
  /** 0..1: how much the note budget ignores quiet/loud sections (1 = same density everywhere). */
  flat?: number;
  /** Weakest onset strength that can become a note (default 0.04). */
  minS?: number }
export const DIFFS: Record<string, DiffDef> = {
  easy:   {name:'Easy',   level:1, nps:1.4, minGap:0.34, jackGap:0.40, chord:0,    chordGap:9,    triple:0,    holdMin:1.0,  holdDuring:'none', alt:0,   maxHold:0.5,  color:'#5ef0a0'},
  normal: {name:'Normal', level:2, nps:2.5, minGap:0.19, jackGap:0.28, chord:0.05, chordGap:0.30, triple:0,    holdMin:0.9,  holdDuring:'none', alt:0.5, maxHold:0.45, color:'#4dd2ff'},
  hard:   {name:'Hard',   level:4, nps:4.3, minGap:0.115,jackGap:0.19, chord:0.10, chordGap:0.18, triple:0,    holdMin:0.75, holdDuring:'hand', alt:1.0, maxHold:0.35, color:'#ffb74d'},
  expert: {name:'Expert', level:5, nps:6.8, minGap:0.075,jackGap:0.14, chord:0.15, chordGap:0.12, triple:0.03, holdMin:0.6,  holdDuring:'any',  alt:0.7, maxHold:0.35, color:'#ff4d8d',
           target:5},
  insane: {name:'Insane', level:6, nps:8.5, minGap:0.07, jackGap:0.125,chord:0.24, chordGap:0.10, triple:0.05, holdMin:0.55, holdDuring:'any',  alt:0.8, maxHold:0.3,  color:'#e255ff',
           target:6.5, fill:4, flat:0.35, minS:0.02},
  master: {name:'Master', level:7, nps:11,  minGap:0.065,jackGap:0.115,chord:0.34, chordGap:0.085,triple:0.09, holdMin:0.5,  holdDuring:'any',  alt:0.9, maxHold:0.3,  color:'#ff3b3b',
           target:8,   fill:4, flat:0.6,  minS:0},
};

export function generateChart(an: Analysis, diffKey: string, opts: { vocalFocus?: boolean } = {}): Chart {
  const D = DIFFS[diffKey];
  if(D.target == null) return buildChart(an, diffKey, opts, 1);
  // Tiers with a star target: bisect the density multiplier. Stars rise with the multiplier until the
  // song runs out of material, so this lands on the target or on the densest chart available.
  let lo = 0.35, hi = 3.2, best = buildChart(an, diffKey, opts, 1);
  const score = (c: Chart) => Math.abs(c.stars - D.target!) + (c.stars > D.target! + 0.3 ? 1 : 0);
  for(let it = 0; it < 8; it++){
    const m = Math.sqrt(lo*hi), c = buildChart(an, diffKey, opts, m);
    if(score(c) < score(best)) best = c;
    if(c.stars < D.target) lo = m; else hi = m;
  }
  return best;
}

function buildChart(an: Analysis, diffKey: string, opts: { vocalFocus?: boolean }, mult: number): Chart {
  const D = DIFFS[diffKey];
  let h = 0; for(const c of diffKey) h = (h*31 + c.charCodeAt(0)) | 0;
  const rng = mulberry32(an.seed ^ h);
  const B = an.beats;
  const beatAt = i => B[clamp(i, 0, B.length-1)];
  const beatLenAt = i => { const L = beatAt(i+1) - beatAt(i); return L > 0 ? L : an.beat; };
  // vocal focus: in songs with a singer, the chart follows the vocal line first
  const VF = opts.vocalFocus !== false && an.vocal && an.vocal.score >= 0.3;

  // --- 1. selection ---
  const allowed = e => {
    if(VF && e.vocal){   // sung syllables are allowed one grid step finer than instruments
      if(D.level === 1) return e.level <= 2 || (e.level === 3 && an.tripletFeel);
      if(D.level === 2) return e.level <= 4;
      return true;
    }
    return e.level === 1 ||
      (e.level === 2 && (D.level >= 2 || an.beat > 0.6)) ||
      (e.level === 3 && (D.level >= 4 || (D.level === 2 && an.tripletFeel))) ||
      (e.level === 4 && D.level >= 4) ||
      (e.level === 8 && D.level >= 5);
  };
  const importance = e => {
    let v = Math.pow(e.sNorm, 0.8) * (0.3 + 0.7*e.w);
    if(VF){
      if(e.vocal) v = Math.max(v, (0.55 + 0.45*e.vsNorm) * (0.7 + 0.3*e.w)) * 1.6;
      else if(an.vocalAt(e.t)) v *= 0.45;      // accompaniment steps back while someone is singing
    }
    return v;
  };
  const cands = an.events.filter(e => e.t > 0.3 && e.t < an.duration - 0.1 && (e.sNorm >= (D.minS ?? 0.04) || (VF && e.vocal)) && allowed(e))
    .map(e => ({...e, imp: importance(e)}));
  const bars = new Map();
  for(const e of cands){ const g = Math.floor((e.beat - an.downPhase)/4); if(!bars.has(g)) bars.set(g, []); bars.get(g).push(e); }
  // grid fill (top tiers): in loud bars, empty 8th/16th slots become low-priority candidates, so songs
  // with sparse onsets can still carry dense streams. Real onsets always win the budget first.
  if(D.fill){
    const taken = new Set<string | number>(an.events.map(e => e.key));
    const slots = an.tripletFeel ? [0, 4, 8] : D.fill >= 4 ? [0, 3, 6, 9] : [0, 6];
    const first = Math.floor((B.findIndex(b => b > 0.3) - an.downPhase) / 4), last = Math.floor((locateBeat(B, an.duration - 0.2) - an.downPhase) / 4);
    for(let g = Math.max(0, first); g <= last; g++){
      for(let k = 0; k < 4; k++){
        const bi = g*4 + an.downPhase + k, L = beatLenAt(bi);
        for(const p12 of slots){
          const key = bi*12 + p12, t = beatAt(bi) + p12/12*L;
          if(taken.has(key) || t < 0.3 || t > an.duration - 0.2) continue;
          const I = an.intensityAt(t);
          if(I < 0.25) continue;
          const level = p12 === 0 ? 1 : p12 === 6 ? 2 : (p12 === 4 || p12 === 8) ? 3 : 4;
          const w = level === 1 ? (k === 0 ? 1 : k === 2 ? 0.85 : 0.75) : level === 2 ? 0.5 : level === 3 ? 0.42 : 0.3;
          const ev = { t, rawT: t, beat: bi, p12, level, barPos: k, w, key, s: 0, sNorm: 0.05, band: level <= 2 ? 0 : 2,
                       bl: 0, bm: 0, bh: 0, pitch: null, sustain: 0, vocal: false, fill: true, imp: 0.012 * (0.3 + 0.7*w) * I };
          if(!bars.has(g)) bars.set(g, []);
          bars.get(g).push(ev);
        }
      }
    }
  }
  const acc: any[] = [];
  const insAt = t => { let lo=0, hi=acc.length; while(lo<hi){ const m=(lo+hi)>>1; if(acc[m].t<t) lo=m+1; else hi=m; } return lo; };
  let carry = 0;
  for(const g of [...bars.keys()].sort((a,b)=>a-b)){
    const evs = bars.get(g);
    const b0 = beatAt(g*4 + an.downPhase), b1 = beatAt(g*4 + an.downPhase + 4);
    const barDur = b1 > b0 ? b1 - b0 : 4*an.beat;
    const I = an.intensityAt((b0+b1)/2), flat = D.flat ?? 0;
    const exact = D.nps * mult * barDur * ((1 - flat)*(0.3 + 0.95*I) + flat*(0.8 + 0.4*I)) + carry;
    let budget = Math.max(0, Math.round(exact));
    carry = clamp(exact - budget, -1, 1);
    if(!budget && evs.some(e => (e.level === 1 && e.sNorm > 0.5) || (VF && e.vocal))) budget = 1;
    evs.sort((a,b) => b.imp - a.imp);
    let taken = 0;
    for(const e of evs){
      if(taken >= budget) break;
      const i = insAt(e.t);
      if(i > 0 && e.t - acc[i-1].t < D.minGap) continue;
      if(i < acc.length && acc[i].t - e.t < D.minGap) continue;
      acc.splice(i, 0, e); taken++;
    }
  }
  const steps = acc.map(e => {
    const s = {...e, n: 1, hold: 0};
    s.bar = Math.floor((e.beat - an.downPhase)/4);
    s.pos = e.level === 8 ? null : (e.beat - an.downPhase - 4*s.bar)*12 + e.p12;
    // which pitch drives the lanes: the voice while singing, instruments otherwise
    if(VF && e.vocal){ s.lp = e.vPitch; s.src = 1; }
    else if(VF && an.vocalAt(e.t)){ s.lp = null; s.src = 0; }
    else { s.lp = e.pitch; s.src = 0; }
    return s;
  });

  // --- 2. chords on accents ---
  if(D.chord > 0 && steps.length){
    let lastBoost = -99;
    for(const s of steps){
      const both = Math.min(s.bl, s.bh) / (Math.max(s.bl, s.bh) + 1e-6);   // kick + cymbal together
      s.accent = s.sNorm * (0.35 + 0.65*s.w) * (1 + 0.5*both);
      if(s.level === 1 && s.barPos === 0 && s.t - lastBoost > 8*an.beat &&
         an.intensityAt(s.t + 0.5) - an.intensityAt(s.t - 3) > 0.18){ s.accent *= 2; lastBoost = s.t; }   // section drop
    }
    const sorted = steps.map(s=>s.accent).sort((a,b)=>a-b);
    // calibrated tiers get more chords as well as more notes: on slow songs chords are where the extra
    // difficulty has to come from, since even a full 16th grid is only ~6 notes/s at 95 BPM
    const cm = D.target != null ? Math.pow(Math.max(1, mult), 0.8) : 1;
    const chordFrac = Math.min(0.65, D.chord*cm), tripleFrac = Math.min(0.22, D.triple*cm);
    const thr = quantile(sorted, 1 - chordFrac), thr3 = tripleFrac ? quantile(sorted, 1 - tripleFrac) : Infinity;
    steps.forEach((s, i) => {
      const gp = i ? s.t - steps[i-1].t : 9, gn = i+1 < steps.length ? steps[i+1].t - s.t : 9;
      if(s.accent >= thr && gp >= D.chordGap && gn >= D.chordGap) s.n = s.accent >= thr3 ? 3 : 2;
    });
  }

  // --- 3. holds: sustained sounds, and especially long sung notes ---
  let holdCount = 0;
  steps.forEach((s, i) => {
    if(s.drop) return;
    const sung = VF && s.vocal;
    if(s.n > 1 || (!sung && s.band === 2) || holdCount > D.maxHold*steps.length) return;
    const bl = beatLenAt(s.beat);
    const sus = sung ? s.vEnd - s.rawT : s.sustain;
    if(sus < Math.max(sung ? 0.3 : 0.35, (sung ? 0.7 : 1)*D.holdMin*bl)) return;
    let end = s.rawT + sus;
    const bi = locateBeat(B, end), L = beatLenAt(bi);
    end = B[bi] + Math.floor((end - B[bi]) / L * 2) / 2 * L;            // snap down to an 8th
    end = Math.min(end, s.t + 5);
    const gapAfter = Math.max(0.18, bl*0.5);
    if(D.holdDuring === 'none'){
      // a held sung note owns the moment: on easy/normal the accompaniment under it is dropped
      let j = i+1; while(j < steps.length && (steps[j].drop || (sung && !steps[j].vocal && steps[j].t < end + gapAfter))) j++;
      const nt = j < steps.length ? steps[j].t : an.duration;
      end = Math.min(end, nt - gapAfter);
      if(end - s.t < Math.max(0.3, bl*0.75)) return;
      for(let q=i+1; q<j; q++) steps[q].drop = true;
    }
    if(end - s.t >= Math.max(0.3, bl*0.75)){ s.hold = end; holdCount++; }
  });
  for(let i=steps.length-1; i>=0; i--) if(steps[i].drop) steps.splice(i, 1);

  // --- 4. lanes ---
  const hand = l => l < 2 ? 0 : 1;
  const lastT = [-9,-9,-9,-9], freeAt = [-9,-9,-9,-9];
  let activeHold: any = null, prevLanes: any[] = [], prevT = -9;
  const target = [1.5, 1.5];                                             // contour position per source
  const prevP = [null, null];                                            // last pitch per source (instrument, voice)
  const range = [[an.pitchLo, (an.pitchHi - an.pitchLo) || 1], [an.vocal.lo, (an.vocal.hi - an.vocal.lo) || 1]];
  const hist: any[] = [], memory = new Map(), notes: any[] = [];
  const sign = d => d > 0.15 ? '+' : d < -0.15 ? '-' : '=';

  // repeated sections: a bar whose harmony (chroma) and rhythm match an earlier bar reuses its lanes,
  // so a returning chorus plays the same way
  const barInfo = new Map();
  for(const s of steps){
    if(!barInfo.has(s.bar)){
      const b0 = beatAt(s.bar*4 + an.downPhase), b1 = beatAt(s.bar*4 + an.downPhase + 4);
      barInfo.set(s.bar, { chroma: an.chromaOf(b0, b1), rhythm: new Set(), lanes: new Map() });
    }
    if(s.pos != null) barInfo.get(s.bar).rhythm.add(s.pos + (s.n > 1 ? 'c' : '') + (s.hold ? 'h' : ''));
  }
  const findTwin = g => {
    const me = barInfo.get(g); let bestB = null, bestSc = 0;
    for(const [j, o] of barInfo){
      if(j >= g || !o.lanes.size) continue;
      let dot = 0; for(let c=0;c<12;c++) dot += me.chroma[c]*o.chroma[c];
      if(dot < 0.9) continue;
      let inter = 0; for(const x of me.rhythm) if(o.rhythm.has(x)) inter++;
      const jac = inter / (me.rhythm.size + o.rhythm.size - inter || 1);
      if(jac < 0.6) continue;
      const sc = dot*jac; if(sc > bestSc){ bestSc = sc; bestB = o; }
    }
    return bestB;
  };

  // group steps by beat so repeated rhythms can also reuse lane patterns at the beat level
  const groups: any[] = [];
  for(const s of steps){ const g = groups[groups.length-1]; if(g && g[0].beat === s.beat) g.push(s); else groups.push([s]); }
  const lastKeyP: any[] = [null, null];
  let curBar: any = null, twin: any = null;
  for(const grp of groups){
    if(grp[0].bar !== curBar){ curBar = grp[0].bar; twin = findTwin(curBar); }
    const key = grp.map(s => {
      const k = s.p12 + (s.n > 1 ? 'c'+s.n : '') + (s.hold ? 'h' : '') +
        (s.lp == null ? 'x'+s.band : lastKeyP[s.src] == null ? '' : sign(s.lp - lastKeyP[s.src]));
      if(s.lp != null) lastKeyP[s.src] = s.lp;
      return k;
    }).join(',');
    const want = memory.get(key);
    const actual: any[] = [];
    grp.forEach((s, si) => {
      if(activeHold && s.t >= activeHold.end) activeHold = null;
      const gap = s.t - prevT;
      let avail = [0,1,2,3].filter(l => s.t >= freeAt[l]);
      if(D.holdDuring === 'hand' && activeHold) avail = avail.filter(l => hand(l) !== hand(activeHold.lane));
      const ok = avail.filter(l => s.t - lastT[l] >= D.jackGap);
      if(!ok.length){ actual.push(null); return; }

      // pitched events follow their melody's contour (+ absolute register);
      // unpitched hits lean kick → left hand, snare/hat → right hand
      const tonal = s.lp != null;
      const pp = prevP[s.src];
      const dp = tonal && pp != null ? s.lp - pp : 0;
      let tgt, tw;
      if(tonal){
        const [lo, span] = range[s.src];
        const contour = target[s.src] + clamp(dp*2.4, -2, 2);
        const absT = (s.lp - lo) / span * 3;
        tgt = s.src ? clamp(0.5*contour + 0.5*absT, 0, 3) : clamp(0.6*contour + 0.4*absT, 0, 3);
        tw = s.src ? 1.1 : 0.8;
      } else { tgt = s.band === 0 ? 0.75 : 2.25; tw = 0.35; }
      const sameNote = tonal && pp != null && Math.abs(dp) < 0.04;
      const fast = gap < 0.2;
      const tw2 = twin && s.pos != null ? twin.lanes.get(s.pos) : null;
      const w = tw2 || (want && want[si]);
      const wBonus = tw2 ? 3.4 : 3;
      const recent = hist.slice(-16), r6 = hist.slice(-6);
      const trill = r6.length === 6 && new Set(r6).size <= 2;
      const balance = l => 0.35*(recent.filter(x => x === l).length - recent.length/4);
      const cost = l => {
        let c = tw*(l - tgt)**2 + balance(l);
        if(prevLanes.includes(l)) c += sameNote ? 0.4 : 1.8;
        if(fast && prevLanes.length && prevLanes.every(p => hand(p) === hand(l))) c += D.alt;
        if(trill && r6.includes(l)) c += 0.7;
        if(w && w[0] === l) c -= wBonus;
        return c + rng()*0.35;
      };
      const scored = ok.map(l => [l, cost(l)]).sort((a,b) => a[1]-b[1]);
      const primary = scored[0][0];
      const lanes = [primary];
      let rest = avail.filter(l => l !== primary && s.t - lastT[l] >= D.jackGap*0.8);
      for(let k=1; k<s.n && rest.length; k++){
        const c2 = l => (hand(l) !== hand(primary) && k === 1 ? -0.8 : 0) + (prevLanes.includes(l) ? 1 : 0) + balance(l)
          + (w && w.includes(l) ? -1.5 : 0) + rng()*0.3;
        const pick = rest.map(l => [l, c2(l)]).sort((a,b) => a[1]-b[1])[0][0];
        lanes.push(pick); rest = rest.filter(l => l !== pick);
      }
      for(const l of lanes){
        const note: ChartNote = { t: s.t, lane: l };
        if(VF && s.vocal) note.v = 1;
        lastT[l] = s.t; hist.push(l);
        if(s.hold && lanes.length === 1){
          note.end = s.hold; lastT[l] = s.hold; freeAt[l] = s.hold + Math.max(0.1, D.jackGap*0.6);
          activeHold = { lane: l, end: s.hold };
        }
        notes.push(note);
      }
      if(tonal) target[s.src] = 0.5*tgt + 0.5*primary;
      if(tonal) prevP[s.src] = s.lp;
      prevLanes = lanes; prevT = s.t;
      if(s.pos != null) barInfo.get(s.bar).lanes.set(s.pos, lanes);
      actual.push(lanes);
    });
    if(!want && actual.every(Boolean)) memory.set(key, actual);
  }
  notes.sort((a,b) => a.t - b.t || a.lane - b.lane);

  return { ...chartStats(notes), notes, vocalFocus: VF };
}

/** Difficulty numbers shared by generated and hand-edited charts.
 *  Stars come from a strain model in the style of osu!mania's classic calculator: every note adds to a
 *  per-column strain (fast jacks) and an overall strain (density, chords), both decaying over time; the
 *  hardest 0.4 s sections dominate the total. Scaled so Easy ≈ 1★, Expert ≈ 5★ and 8★ is dense
 *  jumpstream play (roughly 2.3 × osu!mania's classic rating − 0.75). */
export function chartStats(notes: ChartNote[]){
  const dur = notes.length ? Math.max(1, notes[notes.length-1].t - notes[0].t) : 1;
  const nps = notes.length / dur;
  let peak = 0;
  for(let i=0,j=0;i<notes.length;i++){ while(notes[i].t - notes[j].t > 4) j++; peak = Math.max(peak, (i-j+1)/4); }
  const sr = strainRating(notes);
  const stars = notes.length ? clamp(2.3*sr - 0.75, 0.1, 10) : 0;
  return { nps, peak, stars, holds: notes.filter(n => n.end).length };
}

function strainRating(notes: ChartNote[]){
  const ns = [...notes].sort((a, b) => a.t - b.t || a.lane - b.lane);
  if(!ns.length) return 0;
  const indiv = [0, 0, 0, 0], holdEnd = [-1, -1, -1, -1], SEC = 0.4, peaks: number[] = [];
  let overall = 0, prevT = ns[0].t, secEnd = ns[0].t + SEC, peak = 0;
  for(const n of ns){
    const dt = Math.max(0, n.t - prevT); prevT = n.t;
    while(n.t > secEnd){ peaks.push(peak); peak = 0; secEnd += SEC; }
    const di = Math.pow(0.125, dt), dov = Math.pow(0.3, dt);
    for(let c = 0; c < 4; c++) indiv[c] *= di;
    overall *= dov;
    let holdF = 1;                                       // hitting while holding another column is harder
    for(let c = 0; c < 4; c++) if(c !== n.lane && holdEnd[c] > n.t + 0.001) holdF = 1.25;
    indiv[n.lane] += 2*holdF; overall += holdF;
    if(n.end != null) holdEnd[n.lane] = n.end;
    peak = Math.max(peak, indiv[n.lane] + overall);
  }
  peaks.push(peak);
  peaks.sort((a, b) => b - a);
  let d = 0, w = 1; for(const p of peaks){ d += p*w; w *= 0.9; }
  return d * 0.018;
}
