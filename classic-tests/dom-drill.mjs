/**
 * Live DOM drill for the sidebar widget (UI-01 / UI-02).
 *
 * This is the only place where the claims that matter can actually be
 * measured: whether the widget paints an opaque rectangle into someone else's
 * sidebar, whether any permanent prose is left, whether exactly ONE poller and
 * ONE bridge registration exist, and whether the disclosure can be reached and
 * operated from the keyboard. A unit test cannot answer any of those; it can
 * only agree with its own fixtures.
 *
 * It needs a real browser, so it is NOT part of `npm test`:
 *
 *   npm run build
 *   NODE_PATH=/path/to/playwright/node_modules \
 *     node tests/dom-drill.mjs --chrome=/opt/google/chrome/chrome
 *
 * `--measure-only` prints the measurement table and skips the assertions; that
 * is how the BEFORE numbers in the handoff were taken, against a build that
 * necessarily fails them. `--starve-frame` serves the plugin frame an EMPTY
 * token stylesheet while the host still gets a real one: the red proof for the
 * used-value assertions, which an `href` comparison sails straight past.
 * `--tag-tokens` gives every colour token a unique sentinel, so that no two
 * tokens coincide and each used-value assertion can tell WHICH token reached
 * the pixel — the host publishes `status-warning` and `text-warning` with equal
 * values in all three Themes, which left the ring's binding undecidable.
 *
 * Every measurement records window.innerWidth/innerHeight and
 * devicePixelRatio for BOTH the host page and the widget frame. A screenshot's
 * pixel dimensions are not a CSS viewport and are never reported as one.
 */

import { startStubHost } from './stub-host.mjs';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const args = new Map(process.argv.slice(2).map((a) => {
  const i = a.indexOf('=');
  return i === -1 ? [a.replace(/^--/, ''), true] : [a.slice(2, i), a.slice(i + 1)];
}));
const MEASURE_ONLY = args.has('measure-only');
const CHROME = args.get('chrome') || undefined;
const DIST = args.get('dist') || join(dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const SHOTS = typeof args.get('shots') === 'string' ? args.get('shots') : null;
if (SHOTS) await mkdir(SHOTS, { recursive: true });

/**
 * The size rule and the real frame are read from the SHIPPED source, not
 * restated here: a second copy of a constant is a second thing to drift, and
 * the drill's whole job this round is to notice when a number and the layout
 * disagree. If `dist/` were stale relative to `src/`, the "offered exactly when
 * the frame is big enough" check below fails — the parse cannot mask it.
 */
const COMPONENT_SRC = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'components', 'OrbDisclosure.tsx');
function shippedConstants() {
  const src = readFileSync(COMPONENT_SRC, 'utf8');
  const num = (name) => {
    const m = new RegExp(`export const ${name} = (\\d+);`).exec(src);
    if (!m) throw new Error(`${name} not found in ${COMPONENT_SRC}`);
    return Number(m[1]);
  };
  const frame = /export const REAL_SIDEBAR_FRAME = \{ width: (\d+), height: (\d+) \}/.exec(src);
  if (!frame) throw new Error(`REAL_SIDEBAR_FRAME not found in ${COMPONENT_SRC}`);
  return { MIN_W: num('DETAILS_MIN_WIDTH'), MIN_H: num('DETAILS_MIN_HEIGHT'), REAL: [Number(frame[1]), Number(frame[2])] };
}
const { MIN_W, MIN_H, REAL } = shippedConstants();

/**
 * Playwright is not a dependency of this plugin, so it is found where the
 * machine happens to keep it: `--playwright=<dir>`, then NODE_PATH, then a
 * plain import. A missing browser stack is reported, never skipped quietly —
 * a drill that passes because it did not run is worse than no drill.
 */
const requireFrom = createRequire(import.meta.url);
async function loadPlaywright() {
  const roots = [args.get('playwright'), ...(process.env.NODE_PATH || '').split(/[:;]/)].filter(Boolean);
  for (const root of roots) {
    for (const base of [root, dirname(root)]) {
      try { return await import(pathToFileURL(requireFrom.resolve('playwright', { paths: [base] })).href); } catch { /* try the next root */ }
    }
  }
  return import('playwright');
}
const playwright = await loadPlaywright();
// Resolved out of a directory rather than a dependency, so it may arrive as a
// CommonJS namespace whose named exports Node could not detect.
const chromium = playwright.chromium ?? playwright.default?.chromium;
if (!chromium) throw new Error('playwright resolved but exposes no chromium; pass --playwright=<node_modules dir>');

/**
 * EVERY scenario here runs against `tests/stub-host.mjs`. Nothing in this drill
 * touches a running RelayHall deployment.
 *
 * `real: true` means the frame SIZE reproduced here was measured against the
 * real host (by the parent, in their own browser) rather than computed from the
 * stylesheet. That distinction is the one this drill got wrong once: the
 * expanded sidebar was assumed to be 280 - 2x16 = 248, but the real sidebar
 * carries a scrollbar, so the widget is **237x160** — and a rule derived from
 * 248 suppressed the disclosure in the only layout that matters.
 *
 * The Orb rides `.avatar-container--widget`, which has no border and no
 * padding, so 237x160 is the ONLY geometry it occupies. 223x200 is a
 * non-identity plugin widget block — a different plugin's size, kept below
 * purely as a second shape to probe, and marked synthetic because the Orb never
 * sits there.
 *
 * The first six cover all THREE built-in Themes under BOTH OS colour schemes,
 * because the defect was a plugin that took its palette from the OS: a claim
 * about one scheme would not have caught it.
 */
