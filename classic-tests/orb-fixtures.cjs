/**
 * Deterministic Orb state fixtures (O-1, card 70d24824).
 *
 * One fixture per reading the Orb can render, each with the reading it MUST
 * produce. Times are offsets from one clock, so a fixture means the same thing
 * whenever it runs: tests/run.cjs projects every fixture at the fixed
 * FIXTURE_NOW, and tests/stub-host.mjs serves the same fixtures, rebased onto
 * the wall clock, to a real browser (`/host.html?bridge=fixture:<name>`), so a
 * visual or independent check sees exactly the states the unit tests pin.
 *
 * A LIVE clock moves on after the post, so a session placed exactly ON a
 * boundary crosses it a millisecond later: the 19 Oct browser gate saw
 * orphan-horizon-boundary read 'Idle'. A session may therefore carry
 * `liveSeenAgo`, the offset the stub host serves instead (materialize(...,
 * { live: true })): LIVE_MARGIN inside the boundary, which is longer than the
 * 30 s a frame shows any one bridge before it reads offline. The strict
 * boundary itself stays pinned by tests/run.cjs at FIXTURE_NOW, and run.cjs
 * also projects every live payload up to 30 s late to prove it holds.
 *
 * Nothing here is a claim about a deployment: connector ids and session refs
 * are synthetic.
 *
 * Offsets (milliseconds, positive = in the past):
 *   observedAgo   how old the bridge's own observedAt is
 *   receivedAgo   how long ago the frame received the bridge (offline > 30 s)
 *   seenAgo       how long ago a session was last observed
 *   boardAgo      how old a board metric's observedAt is
 *
 * `settings` (2.2.0) is the host-resolved `settings.values` a fixture's bridge
 * carries; a fixture without it is served with no `settings` member at all, as
 * a host older than E380 Stage 1 sends it, so the Orb uses its built-in
 * defaults and says so. materialize(f, at, { settings }) attaches a settings
 * member to any fixture (tests/run.cjs uses it to deliver the defaults).
 */
'use strict';

const FIXTURE_NOW = Date.parse('2026-10-19T09:00:00.000Z');
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** How far inside a boundary a live (browser) copy sits; > BRIDGE_TIMEOUT (30 s). */
const LIVE_MARGIN = 60_000;

const s = (ref, state, seenAgo, connectorId = 'connector-a', sourceProduct = 'claude-code') => ({ ref, state, seenAgo, connectorId, sourceProduct });
/** The same session, served to a live browser LIVE_MARGIN inside its boundary. */
const live = (session, liveSeenAgo) => ({ ...session, liveSeenAgo });
const boardQueue = (value, boardAgo = 5_000) => ({ status: 'reported', value, unit: 'jobs', boardAgo });
const boardThroughput = (count, boardAgo = 5_000) => ({ status: 'reported', count, unit: 'jobs/minute', windowSeconds: 3600, boardAgo });
const unknownBoard = (reason) => ({
  queue: { status: 'unknown', unit: 'jobs', reason },
  throughput: { status: 'unknown', unit: 'jobs/minute', windowSeconds: 3600, reason },
});

/**
 * expect:
 *   state      the aggregate the Orb shows
 *   active     live session count (null = unknown, never 0)
 *   orphaned   sessions with no observation for more than 24 h (null = unknown)
 *   stale      non-orphaned sessions that went quiet (null = unknown)
 *   boardQueue / boardThroughput  the number shown, or null for "Not reported"
 *   handbacks  the integer handback count, or null
 *   text       strings the details panel must contain
 *   absent     strings the details panel must NOT contain
 */
