import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../auth.jsx';
import AuthPanel from '../components/AuthPanel.jsx';
import { Field, fieldErrors, useTitle } from '../components/ui.jsx';
import { requestPasswordReset, resetPassword, verifyEmail } from '../lib/api.js';

/** El mismo marco de Ingresar y Crear cuenta: formulario a un lado, agenda al otro. */
function Shell({ title, lead, children }) {
  return (
    <div className="auth">
      <div className="auth__main">
        <h1>{title}</h1>
        {lead && <p className="auth__lead muted">{lead}</p>}
        {children}
      </div>
      <AuthPanel />
    </div>
  );
}

/** Mensaje de resultado que recibe el foco: quien usa lector de pantalla se entera de que la pantalla cambió. */
function Outcome({ tone = 'ok', children }) {
  const ref = useRef(null);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  return (
    <p ref={ref} tabIndex={-1} className={`notice notice--${tone}`} role={tone === 'alert' ? 'alert' : 'status'}>
      {children}
    </p>
  );
}

/**
 * Lee el token del link una sola vez y lo saca de la barra de direcciones:
 * no queda en el historial ni se copia sin querer al compartir la pantalla.
 */
function useLinkToken(path) {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [token] = useState(() => params.get('token'));
  const hasToken = params.has('token');
  useEffect(() => {
    if (hasToken) navigate(path, { replace: true });
  }, [hasToken, navigate, path]);
  return token;
}

const BAD_LINK = 'Este link no sirve o ya venció.';

export function Forgot() {
  useTitle('Recuperar contraseña');
  const [error, setError] = useState(null);
  const [sent, setSent] = useState(null);
  const [busy, setBusy] = useState(false);

  async function submit(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    try {
      const data = await requestPasswordReset(form.get('email'));
      setSent(data.message);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  if (sent) {
    return (
      <Shell title="Revisá tu email">
        <div className="form">
          <Outcome>{sent}.</Outcome>
          <p>El link sirve una sola vez y vence en media hora. Si no lo ves, mirá en correo no deseado.</p>
          <p className="form__foot">
            <Link to="/ingresar">Volver a ingresar</Link>
          </p>
        </div>
      </Shell>
    );
  }

  const errors = fieldErrors(error);
  const general = error && Object.keys(errors).length === 0 ? error.message : null;

  return (
    <Shell title="Recuperar contraseña" lead="Te mandamos un link para elegir una nueva.">
      <form className="form" onSubmit={submit} noValidate>
        {general && (
          <p className="form__error" role="alert">
            {general}.
          </p>
        )}
        <Field
          id="email"
          name="email"
          type="email"
          label="Email de tu cuenta"
          autoComplete="email"
          required
          error={errors.email}
        />
        <button type="submit" className="btn" disabled={busy}>
          {busy ? 'Enviando' : 'Mandarme el link'}
        </button>
        <p className="form__foot">
          ¿Te acordaste? <Link to="/ingresar">Ingresar</Link>
        </p>
      </form>
    </Shell>
  );
}

export function Reset() {
  useTitle('Elegir contraseña nueva');
  const token = useLinkToken('/restablecer');
  const [error, setError] = useState(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    try {
      await resetPassword({ token, password: form.get('password') });
      setDone(true);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  if (done) {
    return (
      <Shell title="Contraseña cambiada">
        <div className="form">
          <Outcome>Listo. Cerramos tu sesión en todos los dispositivos.</Outcome>
          <p className="form__foot">
            <Link to="/ingresar" className="btn">
              Ingresar con la contraseña nueva
            </Link>
          </p>
        </div>
      </Shell>
    );
  }

  if (!token || error?.code === 'INVALID_LINK') {
    return (
      <Shell title="Elegir contraseña nueva">
        <div className="form">
          <Outcome tone="alert">{BAD_LINK} Pedí uno nuevo y usá el último que te llegue.</Outcome>
          <p className="form__foot">
            <Link to="/olvide-mi-clave" className="btn">
              Pedir otro link
            </Link>
          </p>
        </div>
      </Shell>
    );
  }

  const errors = fieldErrors(error);
  const general = error && Object.keys(errors).length === 0 ? error.message : null;

  return (
    <Shell title="Elegir contraseña nueva" lead="Al guardarla se cierran tus sesiones abiertas.">
      <form className="form" onSubmit={submit} noValidate>
        {general && (
          <p className="form__error" role="alert">
            {general}.
          </p>
        )}
        <Field
          id="password"
          name="password"
          type="password"
          label="Contraseña nueva"
          hint="Al menos 10 caracteres."
          autoComplete="new-password"
          required
          error={errors.password}
        />
        <button type="submit" className="btn" disabled={busy}>
          {busy ? 'Guardando' : 'Guardar contraseña'}
        </button>
      </form>
    </Shell>
  );
}

export function VerifyEmail() {
  useTitle('Confirmar email');
  const { user } = useAuth();
  const token = useLinkToken('/verificar-email');
  const [error, setError] = useState(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  // Confirmar es un clic y no algo que pasa solo al abrir el link: los filtros de
  // correo que visitan los links para revisarlos no gastan el token.
  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      await verifyEmail(token);
      setDone(true);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  if (done) {
    return (
      <Shell title="Email confirmado">
        <div className="form">
          <Outcome>Listo, tu email quedó confirmado.</Outcome>
          <p className="form__foot">
            <Link to="/" className="btn">
              Ver los negocios
            </Link>
          </p>
        </div>
      </Shell>
    );
  }

  if (!token || error?.code === 'INVALID_LINK') {
    return (
      <Shell title="Confirmar email">
        <div className="form">
          <Outcome tone="alert">
            {BAD_LINK} {user ? 'Pedí otro desde tu cuenta.' : 'Ingresá y pedí otro desde tu cuenta.'}
          </Outcome>
          <p className="form__foot">
            <Link to="/mi-cuenta" className="btn">
              Ir a mi cuenta
            </Link>
          </p>
        </div>
      </Shell>
    );
  }

  return (
    <Shell title="Confirmar email" lead="Un clic y queda confirmado que este email es tuyo.">
      <div className="form">
        {error && (
          <p className="form__error" role="alert">
            {error.message}.
          </p>
        )}
        <button type="button" className="btn" disabled={busy} onClick={confirm}>
          {busy ? 'Confirmando' : 'Confirmar mi email'}
        </button>
      </div>
    </Shell>
  );
}
