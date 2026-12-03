# Infibeat

**Any song. Endless charts.** Drop in an MP3 and Infibeat listens to it, then builds a 4-key rhythm chart from its rhythm, melody and vocals. Pick a difficulty and play.

Everything runs in your browser. Your audio never leaves your computer.

## Features

- **Charts from any song.** Onset detection, tempo and beat tracking, and a grid that understands 8ths, 16ths, triplets and swing.
- **Vocal focus.** In songs with a singer, charts follow the sung syllables, and long sung notes become holds.
- **Four difficulties.** Easy, Normal, Hard and Expert, with chords, holds and patterns that suit each level.
- **Song library.** Songs and their analysis are saved in your browser, so they reopen instantly.
- **Practice mode.**
  - Slow the song down (0.5×–1.0×) without changing its pitch.
  - Start from any point, or loop a section.
  - Mods: Mirror, Random, Hidden and Sudden.
- **Analysis view.** A zoomable timeline of the waveform, beats, detected onsets, sung notes and the chart.
- **Timing tools.** A tap-along offset calibration and an in-game hit-error bar.
- **Your keys.** D F J K by default; rebind them in Settings.

## Play

It's a single `index.html` with no build step and no dependencies. Serve the folder with any static web server, for example:

```bash
python3 -m http.server 8765
```

Then open <http://localhost:8765>. Opening the file directly also works in most browsers, but the song library needs it served over http.

## Controls

| Key | Action |
| --- | --- |
| D F J K | Hit lanes 1–4 (rebindable) |
| 1–4 / ← → | Pick a difficulty |
| Enter | Play |
| Esc | Pause, or go back |

## How the charts are made

1. **Spectral analysis.** An FFT turns the song into per-frame spectra. SuperFlux onset detection finds note starts across low, mid and high bands.
2. **Tempo and beats.** Autocorrelation estimates the tempo, then dynamic-programming beat tracking and downbeat detection find each beat and bar.
3. **Vocals.** Stereo center extraction plus pitch tracking finds a lead vocal line and splits it into sung notes.
4. **Chart generation.** For each bar, a note budget scales with difficulty and the song's intensity. Notes are picked by importance, then a cost-based lane picker:
   - follows pitch contour
   - avoids awkward jacks and trills
   - alternates hands
   - repeats patterns when the music repeats
