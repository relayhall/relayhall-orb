/**
 * Host settings (2.2.0, core E380 Stage 1). Required by tests/run.cjs after it
 * compiled the sources into .test-build. Every test runs, then the file fails
 * as a whole if any did, so a red run lists every missing behaviour at once.
 *
 * What is pinned:
 *  - plugin.json declares exactly two settings, and each default IS the
 *    threshold the Orb used before settings existed (read from the code's own
 *    constants, not restated here);
 *  - with those defaults delivered by the host, every 2.1.0 fixture reads and
 *    renders exactly as the golden written from the 2.1.0 code;
 *  - each setting changes the behaviour it names, at both of its bounds, with
 *    sessions shaped as the host sends them;
 *  - quiet-after-minutes ends at the window in which the host itself already
 *    reports a session stale: a value past it would change nothing;
 *  - a bridge with no settings, or a setting the Orb cannot read, falls back to
 *    the defaults and the details panel says so.
 * The schema's validity under the core's own validator is proved outside this
 * repository (the core is not a dependency of this plugin).
 */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const build = path.join(__dirname, '..', '.classic-test-build');
const T = require(path.join(build, 'telemetry.js'));
const D = require(path.join(build, 'components', 'OrbDisclosure.js'));
const { FIXTURE_NOW, FIXTURES, materialize, receivedAt } = require('./orb-fixtures.cjs');
const { readings, readGolden, todaysFixtures } = require('./readings-snapshot.cjs');

const results = [];
function test(name, fn) {
  try { fn(); results.push([name, null]); console.log('PASS ' + name); } catch (err) { results.push([name, err]); console.log('FAIL ' + name + '\n  ' + String(err && err.message).split('\n').join('\n  ')); }
}

const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'plugin.json'), 'utf8'));
const schema = ((manifest.ui && manifest.ui.settings_schema) || []).filter((s) => s.key === 'orphan-horizon-hours' || s.key === 'quiet-after-minutes');
const declared = (key) => schema.find((s) => s.key === key);
const HOUR = 3600000, MIN = 60000;
/** The bridge `settings` member a Stage 1 host sends when no layer holds a value: the declared defaults. */
const atDefaults = () => ({
  values: Object.fromEntries(schema.map((s) => [s.key, s.default])),
  sources: Object.fromEntries(schema.map((s) => [s.key, { source: 'default', locked: false }])),
});
const withSettings = (values) => ({ values, sources: Object.fromEntries(Object.keys(values).map((k) => [k, { source: 'account', locked: false }])) });
const at = FIXTURE_NOW;
const session = (ref, state, ago) => ({ sessionRef: ref, connectorId: 'c', sourceProduct: 'p', state, lastSeenAt: new Date(at - ago).toISOString() });
/**
 * The window after which RelayHall itself reports a session as 'stale'. This
 * literal is anchored to the core, not to this plugin: RelayHall core at
 * fa15624279ab8930e30ea237f4db7c7ed41b53a9 (1.0.0-beta.63),
 * backend/src/services/TelemetryService.ts:53
 *   export const TELEMETRY_STALE_MS = 9 * 60_000;
 * applied by deriveSessionState (backend/src/services/TelemetryProjectionService.ts:186-214)
 * to every session the bridge lists (backend/src/routes/pluginHost.ts:109-114).
 * If the core changes that window, this number and the declared bound change together.
 */
const HOST_STALE_MS = 9 * MIN;
/** A session shaped as the host sends it: not finished, so 'stale' once it is HOST_STALE_MS old. */
const hostState = (ago) => (ago >= HOST_STALE_MS ? 'stale' : 'active');
const hostSession = (ref, ago) => session(ref, hostState(ago), ago);
const bridge = (sessions, settings) => ({ schemaVersion: 'rh.plugin.bridge/1', observedAt: new Date(at).toISOString(), sessions, ...(settings === undefined ? {} : { settings }) });
const project = (sessions, settings) => T.projectOrb(bridge(sessions, settings), at, at);
const NOTICE_ABSENT = 'Built-in defaults — RelayHall sent none';
const NOTICE_INVALID = 'Built-in defaults where RelayHall sent an unreadable value';
const noticeRow = (text) => `<div class="orb-panel__row"><dt>Settings</dt><dd>${text}</dd></div>`;

