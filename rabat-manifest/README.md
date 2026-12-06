# Rabat from one map pin

A 24-second film: a pin is dropped on the Hassan Tower, 419 km of streets burn
into a sheet of plywood, 19,173 buildings land on it one by one, and then the
model lights up and the camera flies down Avenue Mohamed V at dusk.

[Watch it](index.html) · live at
<https://alabbaci.github.io/adnanelabbaci.github.io/rabat-manifest/>

The film follows [MANIFEST](https://github.com/Kaivenofficial/manifest), a free
Claude Code skill by Kaiven (MIT) that turns one input into a Blender film in
five acts: the input, the build with a counter, the switch, the dive, the proof.
Its city build, HOMETOWN, makes Manhattan from a map pin. This folder is that
build moved to Rabat. `kit/` and `tools/` are the skill's own code, `rabat/` is
the adapted build.

## What is on the table

| | |
|---|---|
| Area | Rabat and Salé on both banks of the Bouregreg, 4.4 × 6.3 km, at 1 : 3,500 |
| Buildings | 19,173 (10,338 drawn by hand in OpenStreetMap, 8,835 detected by Microsoft from satellite images) |
| Streets | 419 km |
| Trees | 32,613 (679 mapped one by one, the rest placed by rule) |
| Tallest | Mohammed VI Tower, 250 m |
| Ramparts | 77 mapped pieces |
| Data | Overture Maps release 2026-11-18.0 |

## What is measured and what is guessed

- Footprints are real map outlines. Heights mostly are not: 11.8% of the
  buildings carry a measured height or a floor count, the rest take the typical
  height of their measured neighbours. The two medinas and the Kasbah of the
  Udayas are kept low.
- The map draws Rabat's medina as a few large blocks. 96 of them are cut into
  house-sized pieces by rule. The counter counts each mapped outline once.
- One correction by hand, recorded in `rabat/frame.json`: the map gives the
  whole 18,443 m² Mohammed VI Tower complex 250 m. Only the 676 m² tower keeps
  it, the podium is set to 12 m.
- Lit windows, street lamps, floodlit ramparts and the 1,600 cars are staging.

## Checks

- Manifest, before rendering: 16 of 16 pass (`tools/manifest_check.py`).
- Finished film (`tools/film_check.py`): 576 of 576 frames, 1920 × 1080 at
  24 fps, no duplicate frames, largest jump at a chunk seam 1.04 times its
  neighbours, 1.3% of pixels near black, 0.01% blown out, sound at −16.3 LUFS.

## Differences from the original build

- Map data comes from Overture Maps on S3 (`rabat/fetch_overture.py`) rather
  than a live OpenStreetMap query. The output has the same shape, so the rest
  of the pipeline is HOMETOWN's with Rabat's palette, facades and landmarks.
- Rendered on four CPU cores with no GPU: 960 × 540, 14 samples, 24 fps,
  enlarged to 1080p under the HUD. The original renders 1080p at 128 samples
  on a GPU, so this film is softer and grainier than it could be.

## Build it again

Needs Python with `bpy` (Blender 5.2 as a module) or Blender itself, plus
`numpy`, `pillow`, `shapely`, `pyarrow`, `s3fs`, `scipy`, `numba` and `imageio-ffmpeg`.

```bash
python rabat/fetch_overture.py        # footprints, streets, walls, water
python rabat/prep_a.py                # textures, parts, trees, flight line
blender -b -P rabat/prep_b.py         # tessellate the city
python rabat/prep_c.py && python rabat/prep_phone.py
python tools/render_local.py rabat --sched --extra "--fps 24"
python rabat/manifest.py && python tools/manifest_check.py rabat
python tools/render_local.py rabat --frames 0-575 --jobs 2 --extra "--fps 24 --samples 14 --res 960x540"
python rabat/score.py && python tools/compose.py rabat --fps 24
python tools/film_check.py rabat/out/rabat.mp4
```

To film another city, change the box, the pin and the avenue in
`rabat/frame.json`.

## Credits

Map data © OpenStreetMap contributors, Overture Maps Foundation and Microsoft
building footprints (ODbL). MANIFEST © Kaiven, MIT (`LICENSE-MANIFEST`).
Rendered with Blender Cycles. The sound is synthesised from the film's own
events.
