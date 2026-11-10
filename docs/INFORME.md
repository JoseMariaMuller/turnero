# Informe final

Fecha de las mediciones: 9 de noviembre de 2026, en Windows 11, Node 24.22, MongoDB 7.0.24 en memoria y Chromium 158 de Playwright. Todo lo que figura como verificado se corrió en esa máquina; nada se desplegó.

## 1. Qué se verificó, con evidencia

| Afirmación | Evidencia | Resultado |
| --- | --- | --- |
| 50 pedidos simultáneos al mismo horario: gana exactamente 1 | `server/tests/concurrency.test.js`, por HTTP real contra un `mongod` real | 1 respuesta `201`, 49 `409 SLOT_TAKEN`, 1 documento confirmado. Repetido en 5 horarios |
| Una persona no acapara horarios | mismo archivo: 20 pedidos de una cuenta para el mismo día | 1 aceptado, 19 `409` |
| Un horario cancelado se vuelve a disputar bien | mismo archivo: 30 personas tras una cancelación | 1 ganador |
| El refresh token es de un solo uso | `auth.test.js`: 10 canjes simultáneos del mismo token | 1 obtiene sesión, 9 reciben `401` |
| El reuso de un refresh cierra la familia | `auth.test.js` | El token legítimo más nuevo también queda revocado |
| Tests del servidor | `npm run test:coverage` | 150 de 150. Cobertura: 99,16 % sentencias y líneas, 96,39 % ramas, 100 % funciones |
| Tests del cliente | `npm test -w client` | 26 de 26 |
| Flujo completo con dos navegadores a la vez | `e2e/race.spec.js`: dos contextos con sesión y un tercero anónimo | Una sola ganadora; el otro y el espectador ven "Ocupado" sin recargar. Corrido 5 veces seguidas sin fallas |
| Cancelación y agenda del negocio en vivo | `e2e/race.spec.js` | El negocio ve aparecer la reserva; al cancelarla, el cliente recibe el aviso |
| Reserva completa solo con teclado | `e2e/a11y.spec.js` | Pasa, incluido el foco después de reservar y de cancelar |
| WCAG A y AA automatizable | axe en 9 estados de pantalla | 0 violaciones |
| Responsive | sin scroll horizontal a 320, 390, 768, 1024 y 1440 px en 3 pantallas | Pasa |
| Reducir movimiento y pausa de la animación | `e2e/a11y.spec.js` | 0 animaciones corriendo en ambos casos |
| Lighthouse | `npm run lighthouse`, mediana de 3 corridas, en `docs/lighthouse/summary.json` | Ver tabla siguiente |
| Dependencias de producción | `npm audit --omit=dev` | 0 vulnerabilidades |
| Lint | `npm run lint` | Sin errores |
| Arranque de la demo con costo de hash real | `server/scripts/memory-server.js` | Sirve la página, health `ok`, registro en 0,2 s |

### Lighthouse

| Página | Dispositivo | Performance | Accesibilidad | Buenas prácticas | SEO | LCP | CLS |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Portada | celular | 100 | 100 | 100 | 100 | 0,76 s | 0 |
| Negocio | celular | 98 | 100 | 100 | 100 | 2,36 s | 0 |
| Ingresar | celular | 100 | 100 | 100 | 100 | 0,75 s | 0 |
| Portada | escritorio | 100 | 100 | 100 | 100 | 0,21 s | 0 |
| Negocio | escritorio | 100 | 100 | 100 | 100 | 0,51 s | 0,058 |
| Ingresar | escritorio | 100 | 100 | 100 | 100 | 0,47 s | 0 |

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
| El pie de página flotaba a mitad de pantalla en páginas cortas | El contenido principal ocupa el alto disponible |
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

### En la revisión hostil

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

## 3. Qué no se pudo verificar

