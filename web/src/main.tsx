import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@xterm/xterm/css/xterm.css';
import './index.css';
import App from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import { initFrontendTelemetry } from './telemetry';

initFrontendTelemetry();

if (typeof window !== 'undefined') {
  window.addEventListener('vite:preloadError', (ev) => {
    try {
      const last = Number(window.sessionStorage.getItem('pnm_chunk_reload_at') || '0');
      if (Date.now() - last > 30000) {
        window.sessionStorage.setItem('pnm_chunk_reload_at', String(Date.now()));
        ev.preventDefault();
        window.location.reload();
      }
    } catch {}
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>
);
