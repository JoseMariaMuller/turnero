/**
 * Trabajo que sigue después de responder el pedido (mandar un email, por
 * ejemplo). Que tarde o falle no cambia la respuesta: así el tiempo de
 * respuesta no delata si una cuenta existe. Los errores se registran, y
 * `idle()` deja esperar a que termine todo (lo usan los tests y el apagado).
 */
export function createBackground(logger) {
  const pending = new Set();

  function run(label, task) {
    const promise = Promise.resolve()
      .then(task)
      .catch((err) => logger.error('background_failed', { task: label, error: err?.message ?? String(err) }))
      .finally(() => pending.delete(promise));
    pending.add(promise);
  }

  async function idle() {
    while (pending.size > 0) await Promise.all(pending);
  }

  return { run, idle };
}