test('plugin.json declares exactly two settings, and each default is the threshold the Orb already used', () => {
  assert.deepEqual(schema.map((s) => s.key), ['orphan-horizon-hours', 'quiet-after-minutes']);
  const horizon = declared('orphan-horizon-hours');
  const quiet = declared('quiet-after-minutes');
  // The defaults are the code's own constants, in the unit each setting names.
  assert.equal(horizon.default * HOUR, T.ORPHAN_HORIZON);
  assert.equal(quiet.default * MIN, T.SESSION_STALE);
  for (const s of schema) {
    assert.equal(s.type, 'integer', s.key);
    assert.equal(s.scope, 'account_overridable', s.key + ': administrators set it, a person may override it unless it is locked');
    assert.ok(Number.isSafeInteger(s.min) && Number.isSafeInteger(s.max) && s.min <= s.default && s.default <= s.max, s.key + ' bounds');
    assert.ok(typeof s.label === 'string' && s.label.length > 0 && s.label.length <= 80, s.key + ' label');
    assert.ok(typeof s.help === 'string' && s.help.length > 0 && s.help.length <= 400, s.key + ' help');
    // Only the fields the host's declaration accepts; no `deliver`: the frame reads both.
    assert.deepEqual(Object.keys(s).filter((k) => !['key', 'label', 'help', 'type', 'min', 'max', 'default', 'scope'].includes(k)), [], s.key + ' fields');
  }
  // The code reads the same keys, defaults and bounds the manifest declares.
  for (const d of Object.values(T.ORB_SETTINGS)) {
    const s = declared(d.key);
    assert.ok(s, 'the code reads an undeclared key ' + d.key);
    assert.deepEqual([d.default, d.min, d.max], [s.default, s.min, s.max], d.key);
  }
  // The quiet threshold can never pass the orphan horizon.
  assert.ok(quiet.max * MIN <= horizon.min * HOUR);
  // The host lists sessions from its default 7-day window only (core
  // TELEMETRY_PROJECTION_DEFAULT_WINDOW_DAYS = 7, the bridge passes no window), so at
  // 168 h nothing is ever orphaned; the help text says so.
  assert.equal(horizon.max, 7 * 24);
  assert.match(horizon.help, /7 days/);
});

test('quiet after is bounded by the window in which RelayHall itself reports a session stale', () => {
  const quiet = declared('quiet-after-minutes');
  // The bound IS the host window (see HOST_STALE_MS for the core anchor).
  assert.equal(quiet.max * MIN, HOST_STALE_MS, 'quiet-after-minutes max must equal the core stale window');
  assert.equal(T.ORB_SETTINGS.quietAfterMinutes.max * MIN, HOST_STALE_MS, 'the code reads the same bound');
  const s = (minutes) => ({ orphanHorizon: T.ORPHAN_HORIZON, sessionStale: minutes * MIN });
  // Why the bound is there: past the host window every host-shaped session already
  // arrives 'stale', so one more minute could change nothing the panel says.
  for (let ago = 0; ago <= 2 * HOST_STALE_MS; ago += 15000) {
    const row = hostSession('x', ago);
    assert.equal(T.classifySession(row, at, s(quiet.max + 1)), T.classifySession(row, at, s(quiet.max)), `a value past the window is inert at ${ago} ms`);
  }
  // And every value up to the bound still moves something: at the bound a
  // session seen one minute earlier is live, one minute lower it is quiet.
  const edge = hostSession('y', (quiet.max - 1) * MIN);
  assert.equal(T.classifySession(edge, at, s(quiet.max)), 'live');
  assert.equal(T.classifySession(edge, at, s(quiet.max - 1)), 'stale');
  // A host value past the window is not honoured: the default applies and the panel says so.
  const v = project([hostSession('a', 7 * MIN)], withSettings({ 'orphan-horizon-hours': 24, 'quiet-after-minutes': quiet.max + 1 }));
  assert.equal(v.settings.status, 'invalid');
  assert.equal(D.quietSentence(v), '1 not observed for over 5 minutes');
});

test('with the defaults delivered by the host, every 2.1.0 fixture reads and renders exactly as 2.1.0 did', () => {
  const golden = readGolden();
  const names = todaysFixtures(FIXTURES).map((f) => f.name);
  assert.deepEqual(Object.keys(golden), names, 'the golden covers every 2.1.0 fixture');
  const now = readings({ settingsFor: () => atDefaults() });
  for (const name of names) {
    const g = golden[name], c = now[name];
    const view = Object.fromEntries(Object.keys(g.view).map((k) => [k, c.view[k]]));
    assert.deepEqual(view, g.view, `[${name}] projection`);
    for (const k of ['status', 'board', 'orphaned', 'quiet', 'rows', 'compact', 'full']) assert.deepEqual(c[k], g[k], `[${name}] ${k}`);
    if (c.view.settings) assert.equal(c.view.settings.status, 'host', `[${name}] settings status`);
  }
});

