import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { AuthProvider } from './context/AuthContext.jsx';
import { registerServiceWorker } from './services/swRegistration.js';
import App from './App.jsx';
import './index.css';

// Safely register service worker for offline scorecard shell & Web Push support.
// Does NOT request notification permission.
void registerServiceWorker();

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <AuthProvider>
      <App />
    </AuthProvider>
  </StrictMode>
);
