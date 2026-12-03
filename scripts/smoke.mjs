// Smoke test for the desktop build: `npm run build && electron scripts/smoke.mjs [screenshot.png]`.
// Runs the real app (served from app://) with a throwaway profile, checks the platform features the
// game depends on, analyses a synthetic song, saves a screenshot and exits non-zero on failure.
import { app, BrowserWindow } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const shot = process.argv.find(a => a.endsWith('.png'));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'infibeat-smoke-'));
app.setPath('userData', profile);   // never touch the real library or settings

const CHECKS = `(async () => {
  const r = { origin: location.origin, isolated: crossOriginIsolated };
  const ad = navigator.gpu ? await navigator.gpu.requestAdapter().catch(() => null) : null;
  r.webgpu = !!ad;
  r.indexedDB = await new Promise(res => { const q = indexedDB.open('smoke'); q.onsuccess = () => { q.result.close(); res(true); }; q.onerror = () => res(false); });
  r.cacheStorage = await caches.open('smoke').then(() => true, () => false);
  r.wasm = await WebAssembly.compile(new Uint8Array([0,97,115,109,1,0,0,0])).then(() => true, e => String(e));
  // first KB of the AI model through the CSP and COEP rules (follows Hugging Face's CDN redirect)
  r.modelFetch = await fetch('https://huggingface.co/seanghay/uvr_models/resolve/6f4fc0cfb0717c9033ffed12471a53008f145b20/Kim_Vocal_2.onnx', { headers: { Range: 'bytes=0-1023' } })
    .then(async x => x.status + ' ' + (await x.arrayBuffer()).byteLength + 'B', e => 'blocked: ' + e.message);
  const sr = 44100, n = sr * 16, buf = new AudioBuffer({ numberOfChannels: 2, length: n, sampleRate: sr });
  const L = buf.getChannelData(0), R = buf.getChannelData(1);
  for (let b = 0; b * 0.5 < 16; b++) { const t0 = Math.floor(b * 0.5 * sr);
    for (let i = 0; i < 6000 && t0 + i < n; i++) { const v = Math.sin(2 * Math.PI * 60 * i / sr) * Math.exp(-i / sr * 30) * 0.7; L[t0 + i] += v; R[t0 + i] += v; } }
  for (let i = 0; i < n; i++) { const v = 0.2 * Math.sin(2 * Math.PI * 440 * Math.pow(2, [0, 3, 5, 7][Math.floor(i / sr) % 4] / 12) * i / sr); L[i] += v; R[i] += v; }
  const t0 = performance.now();
  await window.__openSong(buf, 'Smoke Test');
  r.analysisMs = Math.round(performance.now() - t0);
  r.screen = document.querySelector('.screen.active').id;
  r.meta = document.querySelector('#selMeta').textContent;
  r.charts = [...document.querySelectorAll('#diffs .diff .meta')].map(m => m.textContent.split('·')[0].trim());
  r.font = document.fonts.check('600 16px Outfit');
  return r;
})()`;

app.on('browser-window-created', (_e, win) => {
  const errors = [];
  win.webContents.on('console-message', e => { if (e.level === 'error') errors.push(e.message); });
  win.webContents.once('did-finish-load', async () => {
    let r, ok = false;
    try {
      r = await win.webContents.executeJavaScript(CHECKS);
      ok = r.isolated && r.indexedDB && r.cacheStorage && r.wasm === true && r.screen === 'select' && /^20[06]/.test(r.modelFetch);
      await new Promise(res => setTimeout(res, 300));
      if (shot) fs.writeFileSync(shot, (await win.webContents.capturePage()).toPNG());
    } catch (e) { r = { error: String(e) }; }
    console.log(JSON.stringify({ ok, ...r, consoleErrors: errors }, null, 2));
    fs.rmSync(profile, { recursive: true, force: true });
    app.exit(ok ? 0 : 1);
  });
});

await import('../electron/main.mjs');
