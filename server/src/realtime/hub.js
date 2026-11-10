import { WebSocketServer } from 'ws';
import { isAllowedOrigin } from '../middleware/security.js';

const OBJECT_ID = /^[a-f\d]{24}$/i;
const MAX_ROOMS_PER_SOCKET = 5;
const MAX_MESSAGES_PER_WINDOW = 30;
const MESSAGE_WINDOW_MS = 10_000;
const MAX_BUFFERED_BYTES = 256 * 1024;

/**
 * Canal de tiempo real. Es público y de solo lectura: avisa qué horario cambió,
 * nunca quién lo reservó, así que no necesita autenticación ni lleva tokens.
 * Cada socket se suscribe a "salas" (una por negocio).
 */
export function createHub({ config, logger }) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });
  const rooms = new Map();
  const connectionsByIp = new Map();
  let attachedServer = null;
  let upgradeListener = null;

  const send = (ws, payload) => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(payload));
  };

  function leave(ws, room) {
    const members = rooms.get(room);
    if (!members) return;
    members.delete(ws);
    if (members.size === 0) rooms.delete(room);
    ws.rooms.delete(room);
  }

  function onMessage(ws, data) {
    const now = Date.now();
    if (now - ws.windowStart > MESSAGE_WINDOW_MS) {
      ws.windowStart = now;
      ws.messageCount = 0;
    }
    ws.messageCount += 1;
    if (ws.messageCount > MAX_MESSAGES_PER_WINDOW) return ws.close(1008, 'rate limit');

    let message;
    try {
      message = JSON.parse(data.toString());
    } catch {
      return send(ws, { type: 'error', code: 'BAD_MESSAGE' });
    }
    const room = message?.businessId;
    const validRoom = typeof room === 'string' && OBJECT_ID.test(room);

    if (message?.type === 'subscribe' && validRoom) {
      const id = room.toLowerCase();
      if (!ws.rooms.has(id) && ws.rooms.size >= MAX_ROOMS_PER_SOCKET) {
        return send(ws, { type: 'error', code: 'TOO_MANY_SUBSCRIPTIONS' });
      }
      ws.rooms.add(id);
      if (!rooms.has(id)) rooms.set(id, new Set());
      rooms.get(id).add(ws);
      return send(ws, { type: 'subscribed', businessId: id });
    }
    if (message?.type === 'unsubscribe' && validRoom) {
      leave(ws, room.toLowerCase());
      return send(ws, { type: 'unsubscribed', businessId: room.toLowerCase() });
    }
    return send(ws, { type: 'error', code: 'BAD_MESSAGE' });
  }

  wss.on('connection', (ws, ip) => {
    ws.isAlive = true;
    ws.rooms = new Set();
    ws.messageCount = 0;
    ws.windowStart = Date.now();
    connectionsByIp.set(ip, (connectionsByIp.get(ip) ?? 0) + 1);

    ws.on('pong', () => {
      ws.isAlive = true;
    });
    ws.on('message', (data) => onMessage(ws, data));
    ws.on('error', (err) => logger.warn('ws_error', { error: err.message }));
    ws.on('close', () => {
      for (const room of [...ws.rooms]) leave(ws, room);
      const remaining = (connectionsByIp.get(ip) ?? 1) - 1;
      if (remaining <= 0) connectionsByIp.delete(ip);
      else connectionsByIp.set(ip, remaining);
    });
  });

  /** Corta conexiones muertas: sin pong entre dos latidos, se cierra el socket. */
  function heartbeat() {
    for (const ws of wss.clients) {
      if (!ws.isAlive) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }
  const timer = setInterval(heartbeat, config.ws.heartbeatMs);
  timer.unref();

  function clientIp(req) {
    const forwarded = req.headers['x-forwarded-for'];
    if (config.trustProxy > 0 && typeof forwarded === 'string') {
      const hops = forwarded.split(',').map((hop) => hop.trim());
      return hops.at(-config.trustProxy) ?? req.socket.remoteAddress;
    }
    return req.socket.remoteAddress;
  }

  function reject(socket, status, reason) {
    socket.write(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    socket.destroy();
  }

  function attach(server) {
    attachedServer = server;
    upgradeListener = (req, socket, head) => {
      socket.on('error', () => socket.destroy());
      let pathname;
      try {
        ({ pathname } = new URL(req.url, 'http://localhost'));
      } catch {
        return reject(socket, 400, 'Bad Request');
      }
      if (pathname !== '/ws') return reject(socket, 404, 'Not Found');

      const origin = req.headers.origin;
      if (origin && !isAllowedOrigin(origin, req.headers.host, config)) {
        return reject(socket, 403, 'Forbidden');
      }
      const ip = clientIp(req);
      if (wss.clients.size >= config.ws.maxConnections || (connectionsByIp.get(ip) ?? 0) >= config.ws.maxPerIp) {
        return reject(socket, 503, 'Service Unavailable');
      }
      return wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, ip));
    };
    server.on('upgrade', upgradeListener);
  }

  /** Envía un evento a todos los sockets suscriptos a un negocio. */
  function publish(businessId, event) {
    const members = rooms.get(String(businessId).toLowerCase());
    if (!members) return 0;
    const payload = JSON.stringify(event);
    let delivered = 0;
    for (const ws of members) {
      if (ws.readyState !== ws.OPEN) continue;
      // Un cliente que no lee no puede hacer crecer la memoria del servidor.
      if (ws.bufferedAmount > MAX_BUFFERED_BYTES) {
        ws.terminate();
        continue;
      }
      ws.send(payload);
      delivered += 1;
    }
    return delivered;
  }

  async function close() {
    clearInterval(timer);
    if (attachedServer && upgradeListener) attachedServer.off('upgrade', upgradeListener);
    for (const ws of wss.clients) ws.close(1001, 'server shutting down');
    await new Promise((resolve) => wss.close(() => resolve()));
  }

  return {
    attach,
    publish,
    close,
    heartbeat,
    stats: () => ({ connections: wss.clients.size, rooms: rooms.size }),
  };
}
