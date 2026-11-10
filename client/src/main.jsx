import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App.jsx';
import { AuthProvider } from './auth.jsx';
import './styles.css';

const FONT_WAIT_MS = 400;

/**
 * La tipografía se precarga en el HTML y casi siempre ya está cuando llega este
 * script. Si falta un instante, se la espera (con tope) antes de dibujar: así el
 * texto no aparece con la fuente del sistema y salta de tamaño al cambiar.
 */
function fontReady() {
  if (!document.fonts?.load) return Promise.resolve();
  const timeout = new Promise((resolve) => setTimeout(resolve, FONT_WAIT_MS));
  return Promise.race([document.fonts.load('1em Archivo').catch(() => {}), timeout]);
}

fontReady().then(() => {
  createRoot(document.getElementById('root')).render(
    <StrictMode>
      <BrowserRouter>
        <AuthProvider>
          <App />
        </AuthProvider>
      </BrowserRouter>
    </StrictMode>,
  );
});
