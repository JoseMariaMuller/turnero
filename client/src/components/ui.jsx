import { useEffect, useState } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../auth.jsx';

/** Pone el título de la pestaña mientras la pantalla está montada. */
export function useTitle(title) {
  useEffect(() => {
    document.title = title ? `${title} | Turnero Live` : 'Turnero Live: turnos en tiempo real';
  }, [title]);
}

/** Campo de formulario con etiqueta, ayuda y error asociados para lectores de pantalla. */
export function Field({ id, label, hint, error, as: Tag = 'input', children, ...rest }) {
  const describedBy = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ') || undefined;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {hint && (
        <p id={`${id}-hint`} className="field__hint">
          {hint}
        </p>
      )}
      <Tag id={id} aria-invalid={error ? true : undefined} aria-describedby={describedBy} {...rest}>
        {children}
      </Tag>
      {error && (
        <p id={`${id}-error`} className="field__error">
          {error}
        </p>
      )}
    </div>
  );
}

/** Convierte los errores de validación de la API en { campo: mensaje }. */
export function fieldErrors(error) {
  const out = {};
  for (const detail of error?.details ?? []) {
    const name = String(detail.field).replace(/^body\./, '').split('.')[0];
    out[name] ??= detail.message;
  }
  return out;
}

/** Acción destructiva en dos pasos, sin diálogos del navegador. */
export function ConfirmButton({ label, ariaLabel, question, confirmLabel, cancelLabel = 'No, volver', onConfirm, busy }) {
  const [asking, setAsking] = useState(false);

  if (!asking) {
    return (
      <button type="button" className="btn btn--quiet btn--small" aria-label={ariaLabel} onClick={() => setAsking(true)}>
        {label}
      </button>
    );
  }
  return (
    <div className="confirm" role="group" aria-label={question}>
      <span className="confirm__question">{question}</span>
      <button type="button" className="btn btn--danger btn--small" autoFocus disabled={busy} onClick={onConfirm}>
        {confirmLabel}
      </button>
      <button type="button" className="btn btn--quiet btn--small" onClick={() => setAsking(false)}>
        {cancelLabel}
      </button>
    </div>
  );
}

const DENIED_DEFAULT = {
  title: 'Esta sección es para negocios',
  text: 'Tu cuenta es para reservar turnos. Para dar turnos, creá una cuenta de negocio.',
};

/** Deja pasar solo con sesión (y rol, si se pide). Si no, manda a ingresar y recuerda adónde volver. */
export function RequireAuth({ roles, denied = DENIED_DEFAULT, children }) {
  const { user, ready } = useAuth();
  const location = useLocation();

  if (!ready) return <div className="wrap page" aria-busy="true" />;
  if (!user) {
    const back = encodeURIComponent(location.pathname + location.search);
    return <Navigate to={`/ingresar?volver=${back}`} replace />;
  }
  if (roles && !roles.includes(user.role)) {
    return (
      <div className="wrap page">
        <h1>{denied.title}</h1>
        <p className="muted">{denied.text}</p>
      </div>
    );
  }
  return children;
}

/** Solo acepta rutas internas: evita que ?volver= se use para redirigir a otro sitio. */
export function safeReturnPath(value, fallback = '/') {
  return typeof value === 'string' && /^\/(?![/\\])/.test(value) ? value : fallback;
}
