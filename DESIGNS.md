# Custom Orb Designs (`rh.orb.design/1`)

`relayhall-orb` supports custom brand designs without forking the plugin. Each design is a folder containing `design.json` and `mark.svg` (plus an optional `LICENSE` file).

## Folder layout

```text
my-brand/
  design.json
  mark.svg
  LICENSE        # optional
```

## `design.json` schema

```json
{
  "format": "rh.orb.design/1",
  "id": "beacon",
  "label": "Beacon",
  "markAlt": "Beacon",
  "licence": "MIT",
  "palette": {
    "relay-dark": {
      "particles": ["#38bdf8", "#0ea5e9", "#bae6fd"],
      "mark": "#7dd3fc",
      "bloom": true
    },
    "relay-light": {
      "particles": ["#38bdf8", "#0ea5e9", "#bae6fd"],
      "mark": "#bae6fd",
      "bloom": true
    },
    "high-contrast": {
      "particles": ["#7dd3fc", "#ffffff"],
      "mark": "#ffffff",
      "bloom": false
    }
  },
  "motion": {
    "nebula": "cloud",
    "morphMs": 1400,
    "markFit": 0.58
  }
}
```

### Rules

- `format`: must be `"rh.orb.design/1"`.
- `id`: lowercase slug matching `/^[a-z][a-z0-9-]{1,63}$/`.
- `palette`: must define all three themes (`relay-dark`, `relay-light`, `high-contrast`).
  - `particles`: 1 to 5 `#rrggbb` hex values or `token:<published-rh-token>`.
  - `mark`: `#rrggbb` or `token:<published-rh-token>`.
  - Every particle colour and `mark` must achieve at least **3.0:1** contrast against that theme's orb stage (`#0f1216` for `relay-dark`, `#161a20` for `relay-light`, `#000000` for `high-contrast`).
- `motion`:
  - `nebula`: `"spiral"` or `"cloud"`.
  - `morphMs`: `800..3000`.
  - `markFit`: `0.4..0.8`.
- Unknown keys in any object are rejected.

## `mark.svg` constraints

- Maximum size: **32 KB** (UTF-8).
- Must have a positive numeric `viewBox`.
- Allowed elements only: `svg`, `g`, `path`, `rect`, `circle`, `ellipse`, `polygon`, `polyline`, `title`, `desc`.
- Namespace-prefixed elements (e.g., `<svg:script>`), `<script>`, `<style>`, `<foreignObject>`, `<image>`, `<use>`, `href`, `xlink:href`, `on*` handlers, `url(...)`, `<!DOCTYPE`, and `<!ENTITY` are rejected.
- Maximum **200** shapes and **20,000** path commands.
- Rasterised mark ink must cover at least **6%** of a `48x48` tile.
- Validated shapes are converted to `Path2D` commands at runtime; raw SVG markup is never inserted into the DOM.

## CLI commands

```bash
# Validate a design folder without modifying anything
relayhall-orb design validate ./designs/beacon

# Validate, copy into designs/, and register in plugin.json
relayhall-orb design add ./designs/beacon

# Remove a custom design (built-in 'relayhall' and 'classic' cannot be removed)
relayhall-orb design remove beacon
```

> **Note on image upgrades:** `design add` updates `plugin.json` in place. When upgrading the plugin container image, keep your custom `designs/` volume mounted and re-run `relayhall-orb design add <folder>` (or mount the updated `plugin.json`) before restarting the RelayHall backend.