const defaults = (s) => ({ theme: 'relay-dark', colorScheme: 'dark', viewport: [1440, 900], dpr: 1, bridge: 'zero', real: false, ...s });
const SCENARIOS = [
  { name: 'real-237/relay-dark/OS-light', real: true, frame: REAL, colorScheme: 'light' },
  { name: 'real-237/relay-dark/OS-dark', real: true, frame: REAL, bridge: 'active' },
  { name: 'real-237/relay-light/OS-dark', real: true, frame: REAL, theme: 'relay-light' },
  { name: 'real-237/relay-light/OS-light', real: true, frame: REAL, theme: 'relay-light', colorScheme: 'light' },
  { name: 'real-237/high-contrast/OS-light', real: true, frame: REAL, theme: 'high-contrast', colorScheme: 'light' },
  { name: 'real-237/high-contrast/OS-dark', real: true, frame: REAL, theme: 'high-contrast' },
  // A non-identity plugin widget block. The Orb never occupies it; it is here
  // only as a second shape (a 200px height) to probe, hence synthetic.
  { name: 'synthetic/other-plugin-block-223x200', frame: [223, 200], bridge: 'rich' },
  // States, at the real width.
  { name: 'real-237/unknown-activity', real: true, frame: REAL, bridge: 'unknown' },
  { name: 'real-237/reduced-motion-OS', real: true, frame: REAL, bridge: 'active', reducedMotion: 'reduce' },
  { name: 'real-237/reduced-motion-HOST', real: true, frame: REAL, bridge: 'active', hostMotion: 'reduce' },
  { name: 'real-237/panel-worst', real: true, frame: REAL, bridge: 'rich' },
  { name: 'real-237/panel-bound', real: true, frame: REAL, bridge: 'bound' },
  // Touch, small viewport, DPR 3. The drawer's own width was not measured, so
  // this runs at the real widget width rather than claiming a second layout.
  { name: 'synthetic/mobile-390-at-237', frame: REAL, viewport: [390, 844], dpr: 3, colorScheme: 'light' },
  // The compact rail, with and without the scrollbar the expanded rail has.
  { name: 'synthetic/rail-80', frame: [80, 160], bridge: 'rich' },
  { name: 'synthetic/rail-69-scrollbar', frame: [69, 160], colorScheme: 'light' },
  // The host clamps `ui.sidebar_widget.height` to 48..240; the content is
  // elastic, so both ends are measured rather than assumed.
  { name: 'synthetic/clamp-height-48', frame: [237, 48] },
  { name: 'synthetic/clamp-height-240', frame: [237, 240] },
  // Both boundaries, from each axis, one pixel apart. Each OFFERED boundary is
  // run with the WORST payload as well as a light one: the offered side of a
  // threshold is where the visible-fraction floor is tightest, and testing it
  // only with a short panel measures the easy case.
  { name: 'synthetic/withheld-minw-1', frame: [MIN_W - 1, 160], theme: 'relay-light', colorScheme: 'light', bridge: 'unknown' },
  { name: 'synthetic/offered-minw', frame: [MIN_W, 160], theme: 'relay-light', colorScheme: 'light', bridge: 'unknown' },
  { name: 'synthetic/offered-minw-worst', frame: [MIN_W, 160], theme: 'relay-light', colorScheme: 'light', bridge: 'rich' },
  { name: 'synthetic/withheld-minh-1', frame: [REAL[0], MIN_H - 1], theme: 'high-contrast' },
  { name: 'synthetic/offered-minh', frame: [REAL[0], MIN_H], theme: 'high-contrast' },
  { name: 'synthetic/offered-minh-worst', frame: [REAL[0], MIN_H], theme: 'high-contrast', bridge: 'rich' },
].map(defaults);

/** `rgb(15, 18, 22)`, `rgba(15, 18, 22, 1.00)` and `#0f1216` are the same
 *  colour; a string comparison would call them different and quietly fail a
 *  true claim. */
function colour(value) {
  const text = String(value ?? '').trim();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(text);
  if (hex) {
    const full = hex[1].length === 3 ? hex[1].split('').map((c) => c + c).join('') : hex[1];
    const n = parseInt(full, 16);
    return `${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},1.00`;
  }
  const parts = text.match(/-?[\d.]+/g);
  if (!parts || parts.length < 3) return text;
  const [r, g, b, a = '1'] = parts;
  return `${Number(r)},${Number(g)},${Number(b)},${Number(a).toFixed(2)}`;
}

/**
 * The OUTSIDE anchor for the theme claim (review F1). The drill fetches the
 * token stylesheet itself, from the same route the frame uses, and the
 * assertions compare the widget's USED colours against what the server
 * actually served. Node's fetch sends no Referer, so under `--starve-frame`
 * the anchor keeps the true values while the frame is starved — the mutation
 * then reddens a named assertion instead of sailing past an href comparison.
 */
async function servedTokens(base, theme) {
  const css = await (await fetch(`${base}/api/plugins/theme.css?theme=${theme}`)).text();
  const tokens = {};
  for (const [, name, value] of css.matchAll(/--rh-([a-z0-9-]+)\s*:\s*([^;]+);/g)) tokens[name] = value.trim();
  if (!tokens['bg-elevated']) throw new Error(`stub served no --rh-bg-elevated for ${theme}`);
  return tokens;
}

