import { Link } from 'react-router-dom';
import { useTitle } from '../components/ui.jsx';

export default function NotFound() {
  useTitle('Página no encontrada');
  return (
    <div className="wrap page">
      <h1>Esta página no existe</h1>
      <p className="muted">Puede que el link esté mal escrito o que la página se haya movido.</p>
      <p className="form__foot">
        <Link to="/">Ver todos los negocios</Link>
      </p>
    </div>
  );
}
