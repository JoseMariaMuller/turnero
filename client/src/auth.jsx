import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import * as session from './lib/api.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const user = useSyncExternalStore(session.subscribeSession, session.getUser);
  // Sin marca de sesión no se consulta al servidor: una visita anónima no genera pedidos de más.
  const [ready, setReady] = useState(() => !session.hasSessionHint());

  useEffect(() => {
    if (ready) return;
    let active = true;
    session.refreshSession().finally(() => {
      if (active) setReady(true);
    });
    return () => {
      active = false;
    };
  }, [ready]);

  const value = useMemo(
    () => ({ user, ready, login: session.login, register: session.register, logout: session.logout }),
    [user, ready],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth se usa dentro de <AuthProvider>');
  return value;
}