const failures = [];
const tally = new Map();
let checks = 0;
/**
 * Every check counted here is one that CAN fail where it runs. State-specific
 * checks are gated by an `if` on the state, not written as
 * `condition ? real : true` — the latter counts once per scenario while only
 * asserting in a few, which is how 432 came to include 37 that could not fail
 * (review F3). The census printed at the end says how many times each check
 * actually ran, so the total is auditable rather than merely quoted.
 */
function check(scenario, name, condition, detail) {
  checks++;
  tally.set(name, (tally.get(name) ?? 0) + 1);
  if (!condition) failures.push(`${scenario} :: ${name}${detail === undefined ? '' : ` — ${detail}`}`);
}

/** Read pixels out of a PNG buffer using the browser itself, no image lib. */
async function samplePixels(page, png, fractions) {
  return page.evaluate(async ({ data, points }) => {
    const image = new Image();
    image.src = data;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0);
    return {
      imagePixels: [image.width, image.height],
      samples: points.map(([fx, fy]) => {
        const x = Math.min(image.width - 1, Math.max(0, Math.round(fx * (image.width - 1))));
        const y = Math.min(image.height - 1, Math.max(0, Math.round(fy * (image.height - 1))));
        const d = ctx.getImageData(x, y, 1, 1).data;
        return { at: [x, y], rgba: `rgba(${d[0]}, ${d[1]}, ${d[2]}, ${(d[3] / 255).toFixed(2)})` };
      }),
    };
  }, { data: `data:image/png;base64,${png.toString('base64')}`, points: fractions });
}

const host = await startStubHost({ distDir: DIST, starveFrame: args.has('starve-frame'), tagTokens: args.has('tag-tokens') });
const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const records = [];
const TOKENS = {};
for (const theme of ['relay-dark', 'relay-light', 'high-contrast']) TOKENS[theme] = await servedTokens(host.url, theme);

/** `--only=<substring>` narrows the matrix; used by the red proofs. */
const ONLY = typeof args.get('only') === 'string' ? args.get('only') : null;
const SELECTED = ONLY ? SCENARIOS.filter((s) => s.name.includes(ONLY)) : SCENARIOS;
if (!SELECTED.length) throw new Error(`--only=${ONLY} selected no scenario`);