const FIXTURES = [
  {
    name: 'offline-no-bridge', bridge: null,
    expect: { state: 'offline', active: null, orphaned: null, stale: null, boardQueue: null, boardThroughput: null, handbacks: null,
      text: ['Offline', 'Activity unknown', 'Not reported — no host observation'], absent: ['observed active session'] },
  },
  {
    name: 'offline-silent-host', receivedAgo: 31_000,
    bridge: { observedAgo: 31_000, sessions: [s('a', 'active', 31_000)], board: { queue: boardQueue(4, 31_000), throughput: boardThroughput(6, 31_000) } },
    expect: { state: 'offline', active: null, orphaned: null, stale: null, boardQueue: null, boardThroughput: null, handbacks: null,
      text: ['Offline', 'Activity unknown', 'Not reported — no host observation'], absent: ['4 waiting', '6 handbacks'] },
  },
  {
    name: 'projection-stale', bridge: { observedAgo: 45_000, sessions: [s('a', 'active', 45_000)] },
    expect: { state: 'stale', active: null, orphaned: null, stale: null, boardQueue: null, boardThroughput: null, handbacks: null,
      text: ['Stale', 'Activity unknown'], absent: ['observed active session'] },
  },
  {
    name: 'unknown-no-session-list', bridge: { observedAgo: 0 },
    expect: { state: 'unknown', active: null, orphaned: null, stale: null, boardQueue: null, boardThroughput: null, handbacks: null,
      text: ['Unknown', 'Activity unknown', 'Not reported'], absent: ['0 observed'] },
  },
  {
    name: 'idle-empty', bridge: { observedAgo: 0, sessions: [] },
    expect: { state: 'idle', active: 0, orphaned: 0, stale: 0, boardQueue: null, boardThroughput: null, handbacks: null,
      text: ['Idle', '0 observed active sessions', 'Orphaned sessions', 'None'], absent: [] },
  },
  {
    name: 'idle-finished-only', bridge: { observedAgo: 0, sessions: [s('a', 'finished', 10 * MIN), s('b', 'finished', 3 * DAY)] },
    expect: { state: 'idle', active: 0, orphaned: 0, stale: 0, boardQueue: null, boardThroughput: null, handbacks: null,
      text: ['Idle', '0 observed active sessions'], absent: [] },
  },
  {
    name: 'active-one', bridge: { observedAgo: 0, sessions: [s('a', 'active', 10_000)] },
    expect: { state: 'active', active: 1, orphaned: 0, stale: 0, boardQueue: null, boardThroughput: null, handbacks: null,
      text: ['Active', '1 observed active session'], absent: [] },
  },
  {
    name: 'active-overflow', bridge: { observedAgo: 0, sessions: Array.from({ length: 9 }, (_, i) => s('a' + i, 'active', 1_000)) },
    expect: { state: 'active', active: 9, orphaned: 0, stale: 0, boardQueue: null, boardThroughput: null, handbacks: null,
      text: ['9 observed active sessions · +2 beyond visual cap'], absent: [] },
  },
  {
    name: 'stale-quiet', bridge: { observedAgo: 0, sessions: [s('a', 'active', 6 * MIN), s('b', 'stale', 2 * HOUR)] },
    expect: { state: 'stale', active: 0, orphaned: 0, stale: 2, boardQueue: null, boardThroughput: null, handbacks: null,
      text: ['Stale', 'Quiet sessions', '2 not observed for over 5 minutes'], absent: [] },
  },
  {
    // The 18 Oct finding: a session left 'active' or 'stale' for days pinned the
    // whole Orb at 'stale'. Past the 24 h horizon it is orphaned: counted and
    // said, never live, and it no longer decides the aggregate.
    name: 'orphaned-only', bridge: { observedAgo: 0, sessions: [s('a', 'active', 25 * HOUR), s('b', 'stale', 4 * DAY), s('c', 'idle', 2 * DAY)] },
    expect: { state: 'idle', active: 0, orphaned: 3, stale: 0, boardQueue: null, boardThroughput: null, handbacks: null,
      text: ['Idle', '0 observed active sessions', '3 with no observation for over 24 h'], absent: ['1 observed active session'] },
  },
  {
    // "More than 24 h": exactly 24 h is still a quiet session, one second past it is orphaned.
    // At FIXTURE_NOW 'a' is exactly ON the horizon; a live browser gets it LIVE_MARGIN inside.
    name: 'orphan-horizon-boundary', bridge: { observedAgo: 0, sessions: [live(s('a', 'active', DAY), DAY - LIVE_MARGIN), s('b', 'active', DAY + 1_000)] },
    expect: { state: 'stale', active: 0, orphaned: 1, stale: 1, boardQueue: null, boardThroughput: null, handbacks: null,
      text: ['1 with no observation for over 24 h', '1 not observed for over 5 minutes'], absent: [] },
  },
  {
    name: 'active-with-orphans', bridge: { observedAgo: 0, sessions: [s('live', 'active', 2_000), s('old', 'active', 30 * HOUR)] },
    expect: { state: 'active', active: 1, orphaned: 1, stale: 0, boardQueue: null, boardThroughput: null, handbacks: null,
      text: ['1 observed active session', '1 with no observation for over 24 h'], absent: ['2 observed active sessions'] },
  },
  {
    name: 'board-reported', bridge: { observedAgo: 0, sessions: [], board: { queue: boardQueue(2), throughput: boardThroughput(3) } },
    expect: { state: 'idle', active: 0, orphaned: 0, stale: 0, boardQueue: 2, boardThroughput: 0.05, handbacks: 3,
      text: ['2 waiting Tasks', '3 handbacks in the last hour'], absent: ['Not reported'] },
  },
  {
    name: 'board-measured-zero', bridge: { observedAgo: 0, sessions: [], board: { queue: boardQueue(0), throughput: boardThroughput(0) } },
    expect: { state: 'idle', active: 0, orphaned: 0, stale: 0, boardQueue: 0, boardThroughput: 0, handbacks: 0,
      text: ['0 waiting Tasks', '0 handbacks in the last hour'], absent: ['Not reported'] },
  },
  {
    name: 'board-caller-reach', bridge: { observedAgo: 0, sessions: [], board: unknownBoard('caller-reach') },
    expect: { state: 'idle', active: 0, orphaned: 0, stale: 0, boardQueue: null, boardThroughput: null, handbacks: null,
      text: ["Not reported — outside this connection's reach"], absent: ['waiting Task', 'handbacks in'] },
  },
  {
    name: 'board-unavailable', bridge: { observedAgo: 0, sessions: [], board: unknownBoard('unavailable') },
    expect: { state: 'idle', active: 0, orphaned: 0, stale: 0, boardQueue: null, boardThroughput: null, handbacks: null,
      text: ['Not reported — the board could not count it'], absent: ['waiting Task', 'handbacks in'] },
  },
  {
    name: 'board-stale', bridge: { observedAgo: 0, sessions: [], board: { queue: boardQueue(7, 120_000), throughput: boardThroughput(9, 120_000) } },
    expect: { state: 'idle', active: 0, orphaned: 0, stale: 0, boardQueue: null, boardThroughput: null, handbacks: null,
      text: ['Not reported — measurement stale'], absent: ['7 waiting', '9 handbacks'] },
  },
  {
    name: 'board-absent', bridge: { observedAgo: 0, sessions: [s('a', 'active', 1_000)] },
    expect: { state: 'active', active: 1, orphaned: 0, stale: 0, boardQueue: null, boardThroughput: null, handbacks: null,
      text: ['Board queue', 'Not reported'], absent: ['waiting Task', 'handbacks in'] },
  },
  {
    // 2.2.0: both settings at their lower bounds. With the defaults (24 h, 5
    // minutes) 'a' would be live and 'b' quiet; here 'a' is quiet and 'b' is
    // orphaned, and the panel says the thresholds it used.
    name: 'settings-lower-bounds',
    // Sessions are shaped as the host sends them: 'stale' once 9 minutes old.
    bridge: { observedAgo: 0, settings: { 'orphan-horizon-hours': 1, 'quiet-after-minutes': 1 }, sessions: [s('a', 'active', 2 * MIN), s('b', 'stale', 2 * HOUR)] },
    expect: { state: 'stale', active: 0, orphaned: 1, stale: 1, boardQueue: null, boardThroughput: null, handbacks: null,
      text: ['1 with no observation for over 1 h', '1 not observed for over 1 minute'], absent: ['24 h', 'RelayHall sent none', '1 observed active session'] },
  },
  {
    // 2.2.0: both settings at their upper bounds. With the defaults 'a' would
    // be quiet and 'b' orphaned; here 'a' is live and 'b' is quiet. The quiet
    // bound is the host's own stale window (9 minutes), so 'a' (7 minutes) is
    // still 'active' as the host sends it and 'b' (3 days) arrives 'stale'.
    name: 'settings-upper-bounds',
    bridge: { observedAgo: 0, settings: { 'orphan-horizon-hours': 168, 'quiet-after-minutes': 9 }, sessions: [s('a', 'active', 7 * MIN), s('b', 'stale', 3 * DAY)] },
    expect: { state: 'active', active: 1, orphaned: 0, stale: 1, boardQueue: null, boardThroughput: null, handbacks: null,
      text: ['1 observed active session', '1 not observed for over 9 minutes'], absent: ['not shown as live', 'RelayHall sent none', '60 minutes'] },
  },
];

