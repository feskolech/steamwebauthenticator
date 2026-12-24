import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { registerSW } from 'virtual:pwa-register';
import { QueryClientProvider } from '@tanstack/react-query';
import { Toaster } from 'sonner';
import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/600.css';
import './i18n';
import './styles/index.css';
import App from './App';
import { AuthProvider } from './contexts/AuthContext';
import { queryClient } from './lib/queries';

// Older versions kept Steam Guard codes here; they expire in 30 seconds, so nothing is stored any more.
localStorage.removeItem('steamguard-offline-codes');

if ('serviceWorker' in navigator) {
  void navigator.serviceWorker.getRegistrations().then((registrations) => {
    registrations.forEach((registration) => {
      void registration.update();
    });
  });
}

registerSW({
  immediate: true,
  onNeedRefresh() {
    window.location.reload();
  }
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <AuthProvider>
          <App />
        </AuthProvider>
      </BrowserRouter>
      <Toaster
        position="bottom-right"
        mobileOffset={{ bottom: 84 }}
        toastOptions={{
          style: {
            background: 'rgb(var(--ink))',
            color: 'rgb(var(--on-ink))',
            border: 0,
            fontFamily: 'inherit'
          }
        }}
      />
    </QueryClientProvider>
  </StrictMode>
);