for (const scenario of SELECTED) {
  const context = await browser.newContext({
    viewport: { width: scenario.viewport[0], height: scenario.viewport[1] },
    deviceScaleFactor: scenario.dpr,
    colorScheme: scenario.colorScheme,
    reducedMotion: scenario.reducedMotion || 'no-preference',
  });
  // Counts the two things a second widget instance would duplicate. Installed
  // before any page script runs, in every frame.
  //
  // `window.parent` is deliberately NOT wrapped: the bridge authenticates a
  // frame with `event.source !== target.parent`, so a proxy in front of it
  // silently drops every payload and every scenario then measures an offline
  // widget. The ready-post count is taken on the host side instead.
  await context.addInitScript(() => {
    window.__spy = { intervals: [], messageListeners: 0 };
    const nativeSetInterval = window.setInterval.bind(window);
    window.setInterval = (fn, ms, ...rest) => { window.__spy.intervals.push(ms); return nativeSetInterval(fn, ms, ...rest); };
    const nativeAdd = window.addEventListener.bind(window);
    window.addEventListener = (type, ...rest) => { if (type === 'message') window.__spy.messageListeners++; return nativeAdd(type, ...rest); };
  });

  const page = await context.newPage();
  const url = `${host.url}/host.html?theme=${scenario.theme}&bridge=${scenario.bridge}`
    + `&w=${scenario.frame[0]}&h=${scenario.frame[1]}${scenario.hostMotion ? `&motion=${scenario.hostMotion}` : ''}`;
  await page.goto(url, { waitUntil: 'load' });

  const frame = await page.waitForFunction(() => {
    const f = document.getElementById('orb');
    return !!(f && f.contentDocument && f.contentDocument.querySelector('.telemetry-orb'));
  }).then(() => page.frames().find((f) => f.url().includes('/plugins/nim-orb')));
  // Let the bridge land and the engine settle.
  await page.waitForTimeout(1500);

  const top = await page.evaluate(() => ({
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    devicePixelRatio: window.devicePixelRatio,
    hostTheme: document.documentElement.getAttribute('data-theme'),
    hostMotion: document.documentElement.getAttribute('data-reduced-motion'),
    railBackground: getComputedStyle(document.getElementById('rail')).backgroundColor,
    frameBox: document.getElementById('orb').getBoundingClientRect().toJSON(),
    sandbox: document.getElementById('orb').getAttribute('sandbox'),
    posts: window.__hostPosts,
    readyPostsReceived: window.__readyReceived,
  }));

  const inner = await frame.evaluate(() => {
    const root = document.querySelector('.telemetry-orb');
    const chip = document.querySelector('.orb-chip');
    const panel = document.getElementById('orb-telemetry-details');
    const link = document.getElementById('rh-theme');
    const chipBox = chip ? chip.getBoundingClientRect() : null;
    const dot = chip ? chip.querySelector('.orb-chip__dot') : null;
    const dotStyle = dot ? getComputedStyle(dot) : null;
    return {
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      devicePixelRatio: window.devicePixelRatio,
      build: window.__nimOrbBuild ?? null,
      htmlBackground: getComputedStyle(document.documentElement).backgroundColor,
      bodyBackground: getComputedStyle(document.body).backgroundColor,
      surfaceBackground: root ? getComputedStyle(root).backgroundColor : null,
      surfaceColor: root ? getComputedStyle(root).color : null,
      occupiedHeight: document.documentElement.scrollHeight,
      clientHeight: document.documentElement.clientHeight,
      overflows: document.documentElement.scrollHeight > document.documentElement.clientHeight + 1,
      overflowsX: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
      occupiedWidth: document.documentElement.scrollWidth,
      permanentText: document.body.innerText.replace(/\s+/g, ' ').trim(),
      themeLink: link ? link.getAttribute('href') : null,
      hostThemeSeen: (() => { try { return parent.document.documentElement.getAttribute('data-theme'); } catch { return 'UNREACHABLE'; } })(),
      chip: chip ? {
        tag: chip.tagName.toLowerCase(),
        role: chip.getAttribute('role'),
        label: chip.getAttribute('aria-label'),
        title: chip.getAttribute('title'),
        expanded: chip.getAttribute('aria-expanded'),
        controls: chip.getAttribute('aria-controls'),
        dot: dot?.className ?? null,
        dotBackground: dotStyle?.backgroundColor ?? null,
        dotBorderColor: dotStyle?.borderTopColor ?? null,
        size: [Math.round(chipBox.width), Math.round(chipBox.height)],
        background: getComputedStyle(chip).backgroundColor,
        color: getComputedStyle(chip).color,
      } : null,
      // Withheld (review F2): below DETAILS_MIN_WIDTH the control is a status
      // indicator and the panel is not rendered at all.
      offersDetails: !!panel && chip?.tagName === 'BUTTON',
      panelPresent: !!panel,
      panelHidden: panel ? panel.hasAttribute('hidden') : null,
      canvas: !!document.querySelector('canvas'),
      staticOrb: !!document.querySelector('.static-orb'),
      hasEngine: !!window.__nimOrbEngine,
      runningAnimations: document.getAnimations().filter((a) => a.playState === 'running').length,
      reducedMotionAttr: document.documentElement.getAttribute('data-reduced-motion'),
      focusOrder: [...document.querySelectorAll('a[href],button,select,input,textarea,summary,[tabindex]:not([tabindex="-1"])')]
        .map((el) => el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (el.className ? '.' + String(el.className).split(' ')[0] : '')),
      spy: window.__spy,
      legacyDetails: !!document.querySelector('details'),
    };
  });

  // Keyboard drill: Tab in, Enter to open, Tab into the panel, Escape to close.
  let keyboard = null;
  if (inner.offersDetails) {
    await frame.evaluate(() => {
      document.body.setAttribute('tabindex', '-1');
      document.body.focus();
      if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
      document.body.focus();
    });
    await page.keyboard.press('Tab');
    const afterTab = await frame.evaluate(() => document.activeElement?.className ?? null);
    await page.keyboard.press('Enter');
    const afterEnter = await frame.evaluate(() => {
      const panel = document.getElementById('orb-telemetry-details');
      const style = getComputedStyle(panel);
      return {
        expanded: document.querySelector('button.orb-chip').getAttribute('aria-expanded'),
        panelHidden: panel.hasAttribute('hidden'),
        panelText: panel.innerText.replace(/\s+/g, ' ').trim().slice(0, 240),
        // USED values, not an href (review F1).
        panelBackground: style.backgroundColor,
        panelColor: style.color,
        // What the disclosure WANTS to be tall, for the manifest height the
        // widget's content justifies. `scrollHeight` is content + padding.
        panelContentHeight: panel.scrollHeight,
        panelBoxHeight: Math.round(panel.getBoundingClientRect().height),
        panelScrolls: panel.scrollHeight > panel.clientHeight + 1,
        // Four decimals on purpose: the tightest offered case clears the floor
        // by thousandths, and two decimals would round that margin away.
        visibleFraction: Number((panel.clientHeight / panel.scrollHeight).toFixed(4)),
      };
    });
    if (SHOTS) await (await page.$('#orb')).screenshot({ path: join(SHOTS, `${scenario.name.replace(/[^\w.-]+/g, '_')}--open.png`) });
    await page.keyboard.press('Tab');
    const afterSecondTab = await frame.evaluate(() => document.activeElement?.id || document.activeElement?.className || null);
    await page.keyboard.press('Escape');
    const afterEscape = await frame.evaluate(() => ({
      expanded: document.querySelector('button.orb-chip').getAttribute('aria-expanded'),
      panelHidden: document.getElementById('orb-telemetry-details').hasAttribute('hidden'),
      focused: document.activeElement?.className ?? null,
    }));
    await page.keyboard.press(' ');
    const afterSpace = await frame.evaluate(() => document.querySelector('button.orb-chip').getAttribute('aria-expanded'));

    // The panel's SECOND view (O-1 repair): provenance and the explanation
    // moved behind "About these numbers" so the readings meet the floor. Hidden content is
    // still offered content, so that view is reached the way a keyboard user
    // reaches it and measured against the SAME floor.
    let about = null;
    const aboutButton = await frame.evaluate(() => !!document.querySelector('button.orb-panel__about'));
    if (aboutButton) {
      let tabs = 0;
      let focused = null;
      while (tabs < 6) {
        await page.keyboard.press('Tab');
        tabs++;
        focused = await frame.evaluate(() => document.activeElement?.className ?? null);
        if (/orb-panel__about/.test(focused ?? '')) break;
      }
      const measureView = () => frame.evaluate(() => {
        const panel = document.getElementById('orb-telemetry-details');
        const toggle = document.querySelector('button.orb-panel__about');
        const chip = document.querySelector('button.orb-chip').getBoundingClientRect();
        const box = toggle.getBoundingClientRect();
        return {
          expanded: toggle.getAttribute('aria-expanded'),
          controls: toggle.getAttribute('aria-controls'),
          label: toggle.textContent,
          toggleHidden: toggle.hidden,
          toggleSize: [Math.round(box.width), Math.round(box.height)],
          toggleBackground: getComputedStyle(toggle).backgroundColor,
          overlapsChip: !(box.right <= chip.left || box.left >= chip.right || box.bottom <= chip.top || box.top >= chip.bottom),
          insideFrame: box.left >= 0 && box.top >= 0 && box.right <= window.innerWidth && box.bottom <= window.innerHeight,
          readingsHidden: panel.querySelector('.orb-panel__readings')?.hidden ?? null,
          noteHidden: document.getElementById('orb-telemetry-about')?.hidden ?? null,
          panelText: panel.innerText.replace(/\s+/g, ' ').trim(),
          visibleFraction: Number((panel.clientHeight / panel.scrollHeight).toFixed(4)),
          panelContentHeight: panel.scrollHeight,
        };
      });
      const reached = /orb-panel__about/.test(focused ?? '');
      let aboutView = null;
      let backView = null;
      if (reached) {
        await page.keyboard.press('Enter');
        aboutView = await measureView();
        await page.keyboard.press('Enter');
        backView = await measureView();
      }
      about = { reached, tabs, focused, aboutView, backView };
    }
    await page.keyboard.press('Escape');
    const afterClose = await frame.evaluate(() => ({
      aboutHidden: document.querySelector('button.orb-panel__about')?.hidden ?? null,
      expanded: document.querySelector('button.orb-chip').getAttribute('aria-expanded'),
    }));
    keyboard = { afterTab, afterEnter, afterSecondTab, afterEscape, afterSpace, about, afterClose };
  }

  const handle = await page.$('#orb');
  const png = await handle.screenshot();
  if (SHOTS) await writeFile(join(SHOTS, `${scenario.name.replace(/[^\w.-]+/g, '_')}.png`), png);
  const probe = await context.newPage();
  await probe.goto('about:blank');
  // The first three are corners the orb does not draw into, and are the ones
  // asserted; the last two land ON the visualisation and are recorded only.
  // The bottom-RIGHT corner is deliberately not a background sample — that is
  // where the disclosure button sits.
  const pixels = await samplePixels(probe, png, [[0.02, 0.03], [0.98, 0.03], [0.02, 0.97], [0.5, 0.5], [0.95, 0.9]]);
  await probe.close();

  // Derived from the scenario INPUT, never from its name: a check keyed on a
  // name string silently stops asserting the moment a scenario is renamed.
  const expectReduced = scenario.reducedMotion === 'reduce' || scenario.hostMotion === 'reduce';
  records.push({ scenario: scenario.name, real: scenario.real, bridge: scenario.bridge, expectReduced, url, top, inner, keyboard, pixels });
  await context.close();
}

