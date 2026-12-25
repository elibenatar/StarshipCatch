# Ultra graphics tier: report

Ultra is a third option in the menu's Graphics row, above Low Quality and High Quality. The table below describes its first
release; the performance section covers the rework that followed.

## What was verified, and what was not

| Check | Result |
| --- | --- |
| Low Quality and High Quality against the version before this work, 5 scenes each, seeded and compared pixel by pixel | 0 of 129,600 pixels differ in all 10 |
| Low and High after switching to Ultra and back | Identical to a control run that never touched Ultra |
| Physics, autopilot, keyboard and HUD Assist tests | 55 of 55 pass; no file in `src/sim`, `src/input.ts` or `src/ui` was changed |
| Type check and production build | Clean |
| Built game: choosing Ultra, flying, saved setting, tier switching, crash | No shader errors, console errors or warnings |
| Texture units per shader | At most 16, the limit on many Windows drivers (one shader briefly needed 17; fixed) |
| **Frame rate on a real graphics card** | **Not measured.** This machine has no GPU |
| **Motion** | Checked as short 60 Hz sequences with the real chase camera, looking at the last frame. Nobody has watched it play |

## Files

**Added**

| File | Contents |
| --- | --- |
| `src/render/ultra/post.ts` | Ambient occlusion, temporal anti-aliasing, local exposure, bloom, lens response, heat shimmer, film curve |
| `src/render/ultra/materials.ts` | Steel, tiles, flaps, grid fins, engine bells; soft sun shadows |
| `src/render/ultra/fx.ts` | Exhaust, re-entry plasma, condensation |
| `src/render/ultra/pad.ts` | Soot, standing water and heat on the apron |
| `src/render/ultra/pace.ts` | Resolution control and GPU timing |
| `ULTRA_REPORT.md` | This file |

**Modified** (shader changes sit inside `#ifdef ULTRA`; the rest is behind an Ultra check or only adds an export, tag or optional argument)

| File | Change |
| --- | --- |
| `src/render/pipeline.ts` | The `max` preset, camera jitter, the hand-off to `UltraPost`, gated shader branches |
| `src/render/sky.glsl.ts` | Gated cloud, haze, star and ground branches |
| `src/render/view.ts` | `setUltra`, material swapping, emitters, per-frame Ultra state |
| `src/render/fx.ts`, `materials.ts`, `vehicles.ts`, `steam.ts` | Exports, material tags, an optional puff count, one gated sprite branch |
| `src/main.ts`, `index.html`, `README.md` | The setting, its menu entry, a line of documentation |

The setting is stored as `max`, because an older, lighter level was called `ultra` and some browsers still remember it.

## Techniques

**Light, air and shadow**
- Contact-hardening sun shadows. WebGL shadow samplers only answer "closer than this?", so the distance to the
  blocker is found by asking at a ladder of depths. Penumbra follows the sun's half degree in space and widens up to
  2.5 times in thick air.
- In flight the shadow map shrinks from 270 m to 94 m across: 1.5 cm per texel, against 4.4 cm.
- Horizon-based ambient occlusion over meshes and the ray-traced ground, normalised so flat ground is exactly 1.
- Earthshine: stronger light from the planet on shaded hull faces as altitude rises, more again at night.
- Cloud shadows cut the direct light in the haze, which draws soft shafts. Neutral colour balance from orbit.
- Clouds: warped, multi-scale coverage without visible tiling; brighter crowns, bluer hollows.
- Stars with magnitudes and colours, never smaller than a pixel, over a galactic band with a dust lane.

**Hull**
- Anisotropic GGX steel with brushing round the hull; dents, girth welds with heat tint, a seam per ring, spot-weld
  dimples, hairlines, smears and rain runs, each faded out before it can alias.
- Soot in tongues from the engines, bronze and blue heat colours, frost. Oxide colours creep in from the ship's tiles.
- Heat-shield tiles with their own tilt, finish, bevelled edges, chips and replacements; they incandesce towards the flow.
- Engine bells with ribs, hoops and a white-hot throat. Exhaust light falls on the skirt and undersides.