/** The `settings` member a host sends: resolved values, and where each came from. */
function settingsMember(values) {
  return { values: { ...values }, sources: Object.fromEntries(Object.keys(values).map((k) => [k, { source: 'account', locked: false }])) };
}

const iso = (t) => new Date(t).toISOString();

/**
 * The bridge payload a fixture describes, with every time rebased onto `at`.
 * `live: true` is the copy for a browser whose clock keeps moving: a session's
 * `liveSeenAgo`, where it has one, replaces its exact boundary offset.
 */
function materialize(fixture, at = FIXTURE_NOW, { live = false, settings } = {}) {
  const b = fixture.bridge;
  if (!b) return null;
  const body = { schemaVersion: 'rh.plugin.bridge/1', observedAt: iso(at - (b.observedAgo || 0)) };
  if (settings !== undefined) body.settings = settings;
  else if (b.settings) body.settings = settingsMember(b.settings);
  if (b.sessions) {
    body.sessions = b.sessions.map((x) => ({
      sessionRef: x.ref, connectorId: x.connectorId, sourceProduct: x.sourceProduct, state: x.state,
      lastSeenAt: iso(at - (live && x.liveSeenAgo !== undefined ? x.liveSeenAgo : x.seenAgo)),
    }));
  }
  if (b.board) {
    const source = { kind: 'core', producer: 'board' };
    const metric = (m) => {
      if (m.status !== 'reported') {
        return { status: 'unknown', value: null, unit: m.unit, ...(m.windowSeconds ? { windowSeconds: m.windowSeconds } : {}), reason: m.reason, source };
      }
      const observedAt = iso(at - m.boardAgo);
      const stale = m.boardAgo > 90_000;
      if (m.unit === 'jobs') return { status: 'reported', value: m.value, unit: 'jobs', observedAt, stale, source };
      return { status: 'reported', value: m.count / (m.windowSeconds / 60), unit: 'jobs/minute', windowSeconds: m.windowSeconds, count: m.count, observedAt, stale, source };
    };
    const seen = [b.board.queue, b.board.throughput].filter((m) => m.status === 'reported').map((m) => at - m.boardAgo);
    const earliest = seen.length ? Math.min(...seen) : null;
    body.boardMetrics = {
      schemaVersion: 'rh.plugin.board-metrics/1',
      observedAt: earliest === null ? null : iso(earliest),
      stale: earliest === null || at - earliest > 90_000,
      freshnessSeconds: 90,
      source,
      queue: metric(b.board.queue),
      throughput: metric(b.board.throughput),
    };
  }
  return body;
}

/** When the frame received the payload, on the same clock (0 = never). */
function receivedAt(fixture, at = FIXTURE_NOW) {
  return fixture.bridge ? at - (fixture.receivedAgo || 0) : 0;
}

module.exports = { FIXTURE_NOW, FIXTURES, LIVE_MARGIN, materialize, receivedAt, settingsMember };
