import type { NormalizedOrbBranding, OrbBrandingMode } from './orbState';
import type { ParsedSvgMark } from '../design/types';
import { parseAndValidateSvg } from '../design/validatorCore.js';

export interface ResolvedBrandingMark {
  mode: OrbBrandingMode;
  svg: ParsedSvgMark;
  text: string | null;
  colors: string[] | null;
  brandingInvalidFallback: boolean;
}

/**
 * Resolves `orbBranding` into validated geometry/text and color stops.
 * Custom SVGs are strictly parsed via `parseAndValidateSvg` and fail closed to the fallback mark.
 */
export function resolveBrandingMark(
  branding: NormalizedOrbBranding | null | undefined,
  fallbackSvg: ParsedSvgMark,
): ResolvedBrandingMark {
  if (!branding) {
    return { mode: 'default', svg: fallbackSvg, text: null, colors: null, brandingInvalidFallback: false };
  }
  const colors = branding.colors;
  if (branding.mode === 'text' && branding.text) {
    return {
      mode: 'text',
      svg: fallbackSvg,
      text: branding.text,
      colors,
      brandingInvalidFallback: false,
    };
  }
  if (branding.mode === 'svg' && branding.svg) {
    try {
      const parsed = parseAndValidateSvg(branding.svg);
      return {
        mode: 'svg',
        svg: parsed,
        text: null,
        colors,
        brandingInvalidFallback: false,
      };
    } catch {
      return {
        mode: 'default',
        svg: fallbackSvg,
        text: null,
        colors,
        brandingInvalidFallback: true,
      };
    }
  }
  return {
    mode: 'default',
    svg: fallbackSvg,
    text: null,
    colors,
    brandingInvalidFallback: false,
  };
}
