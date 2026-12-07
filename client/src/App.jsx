import { Component, Suspense, useEffect, useRef } from 'react';
import { Link, matchPath, NavLink, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from './auth.jsx';
import { lazyRoute } from './lib/lazyRoute.js';
import Home from './pages/Home.jsx';
// El panel de Ingresar y Crear cuenta viaja acá (1 kB): como archivo aparte suma un pedido de red y atrasa el LCP en celular.
import './components/AuthPanel.jsx';

// La portada viaja en el paquete inicial; el resto se descarga al navegar.
const Business = lazyRoute(() => import('./pages/Business.jsx'));
const Login = lazyRoute(() => import('./pages/Login.jsx'));
const Register = lazyRoute(() => import('./pages/Register.jsx'));
const MyBookings = lazyRoute(() => import('./pages/MyBookings.jsx'));
const Account = lazyRoute(() => import('./pages/Account.jsx'));
const Owner = lazyRoute(() => import('./pages/Owner.jsx'));
const Admin = lazyRoute(() => import('./pages/Admin.jsx'));
const NotFound = lazyRoute(() => import('./pages/NotFound.jsx'));
// Las tres pantallas de los links por email viajan en un solo archivo.
const recovery = (name) =>
  lazyRoute(() => import('./pages/Recovery.jsx').then((module) => ({ default: module[name] })));
const Forgot = recovery('Forgot');
const Reset = recovery('Reset');
const VerifyEmail = recovery('VerifyEmail');

const SCREENS = [
  ['/', Home],
  ['/n/:slug', Business],
  ['/ingresar', Login],
  ['/crear-cuenta', Register],
  ['/olvide-mi-clave', Forgot],
  ['/restablecer', Reset],
  ['/verificar-email', VerifyEmail],
  ['/mis-turnos', MyBookings],
  ['/mi-negocio', Owner],
  ['/admin', Admin],
  ['/mi-cuenta', Account],
];

/**
 * Descarga el archivo de la pantalla que corresponde a una dirección. Se llama
 * antes del primer dibujado para que esa pantalla no pase por el estado de carga.
 */
export function preloadScreen(pathname) {
  const [, Screen] = SCREENS.find(([path]) => matchPath({ path, end: true }, pathname)) ?? [null, NotFound];
  return Screen.preload?.() ?? Promise.resolve();
}

function Logo() {
  return (
    <svg width="34" height="26" viewBox="0 0 44 34" aria-hidden="true">
      <path
        d="M4 0h36a4 4 0 0 1 4 4v8a5 5 0 0 0 0 10v8a4 4 0 0 1-4 4H4a4 4 0 0 1-4-4v-8a5 5 0 0 0 0-10V4a4 4 0 0 1 4-4z"
        fill="#FFD84A"
        className="logo__bg"
      />
      <path d="M12 9h20v5h-7v12h-6V14h-7z" fill="#12142B" className="logo__t" />
    </svg>
  );
}

/** Si una pantalla falla al dibujarse, se muestra una salida en vez de una página en blanco. */
class ErrorBoundary extends Component {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidUpdate(previous) {
    // Al navegar a otra pantalla se vuelve a intentar.
    if (this.state.failed && previous.resetKey !== this.props.resetKey) this.setState({ failed: false });
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="wrap page" role="alert">
        <h1>Esta pantalla falló al cargar</h1>
        <p className="muted">Puede ser una versión vieja guardada en el navegador. Recargá para traer la última.</p>
        <p className="form__foot">
          <button type="button" className="btn" onClick={() => window.location.reload()}>
            Recargar la página
          </button>
        </p>
      </div>
    );
  }
}

/** En la portada el encabezado toma la paleta clara de esa página (home.css). */
function Header({ light = false }) {
  const { user, logout } = useAuth();
  const navigate = useNavigate();

  async function leave() {
    await logout();
    navigate('/');
  }

  return (
    <header className={`top${light ? ' top--claro' : ''}`}>
      <div className="wrap top__bar">
        <Link to="/" className="brand">
          <Logo />
          Turnero Live
        </Link>
        <nav className="nav" aria-label="Principal">
          <NavLink to="/" end>
            Negocios
          </NavLink>
          {user && <NavLink to="/mis-turnos">Mis turnos</NavLink>}
          {user && user.role !== 'customer' && <NavLink to="/mi-negocio">Mi negocio</NavLink>}
          {user?.role === 'admin' && <NavLink to="/admin">Administración</NavLink>}
          {user && <NavLink to="/mi-cuenta">Mi cuenta</NavLink>}
          {user ? (
            <button type="button" onClick={leave}>
              Salir
            </button>
          ) : (
            <>
              <NavLink to="/ingresar">Ingresar</NavLink>
              <NavLink to="/crear-cuenta">Crear cuenta</NavLink>
            </>
          )}
        </nav>
      </div>
    </header>
  );
}

export default function App() {
  const { pathname } = useLocation();
  const mainRef = useRef(null);
  const lastPath = useRef(pathname);
  const isHome = pathname === '/';

  // Al cambiar de pantalla el foco va al contenido: quien navega con teclado o
  // lector de pantalla no queda parado en el menú de la pantalla anterior.
  useEffect(() => {
    if (lastPath.current === pathname) return;
    lastPath.current = pathname;
    mainRef.current?.focus();
    window.scrollTo(0, 0);
  }, [pathname]);

  return (
    <>
      <a className="skip" href="#contenido">
        Saltar al contenido
      </a>
      <Header light={isHome} />
      <main id="contenido" ref={mainRef} tabIndex={-1} className="page-main">
        <ErrorBoundary resetKey={pathname}>
          <Suspense fallback={<div className="wrap page" aria-busy="true" />}>
            <Routes>
              {SCREENS.map(([path, Screen]) => (
                <Route key={path} path={path} element={<Screen />} />
              ))}
              <Route path="*" element={<NotFound />} />
            </Routes>
          </Suspense>
        </ErrorBoundary>
      </main>
      <footer className={`foot${isHome ? ' foot--claro' : ''}`}>
        <div className="wrap">Turnero Live. Turnos en tiempo real para negocios de barrio.</div>
      </footer>
    </>
  );
}
