import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BRIDGE_SILENCE_ERROR_MS,
  WORKING_HYSTERESIS_MS,
  expandBrandingColors,
  normalizeOrbBranding,
  orbState,
} from '../.test-build/core/orbState.js';

const NOW = Date.UTC(2026, 11, 6, 21, 0, 0);

function baseBridge(overrides = {}) {
  return {
    schemaVersion: 'rh.plugin.bridge/1',
    observedAt: new Date(NOW).toISOString(),
    sessions: [],
    agents: {
      schemaVersion: 'rh.plugin.agents/1',
      whose: 'mine',
      shortSessions: 'excluded',
      active: 0,
      idle: 0,
      stale: 0,
      finished: 0,
      capped: false,
      observedAt: new Date(NOW).toISOString(),
    },
    quotas: {
      holds: {
        schemaVersion: 'rh.plugin.holds/1',
        held: false,
        connections: 0,
        observedAt: new Date(NOW).toISOString(),
      },
    },
    ...overrides,
  };
}

test('orbState table across error, empty, working, stale, idle and 44/45s silence boundary', () => {
  // Null bridge -> error
  let v = orbState(null, 0, NOW);
  assert.equal(v.state, 'error');
  assert.equal(v.pillText, '!');

  // Explicit unavailable -> error
  v = orbState(baseBridge({ error: 'unavailable' }), NOW, NOW);
  assert.equal(v.state, 'error');

  // Silence boundary: 44,999 ms is NOT error; 45,000 ms IS error
  v = orbState(baseBridge(), NOW - (BRIDGE_SILENCE_ERROR_MS - 1), NOW);
  assert.equal(v.state, 'empty');
  v = orbState(baseBridge(), NOW - BRIDGE_SILENCE_ERROR_MS, NOW);
  assert.equal(v.state, 'error');

  // Empty
  v = orbState(baseBridge(), NOW, NOW);
  assert.equal(v.state, 'empty');
  assert.equal(v.pillText, '0');
  assert.equal(v.targetMorph, 1);

  // Working via agents.active (even if sessions contains only short or extra rows)
  v = orbState(
    baseBridge({
      sessions: [{ sessionRef: 's1', connectorId: 'c1', sourceProduct: 'codex', state: 'active', lastSeenAt: new Date(NOW).toISOString() }],
      agents: { schemaVersion: 'rh.plugin.agents/1', whose: 'mine', shortSessions: 'excluded', active: 3, idle: 1, stale: 0, finished: 0, capped: false, observedAt: new Date(NOW).toISOString() },
    }),
    NOW,
    NOW,
  );
  assert.equal(v.state, 'working');
  assert.equal(v.activeCount, 3);
  assert.equal(v.pillText, '3');
  assert.equal(v.targetMorph, 0);
  assert.ok(v.energy > 0 && v.energy <= 1);
  assert.match(v.buttonAriaLabel, /^3 of your agents working\. Open agent sessions$/);

  // 199 vs 200+ cap
  v = orbState(
    baseBridge({
      agents: { schemaVersion: 'rh.plugin.agents/1', whose: 'mine', shortSessions: 'excluded', active: 199, idle: 0, stale: 0, finished: 0, capped: false, observedAt: new Date(NOW).toISOString() },
    }),
    NOW,
    NOW,
  );
  assert.equal(v.pillText, '199');
  assert.equal(v.capped, false);

  v = orbState(
    baseBridge({
      agents: { schemaVersion: 'rh.plugin.agents/1', whose: 'mine', shortSessions: 'excluded', active: 200, idle: 0, stale: 0, finished: 0, capped: true, observedAt: new Date(NOW).toISOString() },
    }),
    NOW,
    NOW,
  );
  assert.equal(v.pillText, '200+');
  assert.match(v.buttonAriaLabel, /^200\+ of your agents working/);

  // Stale (0 active, >=1 stale)
  v = orbState(
    baseBridge({
      agents: { schemaVersion: 'rh.plugin.agents/1', whose: 'mine', shortSessions: 'excluded', active: 0, idle: 1, stale: 2, finished: 0, capped: false, observedAt: new Date(NOW).toISOString() },
    }),
    NOW,
    NOW,
  );
  assert.equal(v.state, 'stale');
  assert.equal(v.pillText, '0');
  assert.equal(v.targetMorph, 0.35);

  // Idle (only idle or finished)
  v = orbState(
    baseBridge({
      agents: { schemaVersion: 'rh.plugin.agents/1', whose: 'mine', shortSessions: 'excluded', active: 0, idle: 2, stale: 0, finished: 4, capped: false, observedAt: new Date(NOW).toISOString() },
    }),
    NOW,
    NOW,
  );
  assert.equal(v.state, 'idle');
  assert.equal(v.targetMorph, 1);
});

test('holds overlay handles absent, null, and held=true cleanly across states', () => {
  // absent holds
  let v = orbState(baseBridge({ quotas: undefined }), NOW, NOW);
  assert.equal(v.hold, null);

  // held: null (unknown/caller-reach) never renders as held
  v = orbState(
    baseBridge({
      quotas: { holds: { schemaVersion: 'rh.plugin.holds/1', held: null, connections: null, reason: 'caller-reach' } },
    }),
    NOW,
    NOW,
  );
  assert.equal(v.hold, null);

  // held: true coexists with working
  v = orbState(
    baseBridge({
      agents: { schemaVersion: 'rh.plugin.agents/1', whose: 'mine', shortSessions: 'excluded', active: 2, idle: 0, stale: 0, finished: 0, capped: false, observedAt: new Date(NOW).toISOString() },
      quotas: { holds: { schemaVersion: 'rh.plugin.holds/1', held: true, connections: 2 } },
    }),
    NOW,
    NOW,
  );
  assert.equal(v.state, 'working');
  assert.deepEqual(v.hold, { held: true, connections: 2 });
  assert.match(v.caption, /Usage hold on 2 connections/);
});

