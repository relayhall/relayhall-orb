import { useEffect, useState } from 'react';
import { resolveOrbRoute, subscribeOrbRoute } from './route';
import { NimOrbV2 } from './components/NimOrbV2';
import { OrbReading } from './components/OrbDisclosure';
import { metricSources } from './telemetry';
import { useOrbStatus } from './hooks/useOrbStatus';
import { resolveReducedMotion, subscribeReducedMotion } from './motion';

/**
 * ONE OrbPage is mounted, and it calls `useOrbStatus` exactly once: one bridge
 * subscription (one `message` listener, one `relayhall-plugin-ready` post) and
 * one interval. The disclosure is a sibling that receives the projection as a
 * prop rather than subscribing again — a second poller in a sidebar frame that
 * stays open all day is the defect, not a detail.
 */
function OrbPage({ compact = false }: { compact?: boolean }) {
  const [source, setSource] = useState<string>();
  const view = useOrbStatus(source);
  const sources = metricSources(view.bridge);
  const [reduced, setReduced] = useState(() => resolveReducedMotion(window));

  useEffect(
    () =>
      subscribeReducedMotion(window, (value) => {
        setReduced(value);
        // Mirrored onto our own root so the stylesheet can stop CSS animation
        // for a host preference the OS media query knows nothing about.
        document.documentElement.setAttribute('data-reduced-motion', value ? 'reduce' : 'no-preference');
      }),
    [],
  );

  return (
    <main className={`telemetry-orb ${compact ? 'compact' : ''}`}>
      <div className="orb-visual" aria-hidden="true">
        {reduced ? <div className="static-orb" /> : <NimOrbV2 mode={compact ? 'avatar' : 'full'} status={view.payload} />}
      </div>
      <OrbReading
        compact={compact}
        view={view}
        sources={sources}
        selectedSource={source}
        onSelectSource={setSource}
      />
    </main>
  );
}

export default function App() {
  const [route, setRoute] = useState(() => resolveOrbRoute(window.location.pathname, import.meta.env.BASE_URL));
  useEffect(() => subscribeOrbRoute(window, import.meta.env.BASE_URL, setRoute), []);
  if (route === null) return null;
  return <OrbPage compact={route === '/avatar'} />;
}
