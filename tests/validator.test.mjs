import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  STAGE_COLORS,
  computeTileCoverage,
  parseAndValidateSvg,
  validateDesignBundle,
  validateDesignSpec,
} from '../src/design/validatorCore.js';
import { resolveBrandingMark } from '../.test-build/core/orbBranding.js';
import { designAdd, designRemove, validateDesignFolder } from '../bin/relayhall-orb.mjs';

const VALID_SPEC = {
  format: 'rh.orb.design/1',
  id: 'sample',
  label: 'Sample',
  markAlt: 'Sample',
  licence: 'MIT',
  palette: {
    'relay-dark': { particles: ['#14b8a6', '#5eead4'], mark: 'token:text-accent' },
    'relay-light': { particles: ['#14b8a6', '#5eead4'], mark: '#99f6e4' },
    'high-contrast': { particles: ['#5eead4', '#ffffff'], mark: '#ffffff', bloom: false },
  },
  motion: { nebula: 'spiral', morphMs: 1600, markFit: 0.62 },
};

const VALID_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect x="20" y="20" width="60" height="60" /></svg>';

test('built-in designs relayhall and beacon pass full validation', () => {
  const rh = validateDesignFolder('designs/relayhall');
  assert.equal(rh.id, 'relayhall');
  assert.ok(rh.coverage >= 0.06);

  const beacon = validateDesignFolder('designs/beacon');
  assert.equal(beacon.id, 'beacon');
  assert.ok(beacon.coverage >= 0.06);
});

test('validator refuses every disallowed SVG construct by name', () => {
  const badCases = [
    ['script', '<svg viewBox="0 0 10 10"><script>alert(1)</script><rect x="1" y="1" width="5" height="5"/></svg>', /SVG_FORBIDDEN_ELEMENT: script/],
    ['style', '<svg viewBox="0 0 10 10"><style>rect{fill:red}</style><rect x="1" y="1" width="5" height="5"/></svg>', /SVG_FORBIDDEN_ELEMENT: style/],
    ['foreignObject', '<svg viewBox="0 0 10 10"><foreignObject/><rect x="1" y="1" width="5" height="5"/></svg>', /SVG_FORBIDDEN_ELEMENT: foreignObject/],
    ['use href', '<svg viewBox="0 0 10 10"><use href="#x"/><rect x="1" y="1" width="5" height="5"/></svg>', /SVG_FORBIDDEN_ELEMENT: use/],
    ['namespace-prefixed element', '<svg viewBox="0 0 10 10"><svg:rect x="1" y="1" width="5" height="5"/></svg>', /SVG_FORBIDDEN_NAMESPACE_ELEMENT: svg:rect/],
    ['url()', '<svg viewBox="0 0 10 10"><rect x="1" y="1" width="5" height="5" fill="url(#g)"/></svg>', /SVG_FORBIDDEN_VALUE: fill/],
    ['ENTITY', '<!DOCTYPE svg [<!ENTITY x "a">]><svg viewBox="0 0 10 10"><rect x="1" y="1" width="5" height="5"/></svg>', /SVG_FORBIDDEN_CONSTRUCT/],
    ['no viewBox', '<svg><rect x="1" y="1" width="5" height="5"/></svg>', /SVG_MISSING_VIEWBOX/],
    ['33 KB', `<svg viewBox="0 0 100 100"><path d="M0 0 ${'L10 10 '.repeat(5000)}Z"/></svg>`, /SVG_TOO_LARGE/],
    ['201 shapes', `<svg viewBox="0 0 100 100">${'<rect x="1" y="1" width="5" height="5"/>'.repeat(201)}</svg>`, /SVG_TOO_MANY_SHAPES/],
    ['20001 commands', `<svg viewBox="0 0 100 100"><path d="M0 0${'Z'.repeat(20001)}"/></svg>`, /SVG_TOO_MANY_COMMANDS/],
  ];

  for (const [label, svg, pattern] of badCases) {
    assert.throws(() => parseAndValidateSvg(svg), pattern, `Expected failure for ${label}`);
  }
});

