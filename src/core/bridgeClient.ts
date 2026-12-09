import type { OrbBridgePayload } from './orbState';

export const HOST_THEMES = ['relay-dark', 'relay-light', 'high-contrast'] as const;
export type HostTheme = (typeof HOST_THEMES)[number];
export const THEME_LINK_ID = 'rh-theme';
export const PLUGIN_NAMES = ['relayhall-orb', 'nim-orb'] as const;

export function isHostTheme(value: unknown): value is HostTheme {
  return typeof value === 'string' && (HOST_THEMES as readonly string[]).includes(value);
}

export function hostDocumentElement(win: Window): Element | null {
  try {
    const parent = win.parent;
    if (!parent || parent === win) return null;
    return parent.document?.documentElement ?? null;
  } catch {
    return null;
  }
}

export function themeStylesheetHref(pathname: string, theme?: string | null): string | null {
  const mount = (pathname || '/').match(/^(.*)\/plugins\/(?:relayhall-orb|nim-orb)(?:\/|$)/);
  if (!mount) return null;
  const href = `${mount[1]}/plugins/theme.css`;
  return isHostTheme(theme) ? `${href}?theme=${encodeURIComponent(theme)}` : href;
}

export function readHostTheme(win: Window): HostTheme | null {
  try {
    const requested = new URLSearchParams(win.location.search ?? '').get('theme');
    if (isHostTheme(requested)) return requested;
  } catch {
    /* ignore */
  }
  const value = hostDocumentElement(win)?.getAttribute('data-theme');
  return isHostTheme(value) ? value : null;
}

export function applyHostTheme(win: Window, onChange?: (theme: HostTheme) => void): () => void {
  const doc = win.document;
  const update = () => {
    const resolved = readHostTheme(win);
    if (resolved && onChange) onChange(resolved);
    const href = themeStylesheetHref(win.location.pathname, resolved);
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

export function readReducedMotion(win: Window): boolean {
  const host = hostDocumentElement(win);
  const attr = host?.getAttribute('data-reduced-motion');
  if (attr === 'reduce') return true;
  if (attr === 'no-preference') return false;
  try {
    return win.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  } catch {
    return false;
  }
}

export interface BridgeMessageEvent {
  origin: string;
  source: unknown;
  data: unknown;
}

export function acceptBridgeMessage(
  event: BridgeMessageEvent,
  expectedOrigin: string,
  expectedParent: unknown,
): OrbBridgePayload | null {
  if (event.origin !== expectedOrigin || event.source !== expectedParent) return null;
  const data = event.data as Record<string, unknown> | null;
  if (!data || typeof data !== 'object') return null;
  if (data.type !== 'relayhall-plugin-data' || data.version !== 1) return null;
  if (typeof data.plugin !== 'string' || !(PLUGIN_NAMES as readonly string[]).includes(data.plugin)) {
    return null;
  }
  const payload = data.payload as OrbBridgePayload | null | undefined;
  if (!payload || typeof payload !== 'object') return null;
  return payload;
}

export function subscribeBridge(
  win: Window,
  onPayload: (payload: OrbBridgePayload | null, receivedAt: number) => void,
): () => void {
  const expectedOrigin = win.location.origin;
  const parent = win.parent;
  let lastObservedMs = -1;

  const handler = (event: MessageEvent) => {
    const payload = acceptBridgeMessage(event, expectedOrigin, parent);
    if (!payload) return;
    if (payload.observedAt) {
      const obsMs = Date.parse(payload.observedAt);
      if (Number.isFinite(obsMs)) {
        if (obsMs < lastObservedMs) return;
        lastObservedMs = obsMs;
      }
    }
    onPayload(payload, Date.now());
  };

  win.addEventListener('message', handler);
  if (parent && parent !== win) {
    parent.postMessage({ type: 'relayhall-plugin-ready', version: 1 }, expectedOrigin);
  }
  return () => {
    win.removeEventListener('message', handler);
  };
}

export type PluginOpenTarget = 'sessions' | 'stats';

export function sendPluginOpen(win: Window, target: PluginOpenTarget): void {
  if (!win.parent || win.parent === win) return;
  win.parent.postMessage(
    { type: 'relayhall-plugin-open', version: 1, target },
    win.location.origin,
  );
}

export function sendIframeResize(win: Window, height: number): void {
  if (!win.parent || win.parent === win) return;
  const safeHeight = Math.max(88, Math.round(height));
  win.parent.postMessage(
    { type: 'iframeResize', height: safeHeight },
    win.location.origin,
  );
}