test('working -> idle hysteresis holds working for 20s and releases at 20s', () => {
  const mem = { lastActiveAt: NOW };
  const idleBridge = baseBridge({
    agents: { schemaVersion: 'rh.plugin.agents/1', whose: 'mine', shortSessions: 'excluded', active: 0, idle: 1, stale: 0, finished: 0, capped: false, observedAt: new Date(NOW).toISOString() },
  });

  const at19s = orbState(idleBridge, NOW + 19_000, NOW + 19_000, mem);
  assert.equal(at19s.state, 'working');

  const at20s = orbState(idleBridge, NOW + WORKING_HYSTERESIS_MS, NOW + WORKING_HYSTERESIS_MS, mem);
  assert.equal(at20s.state, 'idle');
});

test('200+ cap triggers ONLY when active >= 200, never from idle/stale/finished totals', () => {
  // Even if an older bridge sets agents.capped=true from total rows, active < 200 never shows 200+
  let v = orbState(
    baseBridge({
      agents: { schemaVersion: 'rh.plugin.agents/1', whose: 'mine', shortSessions: 'excluded', active: 3, idle: 40, stale: 5, finished: 152, capped: true, observedAt: new Date(NOW).toISOString() },
    }),
    NOW,
    NOW,
  );
  assert.equal(v.capped, false);
  assert.equal(v.pillText, '3');

  // Legacy sessions[] fallback with 200 rows where only 2 are active shows '2', not '200+'
  const mixedSessions = [
    { sessionRef: 'a1', connectorId: 'c1', sourceProduct: 'codex', state: 'active', lastSeenAt: new Date(NOW).toISOString() },
    { sessionRef: 'a2', connectorId: 'c1', sourceProduct: 'codex', state: 'active', lastSeenAt: new Date(NOW).toISOString() },
    ...Array.from({ length: 198 }, (_, i) => ({
      sessionRef: `f${i}`,
      connectorId: 'c1',
      sourceProduct: 'codex',
      state: i < 20 ? 'idle' : 'finished',
      lastSeenAt: new Date(NOW).toISOString(),
    })),
  ];
  v = orbState(
    { schemaVersion: 'rh.plugin.bridge/1', observedAt: new Date(NOW).toISOString(), sessions: mixedSessions },
    NOW,
    NOW,
  );
  assert.equal(v.capped, false);
  assert.equal(v.pillText, '2');

  // Legacy sessions[] fallback with 200 active rows DOES trigger 200+
  const active200Sessions = Array.from({ length: 200 }, (_, i) => ({
    sessionRef: `w${i}`,
    connectorId: 'c1',
    sourceProduct: 'codex',
    state: 'active',
    lastSeenAt: new Date(NOW).toISOString(),
  }));
  v = orbState(
    { schemaVersion: 'rh.plugin.bridge/1', observedAt: new Date(NOW).toISOString(), sessions: active200Sessions },
    NOW,
    NOW,
  );
  assert.equal(v.capped, true);
  assert.equal(v.pillText, '200+');
});

test('expandBrandingColors handles 1..4 hex colors cleanly and rejects invalid values', () => {
  const oneColor = expandBrandingColors(['#8B5CF6']);
  assert.ok(Array.isArray(oneColor) && oneColor.length === 4);
  assert.equal(oneColor[1], '#8b5cf6');
  assert.ok(oneColor.every((c) => /^#[0-9a-f]{6}$/.test(c)));

  assert.deepEqual(expandBrandingColors(['#1D4ED8', '#38BDF8']), ['#1d4ed8', '#38bdf8']);
  assert.deepEqual(
    expandBrandingColors(['#111111', '#222222', '#333333', '#444444']),
    ['#111111', '#222222', '#333333', '#444444'],
  );

  assert.equal(expandBrandingColors(null), null);
  assert.equal(expandBrandingColors([]), null);
  assert.equal(expandBrandingColors(['#111111', '#222222', '#333333', '#444444', '#555555']), null);
  assert.equal(expandBrandingColors(['red']), null);
  assert.equal(expandBrandingColors(['#123']), null);
});

test('normalizeOrbBranding sanitizes mode, text<=12, colors, and fails closed on control/invalid svg', () => {
  assert.deepEqual(normalizeOrbBranding(undefined), { mode: 'default', text: null, svg: null, colors: null });
  assert.deepEqual(normalizeOrbBranding({ mode: 'bogus', text: 'ACME', colors: ['#14b8a6'] }).mode, 'default');

  const txt = normalizeOrbBranding({ mode: 'text', text: '  RelayHallOpsExtended  ', colors: ['#0ea5e9', '#bae6fd'] });
  assert.equal(txt.mode, 'text');
  assert.equal(txt.text, 'RelayHallOps');
  assert.deepEqual(txt.colors, ['#0ea5e9', '#bae6fd']);

  const ctrlTxt = normalizeOrbBranding({ mode: 'text', text: 'bad\u0007text' });
  assert.equal(ctrlTxt.mode, 'default');
  assert.equal(ctrlTxt.text, null);

  const safeSvg = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/></svg>';
  const badSvg = '<svg viewBox="0 0 24 24"><script>alert(1)</script><circle cx="12" cy="12" r="8"/></svg>';
  const throwOnScript = (s) => {
    if (s.includes('<script')) throw new Error('forbidden');
  };
  assert.equal(normalizeOrbBranding({ mode: 'svg', svg: safeSvg }, throwOnScript).mode, 'svg');
  assert.equal(normalizeOrbBranding({ mode: 'svg', svg: badSvg }, throwOnScript).mode, 'default');
});
