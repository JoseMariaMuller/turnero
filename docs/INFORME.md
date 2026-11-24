# Informe final

Fecha de las mediciones: 9 y 10 de noviembre de 2026, en Windows 11, Node 24.22, MongoDB 7.0.24 en memoria y Chromium 158 de Playwright. Todo lo que figura como verificado se corrió en esa máquina; nada se desplegó.

## 1. Qué se verificó, con evidencia

| Afirmación | Evidencia | Resultado |
| --- | --- | --- |
| 50 pedidos simultáneos al mismo horario: gana exactamente 1 | `server/tests/concurrency.test.js`, por HTTP real contra un `mongod` real | 1 respuesta `201`, 49 `409 SLOT_TAKEN`, 1 documento confirmado. Repetido en 5 horarios |
| Una persona no acapara horarios | mismo archivo: 20 pedidos de una cuenta para el mismo día | 1 aceptado, 19 `409` |
| Un horario cancelado se vuelve a disputar bien | mismo archivo: 30 personas tras una cancelación | 1 ganador |
| El refresh token es de un solo uso | `auth.test.js`: 10 canjes simultáneos del mismo token | 1 obtiene sesión, 9 reciben `401` |
| El reuso de un refresh cierra la familia | `auth.test.js` | El token legítimo más nuevo también queda revocado |
| Un rol revocado deja de valer en el acto | `account.test.js` | Un admin degradado recibe `403` con su token todavía vigente |
| El login se limita por cuenta, no solo por IP | `account.test.js` | Bloquea tras los intentos fallidos aunque cambien mayúsculas o espacios; otras cuentas no se afectan |
| Cambiar la contraseña cierra las demás sesiones | `account.test.js` y `e2e/account.spec.js` con dos navegadores | El otro dispositivo queda afuera al recargar |
| Borrar la cuenta borra los datos y libera los turnos | `account.test.js` y `e2e/account.spec.js` | Quien miraba el negocio ve el horario libre sin recargar |
| Tests del servidor | `npm run test:coverage` | 166 de 166. Cobertura: 99,21 % sentencias y líneas, 96,82 % ramas, 100 % funciones |
| Tests del cliente | `npm test -w client` | 27 de 27 |
| Flujo completo con dos navegadores a la vez | `e2e/race.spec.js`: dos contextos con sesión y un tercero anónimo | Una sola ganadora; el otro y el espectador ven "Ocupado" sin recargar |
| Corte y reconexión del canal en vivo | `e2e/account.spec.js`: el test corta el WebSocket, alguien reserva mientras tanto, se restablece | La pantalla muestra "Sin conexión", reconecta sola y se pone al día |
| Reserva completa solo con teclado | `e2e/a11y.spec.js` | Pasa, incluido el foco después de reservar y de cancelar |
| WCAG A y AA automatizable | axe en 10 estados de pantalla | 0 violaciones |
| Responsive | sin scroll horizontal a 320, 390, 768, 1024 y 1440 px en 3 pantallas | Pasa |
| Reducir movimiento y pausa de la animación | `e2e/a11y.spec.js` | 0 animaciones corriendo en ambos casos |
| End-to-end en total | `npm run e2e` (Chromium) | 14 de 14 |
| Lighthouse | `npm run lighthouse`, mediana de 3 corridas, en `docs/lighthouse/summary.json` | Ver tabla siguiente |
| Dependencias de producción | `npm audit --omit=dev` | 0 vulnerabilidades |
| Lint | `npm run lint` | Sin errores |

### Lighthouse

| Página | Dispositivo | Performance | Accesibilidad | Buenas prácticas | SEO | LCP | CLS |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Portada | celular | 100 | 100 | 100 | 100 | 0,76 s | 0 |
| Negocio | celular | 98 | 100 | 100 | 100 | 2,33 s | 0 |
| Ingresar | celular | 99 | 100 | 100 | 100 | 2,06 s | 0 |
| Portada | escritorio | 100 | 100 | 100 | 100 | 0,21 s | 0 |
| Negocio | escritorio | 100 | 100 | 100 | 100 | 0,50 s | 0 |
| Ingresar | escritorio | 100 | 100 | 100 | 100 | 0,46 s | 0 |

Estos números son contra `localhost`, con la latencia simulada de Lighthouse. En Render gratis el primer pedido tras un período inactivo tarda mucho más; ver la sección 4.

### Capturas

- Antes de las correcciones: `docs/screenshots/before/`
- Después: `docs/screenshots/after/`
- La carrera, en el mismo instante: `docs/screenshots/flow/01-ganadora.png` y `02-perdedor.png`

## 2. Qué se encontró y se corrigió

### Al mirar las capturas