test('with no settings from the host, the readings are unchanged and the panel says the defaults are built in', () => {
  const golden = readGolden();
  const now = readings({ settingsFor: () => undefined });
  for (const f of todaysFixtures(FIXTURES)) {
    const g = golden[f.name], c = now[f.name];
    const view = Object.fromEntries(Object.keys(g.view).map((k) => [k, c.view[k]]));
    assert.deepEqual(view, g.view, `[${f.name}] projection`);
    const connected = c.view.settings !== null;
    for (const k of ['compact', 'full']) {
      const row = noticeRow(NOTICE_ABSENT);
      // Said only where the panel already says where its numbers came from, and only while connected.
      assert.equal(c[k].split(row).length - 1, connected ? 1 : 0, `[${f.name}] ${k} notice`);
      assert.equal(c[k].split(row).join(''), g[k], `[${f.name}] ${k} differs by more than the notice`);
    }
  }
});

test('orphan horizon: at its lower bound (1 h) and upper bound (168 h) it moves the orphan line', () => {
  const rows = [hostSession('a', 61 * MIN), hostSession('b', 59 * MIN)];
  let v = project(rows, withSettings({ 'orphan-horizon-hours': 1, 'quiet-after-minutes': 5 }));
  assert.deepEqual([v.orphaned, v.staleSessions, v.state], [1, 1, 'stale']);
  assert.equal(D.orphanSentence(v), '1 with no observation for over 1 h — not shown as live');
  assert.ok(D.orbNote(v).includes('for over 1 hour is orphaned'));
  // The same rows at the default: neither is orphaned.
  v = project(rows, atDefaults());
  assert.deepEqual([v.orphaned, v.staleSessions], [0, 2]);
  // Upper bound: 3 days is quiet, not orphaned; 169 h is orphaned.
  const old = [hostSession('c', 72 * HOUR), hostSession('d', 169 * HOUR)];
  v = project(old, withSettings({ 'orphan-horizon-hours': 168, 'quiet-after-minutes': 5 }));
  assert.deepEqual([v.orphaned, v.staleSessions], [1, 1]);
  assert.equal(D.orphanSentence(v), '1 with no observation for over 168 h — not shown as live');
  assert.ok(D.orbNote(v).includes('for over 168 hours is orphaned'));
  v = project(old, atDefaults());
  assert.deepEqual([v.orphaned, v.staleSessions], [2, 0]);
  // Exactly on the horizon is still quiet; strictly past it is orphaned.
  const s1 = { orphanHorizon: HOUR, sessionStale: 5 * MIN };
  assert.equal(T.classifySession(session('e', 'active', HOUR), at, s1), 'stale');
  assert.equal(T.classifySession(session('e', 'active', HOUR + 1), at, s1), 'orphaned');
  assert.equal(T.classifySession(session('f', 'finished', 400 * HOUR), at, s1), 'finished', 'a finished session is never orphaned');
});

test('quiet after: at its lower bound (1 minute) and upper bound (9 minutes) it moves the quiet line', () => {
  // Every session here is shaped as the host sends it (hostSession).
  const rows = [hostSession('a', 61000), hostSession('b', 59000)];
  let v = project(rows, withSettings({ 'orphan-horizon-hours': 24, 'quiet-after-minutes': 1 }));
  assert.deepEqual([v.active, v.staleSessions, v.state], [1, 1, 'active']);
  assert.equal(D.quietSentence(v), '1 not observed for over 1 minute');
  v = project(rows, atDefaults());
  assert.deepEqual([v.active, v.staleSessions], [2, 0]);
  // At the upper bound: seen 8 min 59 s ago is still live; seen 15 minutes ago the
  // host already says 'stale', and the sentence names the threshold truthfully.
  const later = [hostSession('c', HOST_STALE_MS - 1000), hostSession('d', 15 * MIN)];
  assert.deepEqual(later.map((r) => r.state), ['active', 'stale']);
  v = project(later, withSettings({ 'orphan-horizon-hours': 24, 'quiet-after-minutes': 9 }));
  assert.deepEqual([v.active, v.staleSessions], [1, 1]);
  assert.equal(D.quietSentence(v), '1 not observed for over 9 minutes');
  v = project(later, atDefaults());
  assert.deepEqual([v.active, v.staleSessions], [0, 2]);
  assert.equal(D.quietSentence(v), '2 not observed for over 5 minutes');
  // The new fixtures carry the bounds to the browser too.
  for (const name of ['settings-lower-bounds', 'settings-upper-bounds']) {
    const f = FIXTURES.find((x) => x.name === name);
    assert.ok(f, 'no fixture ' + name);
    for (const r of f.bridge.sessions) assert.equal(r.state, hostState(r.seenAgo), `${name}: session ${r.ref} is not shaped as the host sends it`);
    const fv = T.projectOrb(materialize(f, at), receivedAt(f, at), at);
    assert.deepEqual([fv.state, fv.active, fv.orphaned, fv.staleSessions], [f.expect.state, f.expect.active, f.expect.orphaned, f.expect.stale], name);
    assert.equal(fv.settings.status, 'host', name);
  }
});

