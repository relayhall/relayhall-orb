/**
 * A local stand-in for the RelayHall shell, for the DOM drill in dom-drill.mjs.
 * Nothing here is shipped and nothing here talks to a real deployment.
 *
 * It reproduces the three things the widget actually depends on:
 *  1. the proxy mount — dist/ is served under `/api/plugins/nim-orb/` with an
 *     SPA fallback, exactly like the plugin's nginx.conf behind the backend
 *     proxy, so `resolveOrbRoute` and `themeStylesheetHref` see a real path;
 *  2. `GET /api/plugins/theme.css` — the public token route
 *     (docs/plugin-development.md). The tables below are a TEST STUB holding
 *     only the tokens this widget uses; the authoritative tables live in the
 *     core's backend/src/services/pluginTheme.ts and nothing here is a claim
 *     about them;
 *  3. the host page — `data-theme` / `data-reduced-motion` on the document
 *     element, and an iframe mounted the way PluginSidebarWidget mounts it
 *     (`sandbox="allow-same-origin allow-scripts"`, declared height), fed by a
 *     bridge poster that speaks the `relayhall-plugin-data` v1 protocol.
 */

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, normalize, extname } from 'node:path';
import { createRequire } from 'node:module';

// The deterministic state fixtures (O-1): the same list tests/run.cjs pins.
const { FIXTURES, materialize } = createRequire(import.meta.url)('./orb-fixtures.cjs');

const MOUNT = '/api/plugins/nim-orb';

const TOKENS = {
  'relay-dark': {
    'bg-app': '#0f1216', 'bg-surface': '#161a20', 'bg-surface-hover': '#1a1f27', 'bg-elevated': '#1d232b',
    'text-primary': '#f2f4f7', 'text-secondary': '#d9dee5', 'text-tertiary': '#8892a0', 'text-warning': '#fbbf24',
    'border-default': 'rgba(255, 255, 255, 0.12)', 'accent-color': '#14b8a6',
    'status-success': '#4ade80', 'status-warning': '#fbbf24',
    'radius-md': '0.75rem', 'font-body': "'IBM Plex Sans', -apple-system, sans-serif",
  },
  'relay-light': {
    'bg-app': '#e9edf2', 'bg-surface': '#f7f9fb', 'bg-surface-hover': '#f2f4f7', 'bg-elevated': '#ffffff',
    'text-primary': '#0f1216', 'text-secondary': '#2a323d', 'text-tertiary': '#5b6675', 'text-warning': '#854d0e',
    'border-default': 'rgba(15, 18, 22, 0.16)', 'accent-color': '#0f766e',
    'status-success': '#166534', 'status-warning': '#854d0e',
    'radius-md': '0.75rem', 'font-body': "'IBM Plex Sans', -apple-system, sans-serif",
  },
  'high-contrast': {
    'bg-app': '#000000', 'bg-surface': '#000000', 'bg-surface-hover': '#0a0d11', 'bg-elevated': '#0f1216',
    'text-primary': '#ffffff', 'text-secondary': '#f2f4f7', 'text-tertiary': '#d9dee5', 'text-warning': '#fcd34d',
    'border-default': '#d9dee5', 'accent-color': '#5eead4',
    'status-success': '#86efac', 'status-warning': '#fcd34d',
    'radius-md': '0.75rem', 'font-body': "'IBM Plex Sans', -apple-system, sans-serif",
  },
};

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json' };

/**
 * `tagTokens` replaces every COLOUR token with a unique sentinel, keeping the
 * names and the non-colour tokens untouched.
 *
 * Why it exists: RelayHall publishes `--rh-status-warning` and
 * `--rh-text-warning` with the SAME value in all three built-in Themes, so an
 * assertion that the ring's border equals `status-warning` is satisfied just as
 * well by a rule that used `text-warning`. The check could not distinguish the
 * thing it named — it was satisfied by the very sameness it existed to rule
 * out. Under tagged tokens no two colours coincide, so every used-value
 * assertion in the drill becomes discriminating, not only that one.
 *
 * The sentinels are deliberately not plausible palette values: nothing here is
 * a claim about the host's colours, only about which token reached which pixel.
 */
function tagged(table, themeIndex) {
  let i = 0;
  const byte = (n) => n.toString(16).padStart(2, '0');
  return Object.fromEntries(Object.entries(table).map(([name, value]) => {
    const isColour = value.startsWith('#') || value.startsWith('rgb');
    if (!isColour) return [name, value];
    const n = i++;
    // Red encodes the THEME and green/blue the TOKEN, so the sentinels stay
    // distinct along both axes: tagging must not destroy the cross-Theme
    // difference that the discrimination check depends on.
    return [name, `#${byte(0x11 * (themeIndex + 1))}${byte(0x20 + n)}${byte(0x80 + n)}`];
  }));
}

