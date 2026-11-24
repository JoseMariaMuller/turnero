import { createElement, lazy, useState } from 'react';

/**
 * Pantalla que se descarga aparte, como React.lazy, pero que además se puede
 * pedir por adelantado con `.preload()`.
 *
 * Por qué existe: cuando una pantalla `lazy` suspende, React muestra el estado
 * de carga y después retiene el contenido unos 300 ms para que no parpadee,
 * aunque el archivo ya haya llegado. Al abrir el sitio directo en una de esas
 * pantallas, el contenido principal aparecía esos 300 ms más tarde. Si el
 * archivo ya está cargado cuando React dibuja por primera vez, la pantalla se
 * dibuja sin suspender y no hay espera.
 */
export function lazyRoute(load) {
  let Loaded = null;
  let pending = null;

  const once = () => {
    pending ??= load().then(
      (module) => {
        Loaded = module.default;
        return module;
      },
      (error) => {
        // Un fallo de red no queda guardado: el próximo intento vuelve a pedir el archivo.
        pending = null;
        throw error;
      },
    );
    return pending;
  };
  const Lazy = lazy(once);

  function Route(props) {
    // Se elige una sola vez por montaje: cambiar de componente a mitad de camino desmontaría la pantalla.
    const [Screen] = useState(() => Loaded ?? Lazy);
    return createElement(Screen, props);
  }
  Route.preload = () => once().then(() => undefined);
  return Route;
}