test('a missing, malformed or out-of-bounds setting uses the built-in default, and the panel says so', () => {
  const rows = [hostSession('a', 2 * MIN), hostSession('b', 2 * HOUR)];
  const defaults = project(rows, atDefaults());
  assert.deepEqual([defaults.active, defaults.orphaned, defaults.staleSessions], [1, 0, 1]);
  assert.equal(defaults.settings.status, 'host');
  assert.equal(D.settingsNotice(defaults), null, 'no notice while the host values are in use');
  const cases = {
    // [settings member, expected status]
    'no settings member (a host before E380 Stage 1)': [undefined, 'absent'],
    'settings without the keys (manifest installed without the schema)': [{ values: {}, sources: {} }, 'absent'],
    'one key missing': [withSettings({ 'quiet-after-minutes': 5 }), 'absent'],
    'settings is not an object': ['24', 'invalid'],
    'settings is null': [null, 'invalid'],
    'values is an array': [{ values: [24, 5] }, 'invalid'],
    'values missing': [{ sources: {} }, 'invalid'],
    'horizon below its bound': [withSettings({ 'orphan-horizon-hours': 0, 'quiet-after-minutes': 5 }), 'invalid'],
    'horizon above its bound': [withSettings({ 'orphan-horizon-hours': 169, 'quiet-after-minutes': 5 }), 'invalid'],
    'horizon fractional': [withSettings({ 'orphan-horizon-hours': 1.5, 'quiet-after-minutes': 5 }), 'invalid'],
    'horizon as a string': [withSettings({ 'orphan-horizon-hours': '1', 'quiet-after-minutes': 5 }), 'invalid'],
    'quiet null': [withSettings({ 'orphan-horizon-hours': 24, 'quiet-after-minutes': null }), 'invalid'],
    'quiet above its bound': [withSettings({ 'orphan-horizon-hours': 24, 'quiet-after-minutes': 10 }), 'invalid'],
    'quiet far above its bound': [withSettings({ 'orphan-horizon-hours': 24, 'quiet-after-minutes': 60 }), 'invalid'],
  };
  for (const [name, [settings, status]] of Object.entries(cases)) {
    const v = project(rows, settings);
    assert.deepEqual([v.active, v.orphaned, v.staleSessions], [1, 0, 1], name + ': the defaults must apply');
    assert.equal(v.settings.status, status, name);
    const notice = status === 'absent' ? NOTICE_ABSENT : NOTICE_INVALID;
    assert.equal(D.settingsNotice(v), notice, name);
    assert.ok(D.provenanceRows(v).some(([label, value]) => label === 'Settings' && value === notice), name + ': provenance row');
  }
  // One readable value is still honoured next to an unreadable one.
  const mixed = project(rows, withSettings({ 'orphan-horizon-hours': 1, 'quiet-after-minutes': 'five' }));
  assert.deepEqual([mixed.active, mixed.orphaned, mixed.staleSessions], [1, 1, 0]);
  assert.equal(mixed.settings.status, 'invalid');
  // A bad settings member never rejects the bridge: the rest of it is still read.
  assert.ok(T.parseBridge(bridge(rows, 'garbage')), 'the bridge was rejected for its settings');
  // Offline: nothing is connected, so there is nothing to say about settings.
  const offline = T.projectOrb(null, 0, at);
  assert.equal(offline.settings, null);
  assert.equal(D.settingsNotice(offline), null);
  assert.ok(!D.provenanceRows(offline).some(([label]) => label === 'Settings'));
});

const failed = results.filter(([, err]) => err);
module.exports = { passed: results.length - failed.length, failed: failed.length };
if (failed.length) {
  throw new Error(`${failed.length} of ${results.length} settings tests failed: ${failed.map(([n]) => n).join('; ')}`);
}
