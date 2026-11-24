import { useState } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../auth.jsx';
import AuthPanel from '../components/AuthPanel.jsx';
import { Field, fieldErrors, safeReturnPath, useTitle } from '../components/ui.jsx';

export default function Login() {
  useTitle('Ingresar');
  const { user, ready, login } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const back = safeReturnPath(params.get('volver'));
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  if (ready && user && !busy) return <Navigate to={back} replace />;

  async function submit(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    try {
      await login({ email: form.get('email'), password: form.get('password') });
      navigate(back, { replace: true });
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  const errors = fieldErrors(error);
  const general = error && Object.keys(errors).length === 0 ? error.message : null;

  return (
    <div className="auth">
      <div className="auth__main">
        <h1>Ingresar</h1>
        <p className="auth__lead muted">Para reservar y ver tus turnos.</p>
        <form className="form" onSubmit={submit} noValidate>
          {general && (
            <p className="form__error" role="alert">
              {general}.
            </p>
          )}
          <Field id="email" name="email" type="email" label="Email" autoComplete="email" required error={errors.email} />
          <Field
            id="password"
            name="password"
            type="password"
            label="Contraseña"
            autoComplete="current-password"
            required
            error={errors.password}
          />
          <button type="submit" className="btn" disabled={busy}>
            {busy ? 'Ingresando' : 'Ingresar'}
          </button>
          <p className="form__foot">
            ¿Primera vez? <Link to={`/crear-cuenta?volver=${encodeURIComponent(back)}`}>Crear cuenta</Link>
          </p>
          <p className="form__foot">
            <Link to="/olvide-mi-clave">Olvidé mi contraseña</Link>
          </p>
        </form>
      </div>
      <AuthPanel />
    </div>
  );
}
