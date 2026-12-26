# Full Stack: A Spaceflight Simulator

A 3D flight simulator that runs in the browser. Launch Starship from Pad 2 at Starbase, put satellites in orbit, and bring both stages back to the tower arms, by hand, from the keyboard.

- **Whole mission.** Lift off, stage, reach a 200 km orbit, send out 20 satellites, go once round the Earth, slow down over the Pacific, and come back through re-entry to the arms. About 20 minutes with time warp. After staging, Tab switches between the booster and the ship; the autopilot flies the other one.
- **Launch to orbit.** The first half: lift off to satellites away. The result screen offers to carry on home.
- **Return from orbit.** The second half: starts in orbit, ahead of the deorbit burn.
- **Launch and catch.** From the pad to the booster catch.
- **Catch the booster.** Starts at hot staging, 65 km up. Flip, burn back, steer the fall with the grid fins, light 13 engines, drop to 3 and slide between the arms.
- **Catch the ship.** Starts in re-entry at 60 km and Mach 14. Manage range with angle of attack and bank, bellyflop, flip, and catch.

The menu sets how much propellant you start with: Realistic leaves only a small reserve after a clean flight, Extra and Generous leave more time to hover. A tighter tank scores higher.

HUD Assist, on by default, draws light boxes to fly through, marks where to light the engines or flip, outlines the catch position and shows the next step of the mission, with a countdown, in the panel at the top. It is separate from the coaching text and target markers, and either can be switched off in the menu.

## Run it

```bash
npm install
npm run dev
```

`npm run build` writes a static site to `dist/`. It uses relative paths, so any static host works. `npm test` flies the scenarios headlessly.

It needs WebGL 2 and is meant for a computer with a dedicated graphics card. Resolution drops automatically if the frame rate does.

There are three graphics levels. High Quality adds a clear winter landscape with wet flats and dune grass, volumetric pad steam and launch smoke, individual engine streams, and richer light. It is meant for a fast desktop graphics card and downloads about 2 MB more. Ultra builds on it with temporal anti-aliasing, soft shadows, detailed steel and heat-shield shading, and new exhaust, re-entry and pad effects; see `ULTRA_REPORT.md`.

## Controls

| Key | Action |
| --- | --- |
| W A S D, Q E | Pitch and yaw, roll |
| Shift, Z | Throttle up, full throttle. Either one lights the engines |
| Ctrl, X | Throttle down, cut. Ctrl stops at minimum thrust; press it again to cut. In a window, Ctrl+W asks the browser to close the tab, so the game pauses and asks first; full screen, which Fly turns on, avoids this in Chrome and Edge |
| 1 2 3 | Engine group: 3, 13 or 33 on the booster; 1, 2 or 3 on the ship, or 1, 3 or 6 in orbit |
| 4 5 6 7 8 | SAS: hold, retrograde, upright, ascent, boostback, bellyflop or deorbit, prograde |
| T, R | SAS on or off, RCS on or off |
| ` | Autopilot on or off, at any point in the flight. Any flight key also takes control back |
| Space | Hot staging, when the climb counter reaches zero |
| Tab | Switch between the booster and the ship, after staging |
| B | HUD Assist on or off |
| , . | Time warp |
| F2 | Performance readout |
| Space, in orbit | Open the payload door and send out satellites, or pause |
| V, C, drag, scroll | Camera (chase, onboard, ship or flap, tower, ground, drone; payload and satellite in orbit), recentre, orbit, zoom |
| M | Map of the orbit, once flying the ship, with apogee and perigee always marked. Drag turns the globe, scroll zooms, double-click the ship to follow it or elsewhere to go back to the Earth, C recentres |
| Esc, Backspace, H | Pause, restart, hide the display |
| Alt+F12 | Debug menu: skip to any part of the mission, reload the satellites, cheats, slow motion, live weather and time of day. Also behind the small gear on the pause screen |

Dragging the chase camera makes it a free camera: it holds its heading and elevation against the horizon until C hands it back.
In retrograde and upright modes, W A S D lean the vehicle relative to the way the camera is looking.
In bellyflop mode, W and S change angle of attack, A and D bank or turn, Q and E slip sideways.

## How it works

- `src/sim` is the flight model, with no rendering code: a six-degree-of-freedom rigid body over a round, rotating Earth, the 1976 standard atmosphere, Mach-dependent drag, individual engines, wind, SAS, and contact with the tower arms. `autopilot.ts` flies through the same inputs a player has, and `guide.ts` works out the path and burn counter for HUD Assist.
- `src/sim/insertion.ts` steers the ship from staging to a 200 km orbit; `orbit.ts` coasts along any orbit exactly, for time warp; `payload.ts` works the door and the satellites; `flight.ts` runs both stages on one clock, so the booster lands while the ship climbs. `deorbit.ts` finds when to slow down so that the fall ends at the tower.
- `src/sim/ascent.ts` is the launch: the loaded stack's weight and balance, the climb it should follow, and the loads it can take.
- `src/render` traces the sky, sea, land and clouds in shaders and draws the vehicles, tower and exhaust on top.
- `tools/build_terrain.py` rebuilds the terrain textures from public satellite data.

Lengths, engine counts and thrust follow published Starship V3 figures. Dry masses, residual propellant and aerodynamic coefficients are not public, so those are estimates tuned until the flights matched flown timelines.

## Credits

Terrain contains modified Copernicus Sentinel data (2021, 2026) and ESA WorldCover 2021 (CC BY 4.0). Coastlines on the map and globe are from Natural Earth (public domain). The Earth beyond Texas uses NASA's Blue Marble and city lights images (public domain, as packaged with three-globe); `tools/build_globe.py` builds it. Type is Barlow (OFL). Built with three.js. Unofficial fan project, not affiliated with SpaceX.