function themeCss(requested, tagTokens = false) {
  const name = Object.hasOwn(TOKENS, requested ?? '') ? requested : 'relay-dark';
  const table = tagTokens ? tagged(TOKENS[name], Object.keys(TOKENS).indexOf(name)) : TOKENS[name];
  const body = Object.entries(table).map(([k, v]) => `  --rh-${k}: ${v};`).join('\n');
  return `/* stub plugin theme: ${name}${tagTokens ? ' (tagged sentinels)' : ''} */\n:root {\n${body}\n}\n`;
}

/**
 * `unknown` omits `sessions` entirely, which is how the projection reaches
 * `active === null` rather than a count of zero.
 *
 * `rich` and `bound` exist to size the disclosure panel honestly: 200 sessions
 * (the projection's cap, so the reading becomes "196+ … · +189 beyond visual
 * cap"), two competing metric sources (so the source `<select>` appears and
 * both metrics resolve to their long "Unknown — …" readings), and source names
 * at a realistic 24 characters or at the parser's 160-character bound.
 *
 * Since 2.1.0 they also carry the LONGEST reading each O-1 row can produce, so
 * the worst panel is measured with the new rows at their worst rather than at
 * "None" / "Not reported": two quiet and two orphaned sessions among the 200,
 * a board queue the board could not count for this connection ("Not reported —
 * outside this connection's reach") and a four-digit handback count with its
 * rate ("1234 handbacks in the last hour (20.57 jobs/minute)").
 */
const BRIDGE_KINDS = ['active', 'zero', 'unknown', 'rich', 'bound'];

/**
 * `fixture:<name>` serves one deterministic state fixture from orb-fixtures.cjs,
 * rebased onto the wall clock at every post (GET /fixture?name=<name> returns
 * the payload). A fixture without a bridge, or one whose frame received nothing
 * for over 30 s, is served as silence (null): the host never posts, which is how
 * a real frame reaches 'offline'.
 *
 * It is the LIVE copy (`live: true`): the frame evaluates the payload on a clock
 * that keeps moving after the post, so a session that sits exactly on a boundary
 * is served LIVE_MARGIN inside it. The exact boundary is the unit test's job.
 */
const fixtureByName = (name) => FIXTURES.find((f) => f.name === name);
function fixturePayload(name, at) {
  const f = fixtureByName(name);
  if (!f) return undefined;
  return f.receivedAgo ? null : materialize(f, at, { live: true });
}

