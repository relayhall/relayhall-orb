/**
 * Today's readings, kept as a golden (2.2.0, host settings).
 *
 * The settings in plugin.json must not change anything while they hold their
 * defaults. tests/fixtures/readings-2.1.0.json was written by THIS file run
 * against the 2.1.0 code (commit 0c0462ea) before any settings code existed:
 * for every 2.1.0 fixture, the projection and the details panel rendered in the
 * sidebar and on the full page. tests/settings.cjs renders the same fixtures
 * with the current code and compares.
 *
 *   node tests/readings-snapshot.cjs --write    (compiles, then rewrites the golden)
 *
 * Only run --write on the code whose behaviour the golden is meant to keep.
 * The renders are made deterministic: the frame is the real sidebar size and
 * dates are printed as ISO strings instead of in the runner's locale.
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const GOLDEN = path.join(__dirname, 'fixtures', 'readings-2.1.0.json');

/** The fixtures 2.1.0 had: every fixture whose bridge carries no settings of its own. */
const todaysFixtures = (FIXTURES) => FIXTURES.filter((f) => !(f.bridge && f.bridge.settings));

/**
 * Project and render every 2.1.0 fixture with the code in .test-build.
 * `settingsFor(fixture)` returns the bridge `settings` member to attach, or
 * undefined to send none (a host older than E380 Stage 1).
 */
function readings({ settingsFor } = {}) {
  const build = path.join(__dirname, '..', '.classic-test-build');
  const { projectOrb, metricSources } = require(path.join(build, 'telemetry.js'));
  const D = require(path.join(build, 'components', 'OrbDisclosure.js'));
  const { FIXTURE_NOW, FIXTURES, materialize, receivedAt } = require('./orb-fixtures.cjs');
  const React = require('react');
  const { renderToString } = require('react-dom/server');
  const savedWindow = global.window;
  const savedLocale = Date.prototype.toLocaleString;
  const { width, height } = D.REAL_SIDEBAR_FRAME;
  global.window = { matchMedia: () => ({ matches: width >= D.DETAILS_MIN_WIDTH && height >= D.DETAILS_MIN_HEIGHT, addEventListener() {}, removeEventListener() {} }) };
  // eslint-disable-next-line no-extend-native
  Date.prototype.toLocaleString = function () { return this.toISOString(); };
  try {
    const out = {};
    for (const f of todaysFixtures(FIXTURES)) {
      const settings = settingsFor ? settingsFor(f) : undefined;
      const bridge = materialize(f, FIXTURE_NOW, settings === undefined ? {} : { settings });
      const view = projectOrb(bridge, receivedAt(f), FIXTURE_NOW);
      const render = (compact) => renderToString(React.createElement(D.OrbReading,
        { compact, view: { ...view, bridge }, sources: metricSources(bridge) }));
      out[f.name] = {
        view: JSON.parse(JSON.stringify(view)),
        status: D.statusSummary(view),
        board: D.boardSummary(view),
        orphaned: D.orphanSentence(view),
        quiet: D.quietSentence(view),
        rows: D.readingRows(view),
        compact: render(true),
        full: render(false),
      };
    }
    return out;
  } finally {
    global.window = savedWindow;
    Date.prototype.toLocaleString = savedLocale;
  }
}

function readGolden() { return JSON.parse(fs.readFileSync(GOLDEN, 'utf8')); }

module.exports = { GOLDEN, readings, readGolden, todaysFixtures };

if (require.main === module && process.argv.includes('--write')) {
  const { execFileSync } = require('node:child_process');
  const root = path.join(__dirname, '..');
  fs.mkdirSync(path.join(root, '.classic-test-build'), { recursive: true });
  fs.writeFileSync(path.join(root, '.classic-test-build', 'package.json'), '{"type":"commonjs"}');
  execFileSync(path.join(root, 'node_modules', '.bin', 'tsc'), ['src/telemetry.ts', 'src/components/OrbDisclosure.tsx', '--outDir', '.classic-test-build',
    '--module', 'commonjs', '--target', 'es2020', '--jsx', 'react-jsx', '--esModuleInterop', '--skipLibCheck'], { cwd: root, stdio: 'inherit' });
  fs.mkdirSync(path.dirname(GOLDEN), { recursive: true });
  fs.writeFileSync(GOLDEN, JSON.stringify(readings(), null, 1) + '\n');
  console.log('wrote ' + path.relative(root, GOLDEN));
}
