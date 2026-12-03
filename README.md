# Infibeat

**Any song. Endless charts.** Drop in an MP3 and Infibeat listens to it, then builds a 4-key rhythm chart from its rhythm, melody and vocals. Pick a difficulty and play.

Infibeat is a desktop app for macOS. Everything runs on your computer, and your audio never leaves it.

## Features

- **Charts from any song.** Onset detection, tempo and beat tracking, and a grid that understands 8ths, 16ths, triplets and swing.
- **Vocal focus.** In songs with a singer, charts follow the sung syllables, and long sung notes become holds.
- **Six difficulties.** Easy, Normal, Hard and Expert, plus Insane and Master for experienced players. Insane and Master are tuned per song to land near 6.5★ and 8★, using dense streams, jumps and hand chords.
- **Star ratings that track real difficulty.** Stars come from a strain model in the style of osu!mania's classic calculator. It accounts for fast repeats in one lane, chords and holds, not just notes per second.
- **Song library.** Songs and their analysis are saved on your computer, so they reopen instantly.
- **Practice mode.**
  - Slow the song down (0.5×–1.0×) without changing its pitch.
  - Start from any point, or loop a section.
  - Mods: Mirror, Random, Hidden and Sudden.
- **Analysis view.** A zoomable timeline of the waveform, beats, detected onsets, sung notes and the chart.
- **Timing tools.** A tap-along offset calibration and an in-game hit-error bar.
- **Your keys.** D F J K by default; rebind them in Settings.
- **AI vocal separation (optional).** Turn it on in Settings and a neural network isolates the singer before charting, for cleaner vocal charts. See [AI vocal separation](#ai-vocal-separation).
- **Chart editor.** Start from any generated chart, tweak it or write your own, and save it as the song's Custom difficulty.
- **osu!mania export.** Export a song with all its charts as an `.osz` beatmap set for osu! (4K).
- **Works offline.** The only thing Infibeat ever downloads is the optional AI model.

## Install

Download `Infibeat-<version>-arm64.dmg` from the releases, open it and drag Infibeat to Applications. It runs on Apple silicon Macs.

The app isn't signed with an Apple Developer ID yet, so macOS blocks it the first time you open it. Click **Done**, then go to **System Settings → Privacy & Security**, scroll down to the message about Infibeat and click **Open Anyway**. You only need to do this once.

## Develop

You need [Node.js](https://nodejs.org) 20 or newer.

```bash
npm install
npm run dev
```

This opens the app in an Electron window. Changes to the game in `src/` reload instantly; changes to `electron/main.mjs` need a restart.

| Command | What it does |
| --- | --- |
| `npm run dev` | Run the app with live reload |
| `npm start` | Build, then run the app as it ships |
| `npm run dist` | Build the macOS `.dmg` and `.zip` into `release/` |
| `npm run typecheck` | Type-check only |
| `npm run dev:web` | Run just the game in a browser, at <http://localhost:8765> (for debugging) |

To check a build from the command line, run `npm run build && npx electron scripts/smoke.mjs`. It starts the app with a throwaway profile, checks the features the game relies on, analyzes a test song, and exits with an error if anything fails.

## Controls

| Key | Action |
| --- | --- |
| D F J K | Hit lanes 1–4 (rebindable) |
| 1–7 / ← → | Pick a difficulty (the last one is your Custom chart) |
| Enter | Play |
| Esc | Pause, or go back |

### Chart editor

| Input | Action |
| --- | --- |
| Click a lane | Add a note (snapped to the beat grid) |
| Drag a note | Move it; drag a selection to move them all |
| Drag up from a new note, or from a note's top edge | Make or stretch a hold |
| Right-click / Delete | Remove a note (right-click a hold's tail to make it a tap) |
| Shift+click | Add to the selection |
| Scroll, ↑ ↓ | Move through the song |
| Ctrl/Cmd+scroll | Zoom |
| D F J K | Toggle a note at the playhead; while playing, record notes |
| Space | Play or pause (0.5×, 0.75× or 1× speed) |
| Ctrl/Cmd+Z / Shift+Z | Undo / redo |
| Ctrl/Cmd+C / V | Copy / paste the selection at the playhead |
| Ctrl/Cmd+S | Save as the Custom difficulty |

**Test from here** plays your chart from the playhead and brings you back to the editor afterwards.

## How the charts are made

1. **Spectral analysis.** An FFT turns the song into per-frame spectra. SuperFlux onset detection finds note starts across low, mid and high bands.
2. **Tempo and beats.** Autocorrelation estimates the tempo, then dynamic-programming beat tracking and downbeat detection find each beat and bar.
3. **Vocals.** Stereo center extraction plus pitch tracking finds a lead vocal line and splits it into sung notes.
4. **Chart generation.** For each bar, a note budget scales with difficulty and the song's intensity. Notes are picked by importance, then a cost-based lane picker:
   - follows pitch contour
   - avoids awkward jacks and trills
   - alternates hands
   - repeats patterns when the music repeats

## AI vocal separation

When **AI vocal separation** is on in Settings, new songs go through a vocal-isolation network before analysis. The isolated vocal track replaces the stereo-centre estimate used for vocal detection, so sung notes are found more reliably in dense mixes. You can also re-analyze a song you've already added from its song page.

- **Model:** Kim_Vocal_2, an MDX-Net vocal model from the [Ultimate Vocal Remover](https://github.com/Anjok07/ultimatevocalremovergui) community, loaded from a [Hugging Face mirror](https://huggingface.co/seanghay/uvr_models) pinned to a fixed commit.
- **Download:** about 64 MB, fetched the first time you use it. It is checked against a SHA-256 hash and stored with the app's data; remove it any time in Settings.
- **Runs locally** with [ONNX Runtime Web](https://onnxruntime.ai): on the GPU through WebGPU when available, otherwise on the CPU with WebAssembly. Your audio still never leaves your computer.
- **License:** the mirror doesn't state a license for the model weights. Check the model's terms before redistributing it. Infibeat doesn't bundle the model; it downloads it on request.

## osu!mania export

**Export to osu!** on the song page downloads an `.osz` file containing the original audio and one 4K beatmap per difficulty (plus your Custom chart, if you've made one). Open it with osu! to import it. Name your file `Artist - Title.mp3` to fill in the beatmap's artist and title.

## Project layout

```
electron/main.mjs    desktop shell: window, menu, app:// file serving, security rules
scripts/             dev launcher and smoke test
build/               app icon
src/
  main.ts            entry point
  input.ts           keyboard and touch routing
  core/              settings, audio, helpers
  analysis/          FFT, onset, tempo, beat and vocal analysis
  chart/             chart generation
  audio/             pitch-preserving time stretch
  workers/           analysis and time stretch off the main thread
  ml/                vocal separation (MDX-Net STFT, ONNX Runtime worker)
  data/              song library (IndexedDB)
  game/              gameplay
  editor/            chart editor
  export/            .osz / .osu writer
  ui/                menu, song select, settings, calibration, timeline
```