function hostPage(params) {
  const theme = Object.hasOwn(TOKENS, params.get('theme') ?? '') ? params.get('theme') : 'relay-dark';
  const motion = params.get('motion') || '';
  const requested = params.get('bridge') ?? '';
  const isFixture = requested.startsWith('fixture:') && !!fixtureByName(requested.slice('fixture:'.length));
  const bridge = isFixture || BRIDGE_KINDS.includes(requested) ? requested : 'zero';
  const w = Number(params.get('w') || 248);
  const h = Number(params.get('h') || 160);
  return `<!DOCTYPE html>
<html lang="en" data-theme="${theme}"${motion ? ` data-reduced-motion="${motion}"` : ''}>
<head>
<meta charset="utf-8"><title>stub host</title>
<link rel="icon" href="data:,">
<link rel="stylesheet" href="/api/plugins/theme.css?theme=${theme}">
<style>
  html,body{margin:0;height:100%;background:var(--rh-bg-app);color:var(--rh-text-primary);font-family:var(--rh-font-body)}
  /* The sidebar rail: the surface a transparent widget must show through. */
  #rail{width:${w + 32}px;height:100%;background:var(--rh-bg-app);padding:16px;box-sizing:border-box}
  #orb{width:${w}px;height:${h}px;border:0;display:block}
</style>
</head>
<body>
<div id="rail"><iframe id="orb" title="nim-orb status" src="${MOUNT}/avatar" sandbox="allow-same-origin allow-scripts"></iframe></div>
<script>
  var frame = document.getElementById('orb');
  var KIND = ${JSON.stringify(bridge)};
  window.__hostPosts = 0;
  window.__readyReceived = 0;
  function payload() {
    var now = new Date().toISOString();
    var body = { schemaVersion: 'rh.plugin.bridge/1', observedAt: now };
    if (KIND === 'active') {
      body.sessions = ['s1', 's2', 's3'].map(function (ref) {
        return { sessionRef: ref, connectorId: 'c', sourceProduct: 'codex', state: 'active', lastSeenAt: now };
      });
    } else if (KIND === 'zero') {
      body.sessions = [];
    } else if (KIND === 'rich' || KIND === 'bound') {
      var width = KIND === 'bound' ? 160 : 24;
      var pad = function (prefix) { return (prefix + '-' + new Array(200).join('x')).slice(0, width); };
      body.sessions = [];
      for (var i = 0; i < 200; i++) {
        // The last four are two quiet (10 minutes) and two orphaned (2 days) sessions.
        var seen = i >= 198 ? new Date(Date.now() - 2 * 86400000).toISOString() : i >= 196 ? new Date(Date.now() - 600000).toISOString() : now;
        body.sessions.push({ sessionRef: 's' + i, connectorId: pad('connector'), sourceProduct: pad('product'), state: 'active', lastSeenAt: seen });
      }
      var source = function (n) { return { connectorId: pad('connector' + n), sourceProduct: pad('product' + n) }; };
      var metrics = function (n) {
        return {
          schemaVersion: 'rh.plugin.metrics/1', source: source(n), observedAt: now,
          queue: { value: 42, unit: 'jobs', source: source(n), observedAt: now },
          throughput: { value: 17, unit: 'jobs/minute', source: source(n), observedAt: now, windowSeconds: 60 },
        };
      };
      body.metricsSources = { truncated: false, sources: [metrics(1), metrics(2)] };
      var board = { kind: 'core', producer: 'board' };
      body.boardMetrics = {
        schemaVersion: 'rh.plugin.board-metrics/1', observedAt: now, stale: false, freshnessSeconds: 90, source: board,
        queue: { status: 'unknown', value: null, unit: 'jobs', reason: 'caller-reach', source: board },
        throughput: { status: 'reported', value: 1234 / 60, unit: 'jobs/minute', windowSeconds: 3600, count: 1234, observedAt: now, stale: false, source: board },
      };
    }
    return body;
  }
  function send(body) {
    if (!frame.contentWindow) return;
    window.__hostPosts++;
    frame.contentWindow.postMessage({ type: 'relayhall-plugin-data', version: 1, plugin: 'nim-orb', payload: body }, location.origin);
  }
  function post() {
    if (KIND.indexOf('fixture:') === 0) {
      fetch('/fixture?name=' + encodeURIComponent(KIND.slice(8)), { cache: 'no-store' })
        .then(function (r) { return r.json(); })
        .then(function (body) { if (body !== null) send(body); });
      return;
    }
    send(payload());
  }
  window.addEventListener('message', function (e) {
    if (e.source === frame.contentWindow && e.data && e.data.type === 'relayhall-plugin-ready' && e.data.version === 1) {
      window.__readyReceived++;
      post();
    }
  });
  frame.addEventListener('load', post);
  setInterval(post, 3000);
</script>
</body>
</html>`;
}

/**
 * `starveFrame` is the review's F1 mutation, kept as a first-class capability
 * so the red proof is reproducible: the token stylesheet is served normally to
 * everyone EXCEPT the plugin frame, which gets an empty one. UI-01's mechanism
 * is then completely dead while every URL still looks right — which is exactly
 * what an `href` comparison cannot see and a used-value assertion must.
 */
export async function startStubHost({ distDir, port = 0, starveFrame = false, tagTokens = false }) {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname;
    if (path === '/api/plugins/theme.css') {
      const fromPluginFrame = (req.headers.referer || '').includes('/plugins/nim-orb');
      res.writeHead(200, { 'content-type': 'text/css', 'cache-control': 'no-store' });
      res.end(starveFrame && fromPluginFrame ? '/* starved */\n' : themeCss(url.searchParams.get('theme'), tagTokens));
      return;
    }
    if (path === '/fixture') {
      const body = fixturePayload(url.searchParams.get('name') ?? '', Date.now());
      res.writeHead(body === undefined ? 404 : 200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(body === undefined ? '{"error":"no such fixture"}' : JSON.stringify(body));
      return;
    }
    // The browser asks every new origin for a favicon on its first page; a 404
    // here was the one console error the 19 Oct fixture run saw on that page.
    if (path === '/favicon.ico') {
      res.writeHead(204, { 'cache-control': 'no-store' });
      res.end();
      return;
    }
    if (path === '/host.html' || path === '/') {
      res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' });
      res.end(hostPage(url.searchParams));
      return;
    }
    if (path.startsWith(MOUNT)) {
      const rel = path.slice(MOUNT.length).replace(/^\/+/, '') || 'index.html';
      const safe = normalize(rel).replace(/^(\.\.[/\\])+/, '');
      for (const candidate of [join(distDir, safe), join(distDir, 'index.html')]) {
        try {
          const body = await readFile(candidate);
          res.writeHead(200, { 'content-type': MIME[extname(candidate)] || 'application/octet-stream', 'cache-control': 'no-store' });
          res.end(body);
          return;
        } catch { /* fall through to the SPA document */ }
      }
    }
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('not found');
  });
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  const address = server.address();
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
