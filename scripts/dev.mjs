// Development: start the Vite dev server, then open the Electron window on it.
// Edits to the game reload instantly; edits to electron/main.mjs need a restart.
import { createServer } from 'vite';
import { spawn } from 'node:child_process';
import electronPath from 'electron';

const server = await createServer({ server: { port: 8765, strictPort: true } });
await server.listen();
const url = server.resolvedUrls.local[0];
console.log(`Vite ready at ${url}, starting Electron…`);
const child = spawn(electronPath, ['.'], { stdio: 'inherit', env: { ...process.env, VITE_DEV_SERVER_URL: url } });
child.on('exit', async code => { await server.close(); process.exit(code ?? 0); });
for(const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
