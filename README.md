# RelayHall Activity Status Orb (`relayhall-orb`)

MIT-licensed `rh.plugin/1` sidebar and fullscreen activity status plugin for [RelayHall](https://github.com/relayhall/relayhall).

## Overview

- **Default design (`relayhall`):** Canvas 2D volumetric teal-cyan-mint nebula orb with precessing orbital filaments while any of your own Account's agents are working (`agents.active >= 1`), morphing smoothly over `1.6 s` into a luminous star-filled RelayHall `RH` nebula mark inside a calm orbital halo when idle.
- **Dynamic host branding (`orbBranding`):** Honors RelayHall appearance settings when provided by the host bridge (`svg` or short `text` mark override and primary accent palette), failing closed to built-in `relayhall` / `classic` defaults on invalid or unsafe markup.
- **Classic option (`classic`):** Preserves the original WebGL2 particle orb (`2.2.0`) unchanged as a selectable `design` setting.
- **States (first match wins):**
  1. `error` — bridge unavailable or silent for `>= 45 s` (grey mark, red `!` pill; `0 fps`).
  2. `empty` — no sessions reported (outline mark, dim `0` pill; `0 fps`).
  3. `working` — `>= 1` active non-short session (`agents.active`, capped display `200+`; `20 s` hysteresis when leaving working).
  4. `stale` — `0` active and `>= 1` stale session (slowed grey cloud).
  5. `idle` — only idle/finished sessions (calm `15 fps` shimmering nebula inside `RH` + soft orbital arc; `0 fps` under `still` / reduced motion).
  - Additive **usage hold** overlay (`holds.held === true` under `usage.quotas`): dashed amber ring + pause badge without hiding active work.
- **Click targets:** Clicking the orb button sends `relayhall-plugin-open` (`target: 'sessions'`); clicking **Usage and graphs** sends `relayhall-plugin-open` (`target: 'stats'`).

## Configuration & Widget Contract

The sidebar widget renders in a `1:1` `224 px` proxy frame (`/plugins/relayhall-orb/widget`), with fullscreen details at `/plugins/relayhall-orb`.

Account-overridable plugin settings declared in [`plugin.json`](plugin.json):

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| `design` | `enum` (`relayhall`, `classic`) | `relayhall` | Built-in visual style or custom installed `rh.orb.design/1` entry |
| `motion` | `enum` (`full`, `gentle`, `still`) | `full` | Frame rate and particle density budget |
| `orphan-horizon-hours` | `integer` (`1..168`) | `24` | Silence threshold after which unfinished sessions become orphaned |
| `quiet-after-minutes` | `integer` (`1..9`) | `5` | Silence threshold before idle/quiet sessions trigger `stale` |

## Performance & Motion Budget

- Canvas 2D draws `720..960` crisp volumetric particles (soft nebula clouds, fine dust, and pinpoint starlight sparks) scaled by container size and caps frame rate at `30 fps` (`15 fps` in `gentle` motion mode or settled `idle`, `0 fps` in `empty`, `error`, `still`, or reduced-motion mode).
- Automated budget checks measure **JavaScript frame script time** (`median <= 12 ms`, `p95 <= 20 ms`) on headless Chromium; GPU raster/compositing time depends on the host browser/GPU and is excluded from script-time assertions.
- A `1 s` rolling window steps down only under genuine heavy CPU pressure (`halve sprites -> drop bloom -> static frame`).

## Custom Brand Designs

See [DESIGNS.md](DESIGNS.md) for the `rh.orb.design/1` specification and `relayhall-orb design add|remove|validate` CLI.

## Container Build & Runtime

`Dockerfile` builds a non-root read-only `nginx-unprivileged` runtime serving port `3030` with `/health`:

```bash
docker build -t relayhall-orb:3.1.1 .
docker run --rm -p 3030:3030 relayhall-orb:3.1.1
```

## Development & Tests

```bash
npm ci
npm run build
npm test
```

`npm test` runs:
1. Unit & contract suites (`tests/*.test.mjs`, 22 tests: state machine, morph hysteresis & zero-idle rAF spy, `rh.orb.design/1` SVG/contrast validator & CLI round-trip, WCAG contrast, `orbBranding` sanitizer, bridge security).
2. Classic `2.2.0` regression suite (`classic-tests/run.cjs`, 39 tests).
3. Headless Chromium script-time bench and theme/state verification (`tests/chromium-bench.mjs`, skipped automatically when `playwright-core` is unavailable).

## License

MIT — see [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
