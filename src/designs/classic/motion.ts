/**
 * Reduced motion, resolved the way the host resolves it.
 *
 * RelayHall's motion preference is a TRI-STATE, not a boolean: `reduce`,
 * `no-preference`, or `system` meaning "leave the operating system in charge"
 * (frontend/src/utils/theme.ts). The engine writes it to
 * `data-reduced-motion` on the host document element. Reading only
 * `prefers-reduced-motion` — which is what this widget did — silently ignores
 * a principal who asked RelayHall for reduced motion on a machine whose OS
 * says nothing, and equally ignores one who explicitly allowed motion.
 *
 * So: the host preference decides when it states one, and the OS media query
 * decides otherwise. When the host is unreachable (cross-origin, or a sandbox
 * without `allow-same-origin`) the media query is the whole answer, which is
 * exactly the behaviour this replaces — never worse than before.
 */

import { hostDocumentElement } from './theme';

export const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

function systemPrefersReducedMotion(win: Window): boolean {
  try {
    return typeof win.matchMedia === 'function' && win.matchMedia(REDUCED_MOTION_QUERY).matches;
  } catch {
    return false;
  }
}

export function resolveReducedMotion(win: Window): boolean {
  const preference = hostDocumentElement(win)?.getAttribute('data-reduced-motion');
  if (preference === 'reduce') return true;
  if (preference === 'no-preference') return false;
  return systemPrefersReducedMotion(win);
}

/**
 * Subscribe to both inputs. `update` is called once immediately so a caller
 * never renders a frame of motion before learning it was not wanted. Returns
 * a disposer. Event-driven throughout — no timer is created here.
 */
export function subscribeReducedMotion(win: Window, update: (reduced: boolean) => void): () => void {
  const emit = () => update(resolveReducedMotion(win));
  const disposers: Array<() => void> = [];
  try {
    const query = typeof win.matchMedia === 'function' ? win.matchMedia(REDUCED_MOTION_QUERY) : null;
    if (query?.addEventListener) {
      query.addEventListener('change', emit);
      disposers.push(() => query.removeEventListener('change', emit));
    }
  } catch {
    /* matchMedia unavailable: the host attribute is still watched below */
  }
  const host = hostDocumentElement(win);
  if (host && typeof MutationObserver !== 'undefined') {
    const observer = new MutationObserver(emit);
    observer.observe(host, { attributes: true, attributeFilter: ['data-reduced-motion'] });
    disposers.push(() => observer.disconnect());
  }
  emit();
  return () => disposers.forEach((dispose) => dispose());
}