| Defecto | Corrección |
| --- | --- |
| El titular se partía en "Dos / personas," en celular y escritorio | El tamaño se calcula contra el ancho de su columna (`cqi`) |
| La escena del hero dejaba un hueco vacío debajo en su estado final | Coreografía horizontal y lienzo más bajo |
| El pie de página flotaba a mitad de pantalla en páginas cortas | El contenido principal ocupa al menos una pantalla |
| Las muescas de los tickets no se distinguían del fondo | Fondo más profundo y muesca más grande |
| Un horario elegido seguía diciendo "Libre" | Ahora dice "Elegido" |
| Hueco excesivo entre la tira de días y la grilla | Márgenes ajustados |

### Al correr los tests

| Hallazgo | Corrección |
| --- | --- |
| Listar "mis turnos" devolvía 500 si el negocio había sido borrado | `toPublicBooking` tolera el negocio nulo |
| Los botones de día tenían un `aria-label` que no contenía el texto visible (WCAG 2.5.3) | El nombre accesible se arma con el texto visible más su expansión oculta |
| Esos textos ocultos generaban scroll horizontal en toda la página | Cada botón contiene sus propios textos ocultos |
| Dos campos del formulario del negocio se llamaban "Cierra" y el error de horario cortado no decía qué corregir | Etiquetas distintas y mensaje que nombra el campo |
| El test de la carrera fallaba de forma intermitente | El test esperaba a que el botón dejara de moverse y, mientras tanto, el aviso de la otra reserva llegaba y la app le retiraba el botón. La app estaba bien; ahora los dos clics se disparan de verdad a la vez |

### En la primera revisión hostil

| Hallazgo | Gravedad | Corrección |
| --- | --- | --- |
| zod 3 tenía una vulnerabilidad alta de agotamiento de memoria | alta | Migración a zod 4 |
| Esa migración cambió en silencio el valor por defecto de `TRUST_PROXY` a 0 en producción, lo que habría roto el rate limit por IP | alta | Corregido; lo detectó un test existente |
| bcryptjs bloquea el único hilo del servidor en cada login | media | Reemplazado por scrypt de `node:crypto`, que corre en el pool de hilos |
| Un token vencido en una ruta pública se ignoraba y la respuesta llegaba sin "tu turno" | media | Ahora responde `401` y el cliente renueva la sesión |
| Una respuesta vieja de la API podía pisar un aviso en vivo más nuevo | media | Los avisos se guardan mientras hay una consulta en vuelo y se vuelven a aplicar |
| Cualquiera puede abrir un negocio y no había forma de sacarlo de la vista pública | media | Un admin puede darlo de baja y reactivarlo |
| No había forma de comprobar la configuración del proxy una vez desplegado | media | `GET /api/admin/diagnostics` |
| El aviso de la propia reserva podía mostrarse como "te lo ocuparon" | media | Se ignoran los avisos del horario que uno mismo está reservando |
| Dos pestañas renovando la sesión a la vez disparaban la alarma de reuso y cerraban ambas | media | El canje se serializa entre pestañas con Web Locks |
| Un error al dibujar una pantalla dejaba la página en blanco | baja | Límite de error con botón para recargar |
| El límite global de 600 pedidos cada 15 minutos por IP era bajo para una red compartida | baja | Subido a 1500, configurable |
| Algunos navegadores no deducen el origen WebSocket de `'self'` en la CSP | baja | Se declara usando la URL que Render expone |
| Los avisos usaban un borde lateral grueso, un cliché de interfaz generada | baja | Borde completo del color del tono |

### En la segunda ronda de seguridad y mejoras

| Hallazgo | Gravedad | Corrección |
| --- | --- | --- |
| El rol viajaba en el token: un admin o un negocio al que le quitaban el rol conservaba el acceso hasta 15 minutos | alta | Las rutas privilegiadas leen el rol de la base en cada pedido |
| El login solo se limitaba por IP: un ataque desde muchas IP contra una cuenta no se frenaba | media | Segundo límite por cuenta (20 intentos fallidos cada 15 minutos) |
| No se podía cambiar la contraseña: ante una sospecha de robo no había forma de cerrar las sesiones abiertas | media | `POST /api/auth/password` y pantalla "Mi cuenta"; cierra todas las demás sesiones |
| No se podía borrar la cuenta ni los datos personales | media | `DELETE /api/auth/me`: borra nombre y email, cancela turnos futuros, da de baja los negocios propios |
| Un script inyectado habría podido pedir cámara, micrófono o ubicación | baja | Cabecera `Permissions-Policy` que niega lo que la app no usa |
| La reconexión del canal en vivo no tenía prueba de punta a punta | baja | Test que corta el WebSocket y comprueba que la pantalla se pone al día |
| Salto de diseño de 0,058 en la página del negocio | baja | Tenía dos causas: React reciclaba los nodos del esqueleto de carga para el contenido real, y el pie arrancaba visible y era empujado. Ahora es 0 en todas las páginas |
| El texto podía dibujarse con la fuente del sistema y saltar al llegar la tipografía | baja | El primer dibujo espera la tipografía precargada, con un tope de 0,4 s |
| Git convertía finales de línea en Windows | baja | `.gitattributes` fija LF |

## 3. Qué no se pudo verificar

