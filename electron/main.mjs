// Infibeat desktop shell. The game itself is the Vite-built web app in dist/, served from a private
// app:// scheme so it gets a real origin (IndexedDB, Cache Storage, module workers) and the
// cross-origin isolation headers that multithreaded AI separation needs.
import { app, BrowserWindow, Menu, net, protocol, session, shell } from 'electron';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const distDir = path.join(root, 'dist');
const DEV_URL = process.env.VITE_DEV_SERVER_URL || '';   // set by scripts/dev.mjs
const APP_ORIGIN = 'app://infibeat';
const isMac = process.platform === 'darwin';

app.setName('Infibeat');

protocol.registerSchemesAsPrivileged([{
  scheme: 'app',
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, codeCache: true },
}]);

// The only remote host the app talks to is Hugging Face, for the optional AI model download.
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "connect-src 'self' https://huggingface.co https://*.huggingface.co https://*.hf.co",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join('; ');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.wasm': 'application/wasm', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.woff': 'font/woff', '.woff2': 'font/woff2',
};

function serveDist(){
  protocol.handle('app', async req => {
    const url = new URL(req.url);
    if(url.host !== 'infibeat') return new Response('Not found', { status: 404 });
    let rel = decodeURIComponent(url.pathname);
    if(rel === '/' || rel === '') rel = '/index.html';
    const file = path.normalize(path.join(distDir, rel));
    if(!file.startsWith(distDir + path.sep)) return new Response('Forbidden', { status: 403 });
    const res = await net.fetch(pathToFileURL(file).toString()).catch(() => null);
    if(!res || !res.ok) return new Response('Not found', { status: 404 });
    const headers = new Headers({
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'credentialless',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'X-Content-Type-Options': 'nosniff',
    });
    if(file.endsWith('.html')) headers.set('Content-Security-Policy', CSP);
    return new Response(res.body, { status: 200, headers });
  });
}

function buildMenu(){
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    { role: 'editMenu' },
    { label: 'View', submenu: [
      { role: 'togglefullscreen' },
      { type: 'separator' },
      { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
      ...(!app.isPackaged ? [{ type: 'separator' }, { role: 'reload' }, { role: 'toggleDevTools' }] : []),
    ] },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow(){
  const win = new BrowserWindow({
    width: 1280, height: 820, minWidth: 900, minHeight: 600,
    title: 'Infibeat',
    backgroundColor: '#08080f',
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      autoplayPolicy: 'no-user-gesture-required',
      spellcheck: false,
    },
  });
  win.once('ready-to-show', () => win.show());

  const appOrigin = DEV_URL ? new URL(DEV_URL).origin : APP_ORIGIN;
  // Links that leave the app open in the system browser; the window itself never navigates away.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if(/^https:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if(new URL(url).origin !== appOrigin){ e.preventDefault(); if(/^https:\/\//.test(url)) shell.openExternal(url); }
  });

  win.loadURL(DEV_URL || `${APP_ORIGIN}/index.html`);
  return win;
}

app.whenReady().then(() => {
  serveDist();
  buildMenu();
  // No camera, microphone, notifications etc.: the game needs none of them.
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  createWindow();
  app.on('activate', () => { if(BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if(!isMac) app.quit(); });
// Refuse any webview or extra window the renderer might try to create.
app.on('web-contents-created', (_e, wc) => { wc.on('will-attach-webview', ev => ev.preventDefault()); });
