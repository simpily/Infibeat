import { defineConfig } from 'vite';

// Cross-origin isolation lets ONNX Runtime use multithreaded WASM. `credentialless` keeps
// cross-origin fetches (the model on Hugging Face) working without CORP headers.
const isolation = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'credentialless' };

// Relative base so the build works from a GitHub Pages project path (/Infibeat/).
export default defineConfig({
  base: './',
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['onnxruntime-web'] },
  build: { target: 'es2022' },
  server: { headers: isolation },
  preview: { headers: isolation },
});
