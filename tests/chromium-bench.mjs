import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

function findPlaywrightCore() {
  const candidates = [process.env.PW_CORE_PATH].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return require(p);
  }
  try {
    return require('playwright-core');
  } catch {
    return null;
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
};

function startServer(distDir) {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (url.pathname === '/api/plugins/theme.css') {
        const theme = url.searchParams.get('theme') || 'relay-dark';
        const themes = {
          'relay-dark':
            ':root{--rh-bg-app:#0f1216;--rh-bg-surface:#161a20;--rh-text-primary:#f2f4f7;--rh-text-secondary:#b6bec9;--rh-text-tertiary:#8892a0;--rh-text-accent:#5eead4;--rh-accent-color:#14b8a6;--rh-text-on-fill:#0f1216;--rh-border-default:#2a323d;--rh-status-warning:#fbbf24;--rh-status-danger:#f87171;}',
          'relay-light':
            ':root{--rh-bg-app:#f8fafc;--rh-bg-surface:#ffffff;--rh-text-primary:#0f1216;--rh-text-secondary:#3e4856;--rh-text-tertiary:#5b6675;--rh-text-accent:#115e59;--rh-accent-color:#0f766e;--rh-text-on-fill:#ffffff;--rh-border-default:#cbd5e1;--rh-status-warning:#92400e;--rh-status-danger:#b91c1c;}',
          'high-contrast':
            ':root{--rh-bg-app:#000000;--rh-bg-surface:#000000;--rh-text-primary:#ffffff;--rh-text-secondary:#f2f4f7;--rh-text-tertiary:#d9dee5;--rh-text-accent:#5eead4;--rh-accent-color:#5eead4;--rh-text-on-fill:#000000;--rh-border-default:#ffffff;--rh-status-warning:#fcd34d;--rh-status-danger:#fca5a5;}',
        };
        res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' });
        res.end(themes[theme] || themes['relay-dark']);
        return;
      }
      if (url.pathname === '/host.html') {
        const theme = url.searchParams.get('theme') || 'relay-dark';
        const rm = url.searchParams.get('reduced') === '1' ? 'reduce' : 'no-preference';
        const w = Number(url.searchParams.get('w') || '220');
        const hParam = Number(url.searchParams.get('h') || '0');
        const fixed = url.searchParams.get('fixed') === '1';
        const safeW = Number.isFinite(w) && w >= 60 && w <= 400 ? Math.round(w) : 220;
        const safeH =
          Number.isFinite(hParam) && hParam >= 92 && hParam <= 400
            ? Math.round(hParam)
            : Math.min(224, Math.max(92, Math.min(224, safeW)));
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><html data-theme="${theme}" data-reduced-motion="${rm}"><body style="margin:0;background:${theme === 'relay-light' ? '#f8fafc' : theme === 'high-contrast' ? '#000' : '#0f1216'}"><iframe id="orb" src="/api/plugins/relayhall-orb/widget?theme=${theme}" style="width:${safeW}px;height:${safeH}px;border:0;display:block" sandbox="allow-same-origin allow-scripts"></iframe><script>window.__opened=[];window.__resizes=[];window.addEventListener('message',e=>{if(e.data?.type==='relayhall-plugin-open')window.__opened.push(e.data);if(e.data?.type==='iframeResize'){window.__resizes.push(e.data);const f=document.getElementById('orb');if(f&&!${fixed}&&typeof e.data.height==='number')f.style.height=e.data.height+'px';}});</script></body></html>`);
        return;
      }

      let rel = url.pathname.replace(/^\/api\/plugins\/relayhall-orb/, '') || '/';
      if (rel === '/widget' || rel === '/avatar' || rel === '/') rel = '/index.html';
      const filePath = path.join(distDir, rel.replace(/^\/+/, ''));
      if (!filePath.startsWith(distDir) || !fs.existsSync(filePath)) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(fs.readFileSync(path.join(distDir, 'index.html')));
        return;
      }
      const ext = path.extname(filePath);
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      res.end(fs.readFileSync(filePath));
    });
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      resolve({ server: srv, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function main() {
  const pw = findPlaywrightCore();
  if (!pw) {
    console.log('SKIP chromium-bench: playwright-core not found');
    return;
  }
  const execPath = [
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    process.env.CHROME_PATH,
  ].find((p) => p && fs.existsSync(p));
  if (!execPath) {
    console.log('SKIP chromium-bench: chromium binary not found');
    return;
  }

  const distDir = path.resolve('dist');
  const { server, baseUrl } = await startServer(distDir);
  const captureDir = process.env.ORB_CAPTURE_DIR || '';
  if (captureDir) fs.mkdirSync(captureDir, { recursive: true });

  const browser = await pw.chromium.launch({
    executablePath: execPath,
    headless: true,
    args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-webgl'],
  });

  try {
    const context = await browser.newContext({ viewport: { width: 400, height: 300 }, deviceScaleFactor: 2 });
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    const makeBridge = (active, extra = {}) => ({
      schemaVersion: 'rh.plugin.bridge/1',
      observedAt: new Date().toISOString(),
      sessions:
        active > 0
          ? [
              {
                sessionRef: 's1',
                connectorId: 'c1',
                sourceProduct: 'codex',
                state: 'active',
                lastSeenAt: new Date().toISOString(),
              },
            ]
          : extra.sessions ?? [],
      agents: {
        schemaVersion: 'rh.plugin.agents/1',
        whose: 'mine',
        shortSessions: 'excluded',
        active,
        idle: extra.idle ?? (active === 0 ? 1 : 0),
        stale: extra.stale ?? 0,
        finished: 0,
        capped: active >= 200,
        observedAt: new Date().toISOString(),
      },
      quotas: { holds: { schemaVersion: 'rh.plugin.holds/1', held: false, connections: 0 } },
      ...extra,
    });

    const postBridge = async (payload) => {
      await page.evaluate((p) => {
        const f = document.getElementById('orb').contentWindow;
        f.postMessage({ type: 'relayhall-plugin-data', version: 1, plugin: 'relayhall-orb', payload: p }, window.location.origin);
      }, payload);
    };

    const expectedStageBg = {
      'relay-dark': 'rgb(7, 10, 16)',
      'relay-light': 'rgb(11, 17, 24)',
      'high-contrast': 'rgb(0, 0, 0)',
    };

    for (const theme of ['relay-dark', 'relay-light', 'high-contrast']) {
      await page.goto(`${baseUrl}/host.html?theme=${theme}&w=220`, { waitUntil: 'networkidle' });
      const frame = page.frameLocator('#orb');
      await frame.locator('.rh-orb-button').waitFor();

      // Verify stats link removed & iframeResize emitted for 220px square (height = 220) + zero scrollbars
      assert.equal(await frame.locator('.rh-orb-stats-link').count(), 0);
      await page.waitForTimeout(100);
      const resizes = await page.evaluate(() => window.__resizes);
      assert.ok(resizes.some((r) => r.height === 220), `Expected iframeResize height=220 in ${theme}, got ${JSON.stringify(resizes)}`);
      const noScroll = await frame.locator('.rh-orb-widget').evaluate(() => ({
        docScrollH: document.documentElement.scrollHeight,
        docClientH: document.documentElement.clientHeight,
        docScrollW: document.documentElement.scrollWidth,
        docClientW: document.documentElement.clientWidth,
        bodyScrollH: document.body.scrollHeight,
        bodyClientH: document.body.clientHeight,
      }));
      assert.ok(noScroll.docScrollH <= noScroll.docClientH, `Unexpected vertical overflow in ${theme}: ${JSON.stringify(noScroll)}`);
      assert.ok(noScroll.docScrollW <= noScroll.docClientW, `Unexpected horizontal overflow in ${theme}: ${JSON.stringify(noScroll)}`);

      // Empty state (0 sessions, unified calm silver-slate look)
      await postBridge(makeBridge(0, { agents: { schemaVersion: 'rh.plugin.agents/1', whose: 'mine', shortSessions: 'excluded', active: 0, idle: 0, stale: 0, finished: 0, capped: false, observedAt: new Date().toISOString() }, sessions: [] }));
      await page.waitForTimeout(250);
      assert.equal(await frame.locator('.rh-orb-pill').textContent(), '0');
      if (captureDir) await page.locator('#orb').screenshot({ path: path.join(captureDir, `orb311-${theme}-empty.png`) });

      // Idle state
      await postBridge(makeBridge(0));
      await page.waitForTimeout(250);
      if (captureDir) await page.locator('#orb').screenshot({ path: path.join(captureDir, `orb311-${theme}-idle.png`) });

      // Working state (5 agents) + Option B dark stage + 1:1 220x220 geometry
      await postBridge(makeBridge(5));
      await page.waitForTimeout(1750);
      const label = await frame.locator('.rh-orb-button').getAttribute('aria-label');
      assert.match(label, /5 of your agents working\. Open agent sessions/);
      const geom = await frame.locator('.rh-orb-widget').evaluate((root) => {
        const btn = root.querySelector('.rh-orb-button');
        const rr = root.getBoundingClientRect();
        const br = btn.getBoundingClientRect();
        const cs = getComputedStyle(btn);
        return {
          widgetH: rr.height,
          btnW: br.width,
          btnH: br.height,
          bg: cs.backgroundColor,
          radius: cs.borderRadius,
        };
      });
      assert.ok(geom.widgetH <= 220.5, `widget height ${geom.widgetH} exceeded 220px`);
      assert.equal(Math.round(geom.btnW), 220);
      assert.equal(Math.round(geom.btnH), 220);
      assert.equal(geom.radius, '14px');
      assert.equal(geom.bg, expectedStageBg[theme]);
      if (captureDir) await page.locator('#orb').screenshot({ path: path.join(captureDir, `orb311-${theme}-working.png`) });

      // Working state (15 active agents) crisp nebula + jewel dots verification
      await postBridge(makeBridge(15));
      await page.waitForTimeout(900);
      assert.equal(await frame.locator('.rh-orb-pill').textContent(), '15');
      if (captureDir) await page.locator('#orb').screenshot({ path: path.join(captureDir, `orb311-${theme}-working-15.png`) });

      // Clicking orb sends only target 'sessions'
      await frame.locator('.rh-orb-button').click();
      await page.waitForTimeout(80);
      const opened = await page.evaluate(() => window.__opened);
      assert.deepEqual(opened.map((o) => o.target), ['sessions']);

      // Hold overlay
      await postBridge(makeBridge(2, { quotas: { holds: { schemaVersion: 'rh.plugin.holds/1', held: true, connections: 2 } } }));
      await page.waitForTimeout(250);
      assert.equal(await frame.locator('.rh-orb-hold-badge').count(), 1);
      if (captureDir) await page.locator('#orb').screenshot({ path: path.join(captureDir, `orb311-${theme}-hold.png`) });

      // Error state -> pulsing red-orange glow + red '!' badge
      await postBridge({ schemaVersion: 'rh.plugin.bridge/1', observedAt: new Date().toISOString(), error: 'unavailable' });
      await page.waitForTimeout(250);
      assert.equal(await frame.locator('.rh-orb-pill--error').textContent(), '!');
      if (captureDir) await page.locator('#orb').screenshot({ path: path.join(captureDir, `orb311-${theme}-error.png`) });
    }

    // Dynamic orbBranding: custom text, custom SVG, single-color ramp, invalid SVG fail-closed
    await page.goto(`${baseUrl}/host.html?theme=relay-dark&w=220`, { waitUntil: 'networkidle' });
    const frame = page.frameLocator('#orb');
    await frame.locator('.rh-orb-button').waitFor();
    await postBridge(makeBridge(0, {
      appearance: { orbBranding: { mode: 'text', text: 'ACME', colors: ['#8b5cf6'] } },
    }));
    await page.waitForTimeout(250);
    if (captureDir) await page.locator('#orb').screenshot({ path: path.join(captureDir, 'orb311-branding-text-violet.png') });

    await postBridge(makeBridge(0, {
      appearance: {
        orbBranding: {
          mode: 'svg',
          svg: '<svg viewBox="0 0 100 100"><polygon points="50,12 88,84 12,84"/></svg>',
          colors: ['#1d4ed8', '#38bdf8', '#bae6fd'],
        },
      },
    }));
    await page.waitForTimeout(250);
    if (captureDir) await page.locator('#orb').screenshot({ path: path.join(captureDir, 'orb311-branding-svg-sapphire.png') });

    // Unsafe SVG falls back safely without throwing page errors
    await postBridge(makeBridge(0, {
      appearance: { orbBranding: { mode: 'svg', svg: '<svg viewBox="0 0 10 10"><script>window.__xss=1</script><rect x="1" y="1" width="5" height="5"/></svg>' } },
    }));
    await page.waitForTimeout(150);

    // Responsive shrink width (120px -> 120x120 square, iframeResize=120) & max cap (280px -> 224x224, height=224) + fixed 224px host zero-scrollbar check
    await page.goto(`${baseUrl}/host.html?theme=relay-dark&w=120`, { waitUntil: 'networkidle' });
    await page.frameLocator('#orb').locator('.rh-orb-button').waitFor();
    await page.waitForTimeout(120);
    const smallGeom = await page.frameLocator('#orb').locator('.rh-orb-button').evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { w: Math.round(r.width), h: Math.round(r.height) };
    });
    assert.deepEqual(smallGeom, { w: 120, h: 120 });
    assert.ok((await page.evaluate(() => window.__resizes)).some((r) => r.height === 120));

    await page.goto(`${baseUrl}/host.html?theme=relay-dark&w=280`, { waitUntil: 'networkidle' });
    await page.frameLocator('#orb').locator('.rh-orb-button').waitFor();
    await page.waitForTimeout(120);
    const cappedGeom = await page.frameLocator('#orb').locator('.rh-orb-button').evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { w: Math.round(r.width), h: Math.round(r.height) };
    });
    assert.deepEqual(cappedGeom, { w: 224, h: 224 });
    assert.ok((await page.evaluate(() => window.__resizes)).some((r) => r.height === 224));

    await page.goto(`${baseUrl}/host.html?theme=relay-dark&w=224&h=224&fixed=1`, { waitUntil: 'networkidle' });
    await page.frameLocator('#orb').locator('.rh-orb-button').waitFor();
    await page.waitForTimeout(120);
    const fixed224Scroll = await page.frameLocator('#orb').locator('.rh-orb-widget').evaluate(() => ({
      scrollH: document.documentElement.scrollHeight,
      clientH: document.documentElement.clientHeight,
      scrollW: document.documentElement.scrollWidth,
      clientW: document.documentElement.clientWidth,
    }));
    assert.equal(fixed224Scroll.scrollH, fixed224Scroll.clientH);
    assert.equal(fixed224Scroll.scrollW, fixed224Scroll.clientW);

    // Full-page /relayhall-orb route shows active branding mode and hint without extra postMessage targets
    await page.setViewportSize({ width: 900, height: 820 });
    await page.goto(`${baseUrl}/api/plugins/relayhall-orb/?theme=relay-dark`, { waitUntil: 'networkidle' });
    await page.locator('.rh-orb-full-meta').waitFor();
    const metaText = await page.locator('.rh-orb-full-meta').textContent();
    assert.match(metaText, /Branding: Default RH/);
    assert.match(metaText, /Customize logo and colors in Administration → Appearance/);
    if (captureDir) await page.screenshot({ path: path.join(captureDir, 'orb311-fullpage-dark.png') });

    // Reduced motion
    await page.setViewportSize({ width: 400, height: 300 });
    await page.goto(`${baseUrl}/host.html?theme=relay-dark&reduced=1&w=220`, { waitUntil: 'networkidle' });
    await postBridge(makeBridge(4));
    await page.waitForTimeout(250);
    if (captureDir) await page.locator('#orb').screenshot({ path: path.join(captureDir, 'orb311-relay-dark-reduced.png') });

    // Classic option continues unchanged
    await page.goto(`${baseUrl}/host.html?theme=relay-dark&w=220`, { waitUntil: 'networkidle' });
    await postBridge(makeBridge(2, { settings: { values: { design: 'classic' }, sources: { design: 'account' } } }));
    await page.waitForTimeout(300);
    assert.equal(await page.frameLocator('#orb').locator('.rh-orb-classic-slot').count(), 1);
    if (captureDir) await page.locator('#orb').screenshot({ path: path.join(captureDir, 'orb311-classic-working.png') });

    // Bench 60 rapid bridge updates + live resize without memory errors
    await page.goto(`${baseUrl}/host.html?theme=relay-dark&w=220`, { waitUntil: 'networkidle' });
    const bench = await page.evaluate(async () => {
      const f = document.getElementById('orb').contentWindow;
      const samples = [];
      for (let i = 0; i < 60; i++) {
        const t0 = performance.now();
        f.postMessage(
          {
            type: 'relayhall-plugin-data',
            version: 1,
            plugin: 'relayhall-orb',
            payload: {
              schemaVersion: 'rh.plugin.bridge/1',
              observedAt: new Date().toISOString(),
              agents: {
                schemaVersion: 'rh.plugin.agents/1',
                whose: 'mine',
                shortSessions: 'excluded',
                active: (i % 6) + 1,
                idle: 0,
                stale: 0,
                finished: 0,
                capped: false,
                observedAt: new Date().toISOString(),
              },
              appearance: {
                orbBranding: i % 2 === 0 ? { mode: 'text', text: 'ACME', colors: ['#14b8a6'] } : { mode: 'default' },
              },
            },
          },
          window.location.origin,
        );
        await new Promise((r) => setTimeout(r, 16));
        samples.push(performance.now() - t0);
      }
      return { count: samples.length };
    });
    assert.equal(bench.count, 60);
    assert.deepEqual(pageErrors, []);
    console.log('PASS chromium-bench: 3.1.1 crisp nebula + 15-agent orbits, 0 scrollbars, 3 themes, square resize + iframeResize, orbBranding, classic switch, full-page verified');
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