test('validator refuses low-contrast colour and names the theme, key, and stage', () => {
  const lowSpec = structuredClone(VALID_SPEC);
  lowSpec.palette['relay-dark'].mark = '#161a20';
  assert.throws(
    () => validateDesignSpec(lowSpec),
    /DESIGN_CONTRAST_TOO_LOW: relay-dark\.mark/,
  );
});

test('validator refuses sparse mark (< 6% of 48px tile)', () => {
  const tinySvg = '<svg viewBox="0 0 1000 1000"><rect x="490" y="490" width="20" height="20"/></svg>';
  assert.throws(() => validateDesignBundle(VALID_SPEC, tinySvg), /MARK_TOO_SPARSE/);
});

test('valid mark round-trips shapes and coverage accurately', () => {
  const parsed = parseAndValidateSvg(VALID_SVG);
  assert.deepEqual(parsed.viewBox, [0, 0, 100, 100]);
  assert.equal(parsed.shapes.length, 1);
  assert.match(parsed.shapes[0].pathData, /^M20 20H80V80H20Z$/);
  const cov = computeTileCoverage(parsed, 48);
  assert.ok(cov > 0.3 && cov < 0.45);
});

test('design add then remove leaves plugin.json byte-identical', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-design-cli-'));
  try {
    fs.copyFileSync('plugin.json', path.join(tmpDir, 'plugin.json'));
    fs.mkdirSync(path.join(tmpDir, 'designs'), { recursive: true });
    const srcFolder = path.join(tmpDir, 'ext-beacon');
    fs.mkdirSync(srcFolder, { recursive: true });
    fs.copyFileSync('designs/beacon/design.json', path.join(srcFolder, 'design.json'));
    fs.copyFileSync('designs/beacon/mark.svg', path.join(srcFolder, 'mark.svg'));

    const beforeBytes = fs.readFileSync(path.join(tmpDir, 'plugin.json'), 'utf8');
    designAdd(srcFolder, tmpDir);
    const midManifest = JSON.parse(fs.readFileSync(path.join(tmpDir, 'plugin.json'), 'utf8'));
    assert.ok(midManifest.ui.settings_schema[0].options.some((o) => o.value === 'beacon'));

    designRemove('beacon', tmpDir);
    const afterBytes = fs.readFileSync(path.join(tmpDir, 'plugin.json'), 'utf8');
    assert.equal(afterBytes, beforeBytes);
    assert.throws(() => designRemove('relayhall', tmpDir), /Cannot remove built-in/);
    assert.throws(() => designRemove('classic', tmpDir), /Cannot remove built-in/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('resolveBrandingMark parses safe custom SVGs and fails closed on unsafe/invalid SVGs', () => {
  const fallback = parseAndValidateSvg(VALID_SVG);
  const customCircle = '<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="35"/></svg>';
  const resolvedGood = resolveBrandingMark(
    { mode: 'svg', text: null, svg: customCircle, colors: ['#14b8a6', '#5eead4'] },
    fallback,
  );
  assert.equal(resolvedGood.mode, 'svg');
  assert.equal(resolvedGood.brandingInvalidFallback, false);
  assert.equal(resolvedGood.svg.shapes.length, 1);

  for (const unsafe of [
    '<svg viewBox="0 0 10 10"><text x="1" y="5">hi</text></svg>',
    '<svg viewBox="0 0 10 10"><animate attributeName="x"/></svg>',
    '<svg viewBox="0 0 10 10"><image href="x"/></svg>',
    '<svg viewBox="0 0 10 10"><filter id="f"/></svg>',
    '<svg viewBox="0 0 10 10"><rect x="1" y="1" width="5" height="5" onclick="alert(1)"/></svg>',
    '<svg viewBox="0 0 10 10"><a href="javascript:alert(1)"><rect x="1" y="1" width="5" height="5"/></a></svg>',
  ]) {
    const resolvedBad = resolveBrandingMark(
      { mode: 'svg', text: null, svg: unsafe, colors: null },
      fallback,
    );
    assert.equal(resolvedBad.mode, 'default');
    assert.equal(resolvedBad.brandingInvalidFallback, true);
    assert.equal(resolvedBad.svg, fallback);
  }

  assert.deepEqual(STAGE_COLORS, {
    'relay-dark': '#070a10',
    'relay-light': '#0b1118',
    'high-contrast': '#000000',
  });
});