- **El deploy.** No se desplegó en Render ni se conectó a Atlas. `render.yaml` no se ejecutó nunca.
- **El workflow de GitHub Actions.** No se subió el repositorio (no hay remoto), así que el CI no corrió. El riesgo concreto es la descarga del binario de MongoDB en el runner; por eso se fijó `ubuntu-22.04`.
- **Firefox y WebKit (Safari).** Los tests están configurados para correr en ambos (`npm run e2e:all`, y siempre en el CI), pero en esta máquina esos navegadores no arrancan: les faltan librerías del sistema, típicamente el Visual C++ Redistributable, que no se instaló por ser un cambio de sistema. Todo lo verificado es en Chromium. La máscara CSS de los tickets, las unidades `cqi` y `:has()` piden navegadores de 2023 en adelante.
- **La cantidad de proxies de Render.** `TRUST_PROXY` vale 1 por defecto. Si Render pone más de un salto, el servidor verá la IP de un proxy y el rate limit agrupará a todos los usuarios. Se comprueba con `GET /api/admin/diagnostics`.
- **Lectores de pantalla reales.** axe cubre lo automatizable. No se probó con NVDA, JAWS ni VoiceOver.
- **Dispositivos reales.** El celular es una emulación de 390 por 844 px.
- **Carga sostenida.** Las pruebas de concurrencia son ráfagas de 20 a 50 pedidos. No hay prueba con miles de conexiones WebSocket ni de larga duración.
- **Varias instancias del servidor.** La garantía de un solo ganador se sostiene igual porque la da el índice, pero no se probó.
- **Cobertura del cliente.** No hay umbral ni tests de componentes de React: los 27 tests cubren lógica pura, y las pantallas se verifican con Playwright.
- **El punto de entrada del proceso** (manejo de señales en `server.js`) está excluido de la cobertura.

## 4. Qué fallaría primero en producción

En orden de probabilidad:

1. **El plan gratuito de Render duerme el servicio tras unos 15 minutos sin tráfico.** El primer visitante espera decenas de segundos y todos los WebSockets se caen. La app reconecta sola y vuelve a pedir la disponibilidad, pero la primera impresión es mala. Solución: plan pago o un ping externo periódico.
2. **`TRUST_PROXY` mal calibrado.** Si no coincide con los proxies de Render, o todos los usuarios comparten un mismo cupo y aparecen `429` con poco tráfico, o el límite se puede evadir falseando una cabecera. Hay que verificarlo el primer día.
3. **Reservas falsas.** No hay verificación de email ni de teléfono. Alguien puede crear cuentas (10 por hora por IP) y ocupar un turno por día por cuenta en cada negocio. Para un negocio real esto se traduce en ausencias. Es lo primero que hay que construir, y necesita un servicio de envío de email o SMS.
4. **No hay recuperación de contraseña olvidada.** Se puede cambiar sabiendo la actual, pero quien la olvida pierde la cuenta. También depende de enviar email.
5. **Todo el estado en vivo está en memoria de un solo proceso.** Con dos instancias, quien esté conectado a una no recibe los avisos de la otra, y el rate limit se divide. La reserva sigue siendo correcta; lo que se degrada es el "al instante". Solución: change streams de MongoDB o Redis.
6. **Cada deploy reinicia el rate limit y corta los WebSockets.**
7. **Atlas M0** comparte recursos y limita conexiones. No es el primer cuello de botella, pero no tiene backups.

### Deuda técnica conocida

- Las consultas de listado tienen tope (100 o 200) pero no paginación.
- No hay interfaz de administración: las rutas `/api/admin` se usan por API.
- El tope de 5 negocios por cuenta y el bloqueo de cambio de grilla son "consultar y después escribir": dos pedidos simultáneos pueden saltearlos. No comprometen reservas.
- **Mejora pendiente: revocar el access token en el acto.** Cerrar sesión o cambiar la contraseña revoca los refresh tokens, pero un access token ya emitido sigue sirviendo hasta 15 minutos para acciones de cliente (reservar y cancelar los turnos propios). Las rutas privilegiadas y la cuenta borrada ya no tienen esa ventana. La solución prevista es un número de versión de sesión en la cuenta, incluido en el token y comparado en `authenticate`, que se incrementa al cerrar sesión o cambiar la contraseña. Cuesta alrededor de medio día y suma una consulta a la base por pedido autenticado. Mientras tanto, la ventana se achica bajando `ACCESS_TOKEN_TTL_SECONDS`.
- El límite de login por cuenta permite que alguien bloquee por 15 minutos el ingreso de una cuenta ajena. Es el costo habitual de esa defensa.
- El registro confirma si un email ya existe.
- Borrar una cuenta de negocio cancela los turnos de sus clientes sin avisarles por fuera de la app: no hay envío de email.
- Los horarios ocupados siguen recibiendo foco con Tab. Es accesible, pero en una agenda llena son muchas paradas.
- La interfaz está solo en castellano rioplatense.
- No hay exportación de datos personales.
