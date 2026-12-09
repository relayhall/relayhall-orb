import relayhallSpec from '../../designs/relayhall/design.json';
import relayhallMark from '../../designs/relayhall/mark.svg?raw';
import beaconSpec from '../../designs/beacon/design.json';
import beaconMark from '../../designs/beacon/mark.svg?raw';
import { resolveBrandingMark, type ResolvedBrandingMark } from '../core/orbBranding';
import type { ResolvedDesign } from './types';
import { validateDesignBundle } from './validatorCore.js';

export { resolveBrandingMark, type ResolvedBrandingMark };

let cachedBuiltins: Record<string, ResolvedDesign> | null = null;

export function getBuiltinDesigns(): Record<string, ResolvedDesign> {
  if (cachedBuiltins) return cachedBuiltins;
  const rh = validateDesignBundle(relayhallSpec, relayhallMark);
  const beacon = validateDesignBundle(beaconSpec, beaconMark);
  cachedBuiltins = {
    relayhall: rh,
    beacon,
  };
  return cachedBuiltins;
}

export function resolveActiveDesign(settingValue: unknown): { mode: 'classic' } | { mode: 'nebula'; design: ResolvedDesign } {
  if (settingValue === 'classic') {
    return { mode: 'classic' };
  }
  const builtins = getBuiltinDesigns();
  if (typeof settingValue === 'string' && Object.prototype.hasOwnProperty.call(builtins, settingValue)) {
    return { mode: 'nebula', design: builtins[settingValue] };
  }
  return { mode: 'nebula', design: builtins.relayhall };
}
