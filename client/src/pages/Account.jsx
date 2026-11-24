import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../auth.jsx';
import { Field, fieldErrors, RequireAuth, useTitle } from '../components/ui.jsx';
import { changePassword, deleteAccount, resendVerification } from '../lib/api.js';

function PasswordForm() {
  const [error, setError] = useState(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const doneRef = useRef(null);

  async function submit(event) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    setBusy(true);
    setError(null);
    setDone(false);
    try {
      await changePassword({ currentPassword: form.get('currentPassword'), newPassword: form.get('newPassword') });
      formElement.reset();
      setDone(true);
      requestAnimationFrame(() => doneRef.current?.focus());
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  const errors = fieldErrors(error);
  if (error?.code === 'WRONG_PASSWORD') errors.currentPassword = error.message;
  if (error?.code === 'SAME_PASSWORD') errors.newPassword = error.message;
  const general = error && Object.keys(errors).length === 0 ? error.message : null;

  return (
    <form className="form" onSubmit={submit} noValidate>
      {done && (
        <p ref={doneRef} tabIndex={-1} className="notice notice--ok" role="status">
          Contraseña cambiada. Cerramos tu sesión en los demás dispositivos.
        </p>
      )}
      {general && (
        <p className="form__error" role="alert">
          {general}.
        </p>
      )}
      <Field
        id="current-password"
        name="currentPassword"
        type="password"
        label="Contraseña actual"
        autoComplete="current-password"
        required
        error={errors.currentPassword}
      />
      <Field
        id="new-password"
        name="newPassword"
        type="password"
        label="Contraseña nueva"
        hint="Al menos 10 caracteres."
        autoComplete="new-password"
        required
        error={errors.newPassword}
      />
      <button type="submit" className="btn" disabled={busy}>
        {busy ? 'Guardando' : 'Cambiar contraseña'}
      </button>
    </form>
  );
}

function DeleteForm({ isOwner }) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  async function submit(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    try {
      await deleteAccount(form.get('password'));
      navigate('/', { replace: true });
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <p className="form__foot">
        <button type="button" className="btn btn--quiet" onClick={() => setOpen(true)}>
          Borrar mi cuenta
        </button>
      </p>
    );
  }

  const wrong = error?.code === 'WRONG_PASSWORD' ? 'La contraseña no es correcta' : null;
  return (
    <form className="form" onSubmit={submit} noValidate>
      <p>
        Se cancelan tus turnos reservados y se borran tu nombre y tu email.
        {isOwner ? ' Tus negocios dejan de mostrarse y se cancelan los turnos que tengan reservados.' : ''} No se puede
        deshacer.
      </p>
      {error && !wrong && (
        <p className="form__error" role="alert">
          {error.message}.
        </p>
      )}
      <Field
        id="delete-password"
        name="password"
        type="password"
        label="Escribí tu contraseña para confirmar"
        autoComplete="current-password"
        autoFocus
        required
        error={wrong}
      />
      <div className="confirm">
        <button type="submit" className="btn btn--danger" disabled={busy}>
          {busy ? 'Borrando' : 'Borrar mi cuenta para siempre'}
        </button>
        <button type="button" className="btn btn--quiet" onClick={() => setOpen(false)}>
          No, conservarla
        </button>
      </div>
    </form>
  );
}

function EmailStatus({ user }) {
  const [state, setState] = useState({ status: 'idle', error: null });

  async function resend() {
    setState({ status: 'sending', error: null });
    try {
      await resendVerification();
      setState({ status: 'sent', error: null });
    } catch (error) {
      setState({ status: 'idle', error });
    }
  }

  if (user.emailVerified) {
    return (
      <p>
        <span className="tag">Confirmado</span> {user.email}
      </p>
    );
  }
  return (
    <div className="form">
      <p>
        <span className="tag tag--off">Sin confirmar</span> {user.email}
      </p>
      <p className="muted">Cuando te registraste te mandamos un link para confirmarlo. Vence a los dos días.</p>
      {state.error && (
        <p className="form__error" role="alert">
          {state.error.message}.
        </p>
      )}
      {state.status === 'sent' ? (
        <p className="notice notice--ok" role="status">
          Te mandamos otro link. Usá el último que te llegue.
        </p>
      ) : (
        <p>
          <button type="button" className="btn btn--quiet" disabled={state.status === 'sending'} onClick={resend}>
            {state.status === 'sending' ? 'Enviando' : 'Mandarme otro link'}
          </button>
        </p>
      )}
    </div>
  );
}

function Details() {
  const { user } = useAuth();
  return (
    <>
      <p className="muted">{user.name}</p>
      <section className="block" aria-labelledby="email-titulo">
        <h2 id="email-titulo">Email</h2>
        <EmailStatus user={user} />
      </section>
      <section className="block" aria-labelledby="clave-titulo">
        <h2 id="clave-titulo">Cambiar contraseña</h2>
        <PasswordForm />
      </section>
      <section className="block" aria-labelledby="borrar-titulo">
        <h2 id="borrar-titulo">Borrar cuenta</h2>
        <DeleteForm isOwner={user.role !== 'customer'} />
      </section>
    </>
  );
}

export default function Account() {
  useTitle('Mi cuenta');
  return (
    <RequireAuth>
      <div className="wrap page">
        <h1>Mi cuenta</h1>
        <Details />
      </div>
    </RequireAuth>
  );
}
