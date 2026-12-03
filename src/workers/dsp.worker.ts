/// <reference lib="webworker" />
// Heavy signal processing off the main thread: song analysis and slow-down.
import { analyze } from '../analysis/analyze';
import { stretchChannels } from '../audio/stretch';

type Req =
  | { id: number; type: 'analyze'; channels: Float32Array[]; sampleRate: number; vocalStem?: Float32Array | null }
  | { id: number; type: 'stretch'; channels: Float32Array[]; speed: number };

const post = (msg: any, transfer: Transferable[] = []) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(msg, transfer);

self.onmessage = async (e: MessageEvent<Req>) => {
  const m = e.data;
  try{
    if(m.type === 'analyze'){
      const ch = m.channels, len = ch[0].length;
      const input = { sampleRate: m.sampleRate, length: len, duration: len / m.sampleRate, numberOfChannels: ch.length, getChannelData: (c: number) => ch[c] };
      const raw = await analyze(input, (p, msg) => post({ id: m.id, progress: p, msg }), { vocalStem: m.vocalStem });
      post({ id: m.id, result: raw });
    } else if(m.type === 'stretch'){
      const out = await stretchChannels(m.channels, m.speed, p => post({ id: m.id, progress: p }));
      post({ id: m.id, result: out }, out.map(a => a.buffer));
    }
  }catch(err: any){
    post({ id: m.id, error: String(err && err.stack || err) });
  }
};
