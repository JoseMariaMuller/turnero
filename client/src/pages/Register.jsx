import { useState } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../auth.jsx';
import AuthPanel from '../components/AuthPanel.jsx';
import { Field, fieldErrors, safeReturnPath, useTitle } from '../components/ui.jsx';

export default function Register() {
  useTitle('Crear cuenta');
  const { user, ready, register } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const back = safeReturnPath(params.get('volver'));
  const [role, setRole] = useState(params.get('tipo') === 'negocio' ? 'owner' : 'customer');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  if (ready && user && !busy) return <Navigate to={user.role === 'customer' ? back : '/mi-negocio'} replace />;

  async function submit(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    try {
      const created = await register({
        name: form.get('name'),
        email: form.get('email'),
        password: form.get('password'),
        role,
      });
      navigate(created.role === 'owner' ? '/mi-negocio' : back, { replace: true });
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
        <h1>Crear cuenta</h1>
        <p className="auth__lead muted">Para reservar turnos o abrir la agenda de tu negocio.</p>
        <form className="form" onSubmit={submit} noValidate>
          {general && (
            <p className="form__error" role="alert">
              {general}.
            </p>
          )}
          <fieldset>
            <legend className="legend">¿Para qué la vas a usar?</legend>
            <div className="choices">
              <label className="choice">
                <input
                  type="radio"
                  name="role"
                  value="customer"
                  checked={role === 'customer'}
                  onChange={() => setRole('customer')}
                />
                Quiero reservar turnos
              </label>
              <label className="choice">
                <input type="radio" name="role" value="owner" checked={role === 'owner'} onChange={() => setRole('owner')} />
                Tengo un negocio y quiero dar turnos
              </label>
            </div>
          </fieldset>
          <Field id="name" name="name" label="Nombre" autoComplete="name" required error={errors.name} />
          <Field id="email" name="email" type="email" label="Email" autoComplete="email" required error={errors.email} />
          <Field
            id="password"
            name="password"
            type="password"
            label="Contraseña"
            hint="Al menos 10 caracteres."
            autoComplete="new-password"
            required
            error={errors.password}
          />
          <button type="submit" className="btn" disabled={busy}>
            {busy ? 'Creando cuenta' : 'Crear cuenta'}
          </button>
          <p className="form__foot">
            ¿Ya tenés cuenta? <Link to={`/ingresar?volver=${encodeURIComponent(back)}`}>Ingresar</Link>
          </p>
        </form>
      </div>
      <AuthPanel />
    </div>
  );
}
