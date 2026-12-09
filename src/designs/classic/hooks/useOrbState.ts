/**
 * useOrbState - State management for standalone NimOrb
 * 
 * Receives state from:
 * 1. URL query params: ?state=thinking
 * 2. postMessage from parent window: { type: 'orb-state', state: 'thinking' }
 * 3. Defaults to 'idle'
 */

import { useState, useEffect, useCallback } from 'react';

export type OrbState = 'idle' | 'thinking' | 'tool-use' | 'typing' | 'waiting' | 'error';

interface OrbStateMessage {
  type: 'orb-state';
  state: OrbState;
}

function isValidOrbState(state: string): state is OrbState {
  return ['idle', 'thinking', 'tool-use', 'typing', 'waiting', 'error'].includes(state);
}

function getInitialState(): OrbState {
  // Check URL query params
  const params = new URLSearchParams(window.location.search);
  const stateParam = params.get('state');
  
  if (stateParam && isValidOrbState(stateParam)) {
    return stateParam;
  }
  
  return 'idle';
}

export function useOrbState() {
  const [state, setState] = useState<OrbState>(getInitialState);

  const handleMessage = useCallback((event: MessageEvent) => {
    // Security: Only accept messages with the correct structure
    if (event.data && typeof event.data === 'object' && event.data.type === 'orb-state') {
      const message = event.data as OrbStateMessage;
      if (isValidOrbState(message.state)) {
        setState(message.state);
      }
    }
  }, []);

  useEffect(() => {
    // Listen for postMessage from parent window (for iframe embedding)
    window.addEventListener('message', handleMessage);

    // Send ready message to parent
    if (window.parent !== window) {
      window.parent.postMessage({ type: 'orb-ready', version: '1.0.0' }, '*');
    }

    return () => {
      window.removeEventListener('message', handleMessage);
    };
  }, [handleMessage]);

  // Also watch for URL changes (for SPA navigation)
  useEffect(() => {
    const handlePopState = () => {
      setState(getInitialState());
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  // Expose setState for debug mode
  const setOrbState = useCallback((newState: OrbState) => {
    if (isValidOrbState(newState)) {
      setState(newState);
    }
  }, []);

  return { state, setOrbState };
}

export default useOrbState;
