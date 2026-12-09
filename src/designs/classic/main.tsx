declare const __NIM_ORB_BUILD__: string;
// Answers "is the new build loaded?" without diffing asset hashes.
(window as any).__nimOrbBuild = __NIM_ORB_BUILD__;

import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import { applyHostTheme } from './theme'
import './styles/global.css'

// Before the first paint: point --rh-* at the host's live Theme (UI-01).
applyHostTheme(window)

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