**Exhaust, re-entry, pad**
- Sea level: separate jets that swell and pinch once per shock cell, with oblique shocks, Mach discs and a ragged pink tail.
- Vacuum: a feathered bell with filaments and bright seams between jets, plus sunlit spent gas. Samples are spaced by
  angle as seen from the nozzle, so the light gets the work.
- Re-entry: a thin sheet, faint looked through and blinding edge-on; streaks along the flow, a torn wake, embers.
- Condensation round the grid fins near Mach 1 and in their tip vortices at low altitude.
- Pad: a ground-hugging jet in every direction, dust, sparks and grit, steam lit from inside by the engines, radial soot,
  wet concrete.

**Picture**
- Temporal anti-aliasing and upscaling to the screen's own resolution, with separate motion for the ground and each vehicle, Catmull-Rom history and variance clipping.
- Bloom only from light far brighter than white: engines, glints and plasma.
- Edge-aware local exposure, contrast-adaptive sharpening, a film curve that rolls hot colours towards white, dithering.
- Sun starburst, faint ghosts with colour fringes, and heat shimmer round the exhaust in thick air.

## Performance

The first release looked out of focus, for two reasons, both since fixed:
- **A bug in the temporal pass.** Each frame's sub-pixel camera shift leaked into the lookup of the previous frame, so
  the picture was resampled slightly off-centre 60 times a second.
- **Cost.** Ultra was heavy enough to trigger the automatic resolution drop, down to half, and the result was simply
  stretched up to the screen.

Ultra now draws at about 80% of the screen's size each way and rebuilds the full resolution over several frames. The
size moves between 52% and 100% with the time the card itself reports, and recovers in seconds. Broad exhaust, plasma and
vapour are marched at half size, and clouds, haze and ground skip work that cannot be seen.

| Fine detail (higher is sharper), engine close-up | Before | After |
| --- | --- | --- |
| Lowest internal resolution | 5.3 | 15.1 |
| Pad hover in motion, before at full size, after at 80% | 11.9 | 14.3 |

Times are from a software renderer at 480 x 270, so read them as rough ratios only.

| Time per frame, ms | Low Quality | High Quality | Ultra at 80% |
| --- | --- | --- | --- |
| Orbit | 491 | 1538 | 464 |
| Re-entry | 423 | 1219 | 552 |
| Pad | 425 | 1851 | 833 |

| | High Quality | Ultra |
| --- | --- | --- |
| Shadow map | 6144, about 151 MB | 6144, about 151 MB |
| Frame buffers at 2560 x 1440 (calculated) | about 600 MB | about 390 MB |

Frame rate on a real card is still not measured. Press F2 in the game for the frame rate, the card's time per frame and
the size being drawn. If it is too slow, lower `cloud`, `plume` or `cloudScale` in `QUALITY.max` in
`src/render/pipeline.ts`.

## Weakest points

1. The belly during re-entry still looks a little like stone at middle distance.
2. Cloud tops seen from orbit break into slightly uniform dots.
3. The ground near the pad is soft below about 5 m, because the imagery is 10 m per pixel.
4. Night at the pad improved least: the floodlights have no shadows.

## Real assets that would help most, in order

1. **Aerial imagery and height for the 5 km round the pad.** The USGS 3DEP lidar and USDA NAIP programmes publish
   both, at roughly 1 m and 0.6 m. This is the largest gap between the game and a photograph.
2. **Detailed `.glb` vehicles**, above all the engine bay, flap hinges, hot-stage ring and grid fins. The shading now
   shows more than the simple geometry can carry. Needs a licence that allows redistribution.
3. **PBR scans of brushed stainless and black ceramic** (normal, roughness, height, 2K tiling), blended under the
   procedural wear. This would settle the re-entry belly.
4. **A cloud-cover map for the wider region**, such as NASA Blue Marble cloud layers, for real weather patterns from orbit.
5. **A star catalogue or HDR sky**, such as NASA's Deep Star Maps. A small gain, seen only at night and in orbit.

Items 1, 4 and 5 are US government data. Check each product's terms before shipping it.