- **El deploy.** No se desplegó en Render ni se conectó a Atlas. `render.yaml` no se ejecutó nunca.
- **El workflow de GitHub Actions.** No se subió el repositorio (no hay remoto), así que el CI no corrió. El riesgo concreto es la descarga del binario de MongoDB en el runner; por eso se fijó `ubuntu-22.04`.
- **La cantidad de proxies de Render.** `TRUST_PROXY` vale 1 por defecto. Si Render pone más de un salto, el servidor verá la IP de un proxy y el rate limit agrupará a todos los usuarios. Se comprueba con `GET /api/admin/diagnostics`.
- **Lectores de pantalla reales.** axe cubre lo automatizable. No se probó con NVDA, JAWS ni VoiceOver.
- **Otros navegadores.** Todo corrió en Chromium. Firefox y Safari no se probaron. La máscara CSS de los tickets y las unidades `cqi` piden navegadores de 2023 en adelante.
- **Dispositivos reales.** El celular es una emulación de 390 por 844 px.
- **Carga sostenida.** Las pruebas de concurrencia son ráfagas de 20 a 50 pedidos. No hay prueba con miles de conexiones WebSocket ni de larga duración.
- **Varias instancias del servidor.** La garantía de un solo ganador se sostiene igual porque la da el índice, pero no se probó.
- **Cortes de red.** La reconexión del WebSocket tiene tests de su cálculo de espera, no una prueba end-to-end cortando la conexión.
- **Cobertura del cliente.** No hay umbral ni tests de componentes de React: los 26 tests cubren lógica pura, y las pantallas se verifican con Playwright.
- **El punto de entrada del proceso** (manejo de señales en `server.js`) está excluido de la cobertura.

## 4. Qué fallaría primero en producción

En orden de probabilidad:

1. **El plan gratuito de Render duerme el servicio tras unos 15 minutos sin tráfico.** El primer visitante espera decenas de segundos y todos los WebSockets se caen. La app reconecta sola y vuelve a pedir la disponibilidad, pero la primera impresión es mala. Solución: plan pago o un ping externo periódico.
2. **`TRUST_PROXY` mal calibrado.** Si no coincide con los proxies de Render, o todos los usuarios comparten un mismo cupo y aparecen `429` con poco tráfico, o el límite se puede evadir falseando una cabecera. Hay que verificarlo el primer día.
3. **Reservas falsas.** No hay verificación de email ni de teléfono. Alguien puede crear cuentas (10 por hora por IP) y ocupar un turno por día por cuenta en cada negocio. Para un negocio real esto se traduce en ausencias. Es lo primero que hay que construir.
4. **No hay recuperación de contraseña.** Quien la olvida pierde la cuenta. Requiere envío de email, que no está integrado.
5. **Todo el estado en vivo está en memoria de un solo proceso.** Con dos instancias, quien esté conectado a una no recibe los avisos de la otra, y el rate limit se divide. La reserva sigue siendo correcta; lo que se degrada es el "al instante". Solución: change streams de MongoDB o Redis.
6. **Cada deploy reinicia el rate limit y corta los WebSockets.**
7. **Atlas M0** comparte recursos y limita conexiones. No es el primer cuello de botella, pero no tiene backups.

### Deuda técnica conocida

- Las consultas de listado tienen tope (100 o 200) pero no paginación.
- No hay interfaz de administración: las rutas `/api/admin` se usan por API.
- El tope de 5 negocios por cuenta y el bloqueo de cambio de grilla son "consultar y después escribir": dos pedidos simultáneos pueden saltearlos. No comprometen reservas.
- El rol viaja en el access token: un cambio de rol tarda hasta 15 minutos en regir del todo.
- Cerrar sesión revoca el refresh, pero un access token ya emitido sigue valiendo hasta 15 minutos.
- El registro confirma si un email ya existe.
- El login se limita por IP, no por cuenta: un ataque distribuido contra una cuenta no se frena.
- Los horarios ocupados siguen recibiendo foco con Tab. Es accesible, pero en una agenda llena son muchas paradas.
- La interfaz está solo en castellano rioplatense.
- No hay borrado de cuenta ni exportación de datos personales.
- El desplazamiento de diseño de 0,058 en la página del negocio en escritorio está dentro de lo aceptable y no se rastreó hasta su origen.
