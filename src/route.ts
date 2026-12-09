export type OrbRoute = '/' | '/widget' | '/avatar';

type HistoryTarget = {
  location: { pathname: string };
  addEventListener(type: 'popstate', listener: () => void): void;
  removeEventListener(type: 'popstate', listener: () => void): void;
};

const routes = new Set<OrbRoute>(['/', '/widget', '/avatar']);

function normalizedBase(baseUrl: string): string {
  if (!baseUrl || baseUrl === '.' || baseUrl === './') return '/';
  const withLeadingSlash = baseUrl.startsWith('/') ? baseUrl : `/${baseUrl}`;
  const withoutTrailingSlash = withLeadingSlash.replace(/\/+$/, '');
  return withoutTrailingSlash || '/';
}

export function resolveOrbRoute(pathname: string, baseUrl = '/'): OrbRoute | null {
  const path = pathname || '/';
  const pluginMount = path.match(/^(.*\/plugins\/(?:relayhall-orb|nim-orb))(?:\/|$)/);
  let relative: string;
  if (pluginMount) {
    relative = path.slice(pluginMount[1].length);
  } else {
    const base = normalizedBase(baseUrl);
    if (base !== '/' && path !== base && !path.startsWith(`${base}/`)) return null;
    relative = base === '/' ? path : path.slice(base.length);
  }
  const normalized = (`/${relative.replace(/^\/+|\/+$/g, '')}` || '/') as OrbRoute;
  return routes.has(normalized) ? normalized : null;
}

export function subscribeOrbRoute(
  target: HistoryTarget,
  baseUrl: string,
  update: (route: OrbRoute | null) => void,
): () => void {
  const onPopState = () => update(resolveOrbRoute(target.location.pathname, baseUrl));
  target.addEventListener('popstate', onPopState);
  return () => target.removeEventListener('popstate', onPopState);
}
