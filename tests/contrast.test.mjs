import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  HOST_THEMES,
  PUBLISHED_TOKENS,
  STAGE_COLORS,
  contrastRatio,
  resolveColorSpec,
} from '../src/design/validatorCore.js';

test('default relayhall design particles and mark satisfy >= 3:1 across all three themes, and pills >= 4.5:1', () => {
  const spec = JSON.parse(fs.readFileSync('designs/relayhall/design.json', 'utf8'));
  for (const theme of HOST_THEMES) {
    const stage = STAGE_COLORS[theme];
    const pal = spec.palette[theme];
    for (const col of pal.particles) {
      const hex = resolveColorSpec(col, theme);
      assert.ok(hex, `Missing hex for ${theme} ${col}`);
      assert.ok(contrastRatio(hex, stage) >= 3.0, `${theme} particle ${col} contrast < 3:1`);
    }
    const markHex = resolveColorSpec(pal.mark, theme);
    assert.ok(markHex);
    assert.ok(contrastRatio(markHex, stage) >= 3.0, `${theme} mark ${pal.mark} contrast < 3:1`);

    // Pill contrast: --rh-accent-color vs --rh-text-on-fill >= 4.5:1
    const pillBg = PUBLISHED_TOKENS['accent-color'][theme];
    const pillFg = PUBLISHED_TOKENS['text-on-fill'][theme];
    const pillRatio = contrastRatio(pillFg, pillBg);
    assert.ok(pillRatio >= 4.5, `${theme} pill contrast ${pillRatio.toFixed(2)} < 4.5:1`);

    // Error glow stops stay readable against Option B stage (>= 3:1)
    for (const errHex of ['#dc2626', '#ea580c', '#fb923c', '#fef08a']) {
      assert.ok(
        contrastRatio(errHex, stage) >= 3.0,
        `${theme} error color ${errHex} vs ${stage} contrast < 3:1`,
      );
    }
  }
});
