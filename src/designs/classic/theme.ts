/**
 * Host-theme coherence for the Orb widget (UI-01).
 *
 * The defect: the widget painted its own opaque surface and picked the palette
 * from `prefers-color-scheme`. That media query reports the OPERATING SYSTEM's
 * preference, which has nothing to do with the Theme the principal chose in
 * RelayHall — a light OS under the Relay dark Theme produced the pale rectangle
 * the tester photographed. The plugin's CSS is now token-driven instead, and
 * the sidebar surface paints nothing at all so the host's own sidebar shows
 * through (src/styles/global.css).
 *
 * Where the tokens come from. RelayHall publishes its SEMANTIC tokens under
 * `--rh-*` at `GET <api-base>/plugins/theme.css` — a public route precisely
 * because a plugin iframe cannot send an authorization header
 * (docs/plugin-development.md "Shared Theme"). Without `?theme=` the route
 * serves the DEPLOYMENT DEFAULT Theme, which is wrong for any principal who
 * picked a different one, so we resolve the live Theme and ask for it by name.
 *
 * How the live Theme is resolved, in order:
 *   1. `?theme=` on our own URL — the path a host would use if it ever
 *      propagates the Theme into the frame; nothing does today.
 *   2. `data-theme` on the HOST document element. The host's theme engine
 *      "writes `data-theme` on the document element and nothing else"
 *      (frontend/src/utils/theme.ts), and the widget iframe is same-origin
 *      with the host by construction — the plugin bridge only delivers
 *      messages when `event.origin === window.location.origin`, and the host
 *      mounts the frame with `sandbox="allow-same-origin allow-scripts"`.
 *   3. Nothing: we request the stylesheet without `?theme=` and take the
 *      deployment default.
 *
 * Only the three built-in Theme names can reach the URL. The backend already
 * resolves an unknown name to the default, but a name we did not recognise is
 * dropped here rather than sanitised-and-used, so nothing a hostile document
 * element carries is ever interpolated into an href.
 */

/** The v1 built-in Theme names (backend/src/services/pluginTheme.ts). */
export const HOST_THEMES = ['relay-dark', 'relay-light', 'high-contrast'] as const;
export type HostTheme = (typeof HOST_THEMES)[number];

/** The id of the single stylesheet link this module owns. */
export const THEME_LINK_ID = 'rh-theme';

export function isHostTheme(value: unknown): value is HostTheme {
  return typeof value === 'string' && (HOST_THEMES as readonly string[]).includes(value);
}

/**
 * The host document element, or null when there is no host or it is not
 * reachable (cross-origin, or a sandbox without `allow-same-origin`). Every
 * caller treats null as "no signal" and falls back.
 */
export function hostDocumentElement(win: Window): Element | null {
  try {
    const parent = win.parent;
    if (!parent || parent === win) return null;
    return parent.document?.documentElement ?? null;
  } catch {
    return null;
  }
}

/**
 * `/api/plugins/nim-orb/avatar` -> `/api/plugins/theme.css`.
 * Null when we are not mounted under a RelayHall plugin proxy (standalone
 * `npm run dev`), where no such route exists and the CSS fallbacks apply.
 */
export function themeStylesheetHref(pathname: string, theme?: string | null): string | null {
  const mount = (pathname || '/').match(/^(.*)\/plugins\/nim-orb(?:\/|$)/);
  if (!mount) return null;
  const href = `${mount[1]}/plugins/theme.css`;
  return isHostTheme(theme) ? `${href}?theme=${encodeURIComponent(theme)}` : href;
}

/** The live Theme, or null when nothing names one we recognise. */
export function readHostTheme(win: Window): HostTheme | null {
  try {
    const requested = new URLSearchParams(win.location.search ?? '').get('theme');
    if (isHostTheme(requested)) return requested;
  } catch {
    /* no search string: fall through to the host document */
  }
  const value = hostDocumentElement(win)?.getAttribute('data-theme');
  return isHostTheme(value) ? value : null;
}

/**
 * Point this document's `--rh-*` stylesheet at the host's live Theme and keep
 * it there. A MutationObserver on the host's `data-theme`, not a poll: the
 * widget owns exactly one interval (the status clock) and adding a second
 * timer here would be the defect this change is measured against.
 */
export function applyHostTheme(win: Window): () => void {
  const doc = win.document;
  const update = () => {
    const href = themeStylesheetHref(win.location.pathname, readHostTheme(win));
    if (!href) return;
    let link = doc.getElementById(THEME_LINK_ID) as HTMLLinkElement | null;
    if (!link) {
      link = doc.createElement('link');
      link.id = THEME_LINK_ID;
      link.rel = 'stylesheet';
      doc.head.appendChild(link);
    }
    if (link.getAttribute('href') !== href) link.setAttribute('href', href);
  };
  update();
  const host = hostDocumentElement(win);
  if (!host || typeof MutationObserver === 'undefined') return () => {};
  const observer = new MutationObserver(update);
  observer.observe(host, { attributes: true, attributeFilter: ['data-theme'] });
  return () => observer.disconnect();
}
