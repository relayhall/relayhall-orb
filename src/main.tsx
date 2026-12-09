import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './styles/global.css';

declare const __RELAYHALL_ORB_VERSION__: string;
(window as any).__relayhallOrbVersion =
  typeof __RELAYHALL_ORB_VERSION__ !== 'undefined' ? __RELAYHALL_ORB_VERSION__ : '3.1.1';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
