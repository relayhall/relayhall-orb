import { useEffect, useState } from 'react';
import { RelayHallOrbWidget } from './components/RelayHallOrbWidget';
import { resolveOrbRoute, subscribeOrbRoute } from './route';

export default function App() {
  const [route, setRoute] = useState(() =>
    resolveOrbRoute(window.location.pathname, import.meta.env.BASE_URL),
  );
  useEffect(() => subscribeOrbRoute(window, import.meta.env.BASE_URL, setRoute), []);
  if (route === null) return null;
  return <RelayHallOrbWidget compact={route === '/widget' || route === '/avatar'} />;
}