await browser.close();
await host.close();

console.log(JSON.stringify(records, null, 2));

if (!MEASURE_ONLY) {
  for (const r of records) {
    const s = r.scenario;
    // Fail loudly rather than throwing past the count if nothing rendered.
    check(s, 'a status control is rendered', !!r.inner.chip);
    if (!r.inner.chip) continue;
    // UI-01: the widget paints nothing, so the host's surface is what shows.
    check(s, 'widget surface is transparent', colour(r.inner.surfaceBackground) === '0,0,0,0.00', r.inner.surfaceBackground);
    check(s, 'widget body is transparent', colour(r.inner.bodyBackground) === '0,0,0,0.00', r.inner.bodyBackground);
    check(s, 'rendered corner pixels ARE the host rail', r.pixels.samples.slice(0, 3).every((p) => colour(p.rgba) === colour(r.top.railBackground)),
      `${JSON.stringify(r.pixels.samples.slice(0, 3).map((p) => p.rgba))} vs rail ${r.top.railBackground}`);
    // UI-01: the token stylesheet asks for the Theme the host is actually on.
    check(s, 'theme stylesheet names the host Theme', r.inner.themeLink === `/api/plugins/theme.css?theme=${r.top.hostTheme}`, r.inner.themeLink);
    check(s, 'host document element is reachable', r.inner.hostThemeSeen === r.top.hostTheme, r.inner.hostThemeSeen);

    // UI-01, the seam itself: USED colours, against the stylesheet the server
    // actually served. The href check above says a link points somewhere; these
    // say the tokens in it reached the pixels. An empty stylesheet served only
    // to the frame (`--starve-frame`) passes the href check and reddens these.
    const tokens = TOKENS[r.top.hostTheme];
    check(s, 'chip background is the served --rh-bg-elevated',
      colour(r.inner.chip.background) === colour(tokens['bg-elevated']),
      `${r.inner.chip.background} vs ${tokens['bg-elevated']}`);
    check(s, 'chip foreground is the served --rh-text-secondary',
      colour(r.inner.chip.color) === colour(tokens['text-secondary']),
      `${r.inner.chip.color} vs ${tokens['text-secondary']}`);

    // UI-02: no permanent prose, no pale panel, nothing overflowing 160px.
    check(s, 'no permanent prose', r.inner.permanentText === '', JSON.stringify(r.inner.permanentText));
    check(s, 'no legacy <details>', r.inner.legacyDetails === false);
    check(s, 'widget does not overflow its declared height', r.inner.overflows === false,
      `${r.inner.occupiedHeight} > ${r.inner.clientHeight}`);
    check(s, 'occupied height equals the declared height', r.inner.occupiedHeight === r.top.frameBox.height, `${r.inner.occupiedHeight}`);

    // Exactly ONE poller and ONE bridge registration.
    check(s, 'exactly one interval', r.inner.spy.intervals.length === 1, JSON.stringify(r.inner.spy.intervals));
    check(s, 'the one interval is the status clock', r.inner.spy.intervals[0] === 1000, JSON.stringify(r.inner.spy.intervals));
    check(s, 'exactly one window message listener', r.inner.spy.messageListeners === 1, String(r.inner.spy.messageListeners));
    check(s, 'exactly one plugin-ready post', r.top.readyPostsReceived === 1, String(r.top.readyPostsReceived));
    // A bridge that never landed would make every reading below vacuous.
    check(s, 'the bridge actually delivered', r.inner.chip && !/^Offline/.test(r.inner.chip.label), r.inner.chip?.label);

    // The honest distinction between zero, unknown and stale. Each of these
    // runs ONLY in the scenarios that can produce its state (review F3): a
    // `condition ? real : true` check cannot fail where the condition is false,
    // and counting it would inflate the total with no information.
    const unknown = /Activity unknown/.test(r.inner.chip.label);
    const zero = /\b0 observed active sessions/.test(r.inner.chip.label);
    const active = /\b[1-9]\d*\+? observed active session/.test(r.inner.chip.label);
    if (unknown) {
      check(s, 'unknown is never rendered as zero', !/\b0 observed/.test(r.inner.chip.label), r.inner.chip.label);
      check(s, 'unknown uses the ring dot', /orb-chip__dot--unsure/.test(r.inner.chip.dot), r.inner.chip.dot);
      check(s, 'the ring is the served --rh-status-warning, and hollow',
        colour(r.inner.chip.dotBorderColor) === colour(tokens['status-warning']) && colour(r.inner.chip.dotBackground) === '0,0,0,0.00',
        `${r.inner.chip.dotBorderColor} / ${r.inner.chip.dotBackground} vs ${tokens['status-warning']}`);
    }
    if (zero) {
      check(s, 'zero uses the filled idle dot', /orb-chip__dot--idle/.test(r.inner.chip.dot), r.inner.chip.dot);
      check(s, 'the idle dot is the served --rh-text-tertiary, and solid',
        colour(r.inner.chip.dotBackground) === colour(tokens['text-tertiary']),
        `${r.inner.chip.dotBackground} vs ${tokens['text-tertiary']}`);
    }
    if (active) {
      check(s, 'the active dot is the served --rh-status-success',
        colour(r.inner.chip.dotBackground) === colour(tokens['status-success']),
        `${r.inner.chip.dotBackground} vs ${tokens['status-success']}`);
    }

    // Reduced motion, from either input.
    // Two-sided: the engine must be absent when motion is reduced and PRESENT
    // when it is not, so neither half can pass by doing nothing.
    const reduced = r.expectReduced;
    check(s, 'reduced motion drops the animated canvas', reduced ? r.inner.canvas === false && r.inner.staticOrb === true : r.inner.canvas === true,
      `canvas=${r.inner.canvas} static=${r.inner.staticOrb}`);
    check(s, 'reduced motion drops the WebGL engine', r.inner.hasEngine === !reduced, `hasEngine=${r.inner.hasEngine}`);
    check(s, 'the resolved motion preference is mirrored onto our root',
      r.inner.reducedMotionAttr === (reduced ? 'reduce' : 'no-preference'), String(r.inner.reducedMotionAttr));

    // The size rule itself, asserted in BOTH directions so neither half can
    // pass by doing nothing: big enough frames must offer the disclosure,
    // small ones must withhold it. 160x128 are DETAILS_MIN_WIDTH and
    // DETAILS_MIN_HEIGHT in OrbDisclosure.tsx.
    check(s, 'the disclosure is offered exactly when the frame is big enough',
      r.inner.offersDetails === (r.inner.innerWidth >= MIN_W && r.inner.innerHeight >= MIN_H),
      `${r.inner.innerWidth}x${r.inner.innerHeight} vs ${MIN_W}x${MIN_H} -> ${r.inner.offersDetails}`);

    // The check this round exists for: a geometry measured from the real host
    // must never be on the withheld side of the rule. A threshold derived from
    // a computed width once was, and nothing failed.
    if (r.real) {
      check(s, 'a REAL measured layout offers the disclosure', r.inner.offersDetails === true,
        `${r.inner.innerWidth}x${r.inner.innerHeight}`);
    }

    if (r.inner.offersDetails) {
      // Operable from the keyboard.
      check(s, 'chip is the first focus stop', /orb-chip/.test(r.keyboard.afterTab ?? ''), r.keyboard.afterTab);
      check(s, 'Enter opens the panel', r.keyboard.afterEnter.expanded === 'true' && r.keyboard.afterEnter.panelHidden === false, JSON.stringify(r.keyboard.afterEnter));
      check(s, 'panel content is readable when open', (r.keyboard.afterEnter.panelText ?? '').length > 20, r.keyboard.afterEnter.panelText);
      check(s, 'panel follows the chip in focus order', r.keyboard.afterSecondTab === 'orb-telemetry-details', r.keyboard.afterSecondTab);
      check(s, 'Escape closes and returns focus', r.keyboard.afterEscape.expanded === 'false' && /orb-chip/.test(r.keyboard.afterEscape.focused ?? ''), JSON.stringify(r.keyboard.afterEscape));
      check(s, 'Space toggles the panel', r.keyboard.afterSpace === 'true', r.keyboard.afterSpace);
      check(s, 'touch target is at least 24x24 CSS px', r.inner.chip.size[0] >= 24 && r.inner.chip.size[1] >= 24, JSON.stringify(r.inner.chip.size));
      // The panel's own USED colours come from the served tokens too (F1).
      check(s, 'panel background is the served --rh-bg-elevated',
        colour(r.keyboard.afterEnter.panelBackground) === colour(tokens['bg-elevated']),
        `${r.keyboard.afterEnter.panelBackground} vs ${tokens['bg-elevated']}`);
      check(s, 'panel text is the served --rh-text-primary',
        colour(r.keyboard.afterEnter.panelColor) === colour(tokens['text-primary']),
        `${r.keyboard.afterEnter.panelColor} vs ${tokens['text-primary']}`);
      // The acceptability bar, stated as a number rather than a judgement: the
      // review accepted 160/405 = 0.40 of the worst panel visible at 248x160,
      // so anything the widget still OFFERS must stay near it. This is the
      // check that found the height hole the width rule alone left open.
      check(s, 'at least 30% of the panel is visible when open',
        r.keyboard.afterEnter.visibleFraction >= 0.3, String(r.keyboard.afterEnter.visibleFraction));

      // The second view, held to the same floor and reached from the keyboard.
      const a = r.keyboard.about;
      check(s, 'the sidebar panel offers its "About these numbers" view', !!a, String(a));
      if (a) {
        check(s, 'the About toggle is reachable by Tab from the open panel', a.reached, `${a.tabs} tabs, focus ${a.focused}`);
        if (a.reached) {
          const v = a.aboutView;
          const b = a.backView;
          check(s, 'Enter on the toggle shows provenance and the explanation and hides the readings',
            v.expanded === 'true' && v.noteHidden === false && v.readingsHidden === true && /Only your scoped RelayHall telemetry/.test(v.panelText)
              && /Projection observed/.test(v.panelText),
            JSON.stringify({ ...v, panelText: v.panelText.slice(0, 80) }));
          check(s, 'the toggle names the way back', v.label === 'Back to the readings', v.label);
          check(s, 'at least 30% of the About view is visible', v.visibleFraction >= 0.3, String(v.visibleFraction));
          check(s, 'Enter again returns to the readings', b.expanded === 'false' && b.readingsHidden === false && b.noteHidden === true
            && b.label === 'About these numbers', JSON.stringify({ ...b, panelText: b.panelText.slice(0, 80) }));
          check(s, 'the readings carry every O-1 row', ['Quiet sessions', 'Orphaned sessions', 'Board queue', 'Board handbacks'].every((t) => b.panelText.includes(t)),
            b.panelText.slice(0, 400));
          check(s, 'the toggle does not overlap the chip', v.overlapsChip === false && b.overlapsChip === false, JSON.stringify(v.toggleSize));
          check(s, 'the toggle sits inside the frame', v.insideFrame === true && b.insideFrame === true, JSON.stringify(v.toggleSize));
          check(s, 'the toggle is at least 24 CSS px tall', v.toggleSize[1] >= 24, JSON.stringify(v.toggleSize));
          check(s, 'toggle background is the served --rh-bg-elevated', colour(v.toggleBackground) === colour(tokens['bg-elevated']),
            `${v.toggleBackground} vs ${tokens['bg-elevated']}`);
          check(s, 'the toggle points at the explanation', v.controls === 'orb-telemetry-about', String(v.controls));
        }
      }
      check(s, 'closing the panel hides the toggle', r.keyboard.afterClose.aboutHidden === true && r.keyboard.afterClose.expanded === 'false',
        JSON.stringify(r.keyboard.afterClose));
    } else {
      // Withheld (review F2): nothing to open, and the chip says so.
      check(s, 'no panel is rendered at all', r.inner.panelPresent === false, String(r.inner.panelPresent));
      check(s, 'the control is a labelled status indicator, not a button',
        r.inner.chip.tag === 'span' && r.inner.chip.role === 'img', `${r.inner.chip.tag}/${r.inner.chip.role}`);
      check(s, 'nothing in the widget is focusable', r.inner.focusOrder.length === 0, JSON.stringify(r.inner.focusOrder));
      check(s, 'the chip still carries the honest reading',
        /(Activity unknown|observed active session)/.test(r.inner.chip.label), r.inner.chip.label);
      check(s, 'the chip says plainly why there is nothing to open',
        /widen the sidebar/i.test(r.inner.chip.label) && /widen the sidebar/i.test(r.inner.chip.title), r.inner.chip.label);
      check(s, 'no aria-controls pointing at nothing', r.inner.chip.controls === null, String(r.inner.chip.controls));
    }
  }

  // Whole-matrix checks. They need the whole matrix to mean anything, so they
  // run only on an unfiltered pass — under `--only` they would fail for the
  // filtering rather than for the code, which is noise, not a finding.
  if (!ONLY) {
    // Cross-scenario discrimination: a constant palette would satisfy every
    // per-row token check above, so require the Themes to actually differ.
    const byTheme = new Map(records.map((r) => [r.top.hostTheme, colour(r.inner.chip.background)]));
    check('matrix', 'the chip background differs between all three Themes',
      new Set(byTheme.values()).size === byTheme.size && byTheme.size === 3, JSON.stringify([...byTheme]));
    // This inspects the STUB's own iframe, so it proves the fixture mirrors the
    // host, not what the host does. The host fact — that the sandbox permits
    // neither top navigation nor popups, which is why the withheld chip cannot
    // offer "open the full page" instead — lives in the core at
    // frontend/src/components/PluginSidebarWidget.tsx:15 and is not measured
    // here. Naming it for what it inspects keeps the two apart.
    check('matrix', 'the stub fixture mirrors the host sandbox attribute',
      records.every((r) => r.top.sandbox === 'allow-same-origin allow-scripts'), records[0]?.top.sandbox);
    // Both sides of the size rule are actually exercised by this matrix.
    check('matrix', 'the matrix covers both offered and withheld frames',
      records.some((r) => r.inner.offersDetails) && records.some((r) => !r.inner.offersDetails),
      `${records.filter((r) => r.inner.offersDetails).length} offered / ${records.filter((r) => !r.inner.offersDetails).length} withheld`);
    // ...and that the acceptance evidence is anchored on measured geometry
    // rather than on fixtures. A matrix of synthetic sizes is what let a rule
    // derived from a computed width look fully verified.
    const real = records.filter((r) => r.real);
    check('matrix', 'the acceptance matrix runs at REAL measured geometry',
      real.length >= 6 && real.every((r) => r.inner.offersDetails),
      `${real.length} real scenarios, ${real.filter((r) => r.inner.offersDetails).length} offering`);
    check('matrix', 'all three Themes are covered at the REAL width',
      new Set(real.filter((r) => r.inner.innerWidth === REAL[0]).map((r) => r.top.hostTheme)).size === 3,
      JSON.stringify([...new Set(real.map((r) => r.top.hostTheme))]));
    // The offered side of each boundary is where the floor is tightest, so it
    // must be measured with the WORST payload and not only a short panel.
    const worstAt = (w, h) => records.some((r) => r.bridge === 'rich' && r.inner.offersDetails
      && r.inner.innerWidth === w && r.inner.innerHeight === h);
    check('matrix', 'each offered boundary is measured with the worst payload',
      worstAt(MIN_W, 160) && worstAt(REAL[0], MIN_H),
      `minw=${worstAt(MIN_W, 160)} minh=${worstAt(REAL[0], MIN_H)}`);
    const offered = records.filter((r) => r.keyboard);
    // The worst payload must actually carry the O-1 rows at their worst, or the
    // floor above is measured against a shorter panel than the product can show.
    const worstRows = records.filter((r) => r.bridge === 'rich' && r.keyboard?.about?.backView);
    check('matrix', 'the worst payload renders every O-1 row at its longest',
      worstRows.length > 0 && worstRows.every((r) => ['2 not observed for over 5 minutes', '2 with no observation for over 24 h',
        "Not reported — outside this connection's reach", '1234 handbacks in the last hour (20.57 jobs/minute)']
        .every((t) => r.keyboard.about.backView.panelText.includes(t))),
      worstRows[0]?.keyboard.about.backView.panelText.slice(0, 600));
    const tightest = offered.reduce((a, b) => (a.keyboard.afterEnter.visibleFraction <= b.keyboard.afterEnter.visibleFraction ? a : b));
    console.error(`\ntightest offered case: ${tightest.scenario} at ${tightest.inner.innerWidth}x${tightest.inner.innerHeight}`
      + ` -> ${tightest.keyboard.afterEnter.visibleFraction} visible (floor 0.3);`
      + ` real layout ${REAL[0]}x${REAL[1]} worst payload -> `
      + `${records.filter((r) => r.real && r.bridge === 'rich')[0]?.keyboard.afterEnter.visibleFraction}`);
  }

  // Printed, not narrated: which sizes were measured against the real host and
  // which are probes, and what each one resolved to.
  const realCount = records.filter((r) => r.real).length;
  console.error(`\nscenario table — ${realCount} real / ${records.length - realCount} synthetic`
    + `  (real = the frame SIZE was measured against the running host; every run here is against tests/stub-host.mjs)`);
  console.error('  kind       frame     disclosure  panel');
  for (const r of records) {
    const k = r.keyboard ? r.keyboard.afterEnter : null;
    console.error(`  ${(r.real ? 'REAL' : 'synthetic').padEnd(10)} ${`${r.inner.innerWidth}x${r.inner.innerHeight}`.padEnd(9)} `
      + `${(r.inner.offersDetails ? 'offered' : 'withheld').padEnd(11)} `
      + `${k ? `${k.panelContentHeight}px ${k.visibleFraction} visible` : '-'}`
      + `${r.keyboard?.about?.aboutView ? ` | about ${r.keyboard.about.aboutView.panelContentHeight}px ${r.keyboard.about.aboutView.visibleFraction}` : ''}   ${r.scenario}`);
  }
  console.error(`\ncheck census (${tally.size} distinct checks over ${records.length} scenarios):`);
  for (const [name, count] of [...tally].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) {
    console.error(`  ${String(count).padStart(3)}x  ${name}`);
  }
  console.error(`\n${checks - failures.length}/${checks} checks passed`);
  if (failures.length) {
    for (const f of failures) console.error('FAIL ' + f);
    process.exit(1);
  }
  console.error('dom-drill OK');
}
