import express from 'express';
import http from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import { config } from './config.js';
import { MetricsCollector, getHostInfo, type HostInfo, type Metrics } from './metrics.js';
import { actionsRouter } from './actions.js';
import { connectRouter, lanAddresses } from './connect.js';

const VERSION = '0.1.0';

const collector = new MetricsCollector({ tempCmd: config.tempCmd });
collector.prime();
let host: HostInfo | null = null;
void getHostInfo().then((h) => (host = h));

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

const app = express();
app.disable('x-powered-by');
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', version: VERSION, uptime: Math.round(process.uptime()), clients: wss.clients.size });
});

app.get('/api/metrics', async (_req, res) => {
  res.json(last ?? (await collector.collect()));
});

app.use('/api/connect', connectRouter(config));

app.use('/api/actions', express.json({ limit: '16kb' }), actionsRouter(config.token));

app.use(
  express.static(config.webDir, {
    setHeaders(res, filePath) {
      if (/(\.html|sw\.js|manifest\.json)$/.test(filePath)) res.setHeader('Cache-Control', 'no-cache');
      if (filePath.endsWith('manifest.json')) res.type('application/manifest+json');
    },
  }),
);

const server = http.createServer(app);

// ---------------------------------------------------------------------------
// WebSocket
// ---------------------------------------------------------------------------

/** Rechaza conexiones abiertas desde otras webs (p. ej. una pestaña cualquiera del navegador del Mac). */
function sameOrigin(origin: string | undefined, hostHeader: string | undefined): boolean {
  if (!origin) return true; // clientes no-navegador
  try {
    return new URL(origin).host === hostHeader;
  } catch {
    return false;
  }
}

const wss = new WebSocketServer({
  server,
  path: '/ws',
  maxPayload: 4 * 1024,
  verifyClient: ({ origin, req }: { origin: string; req: http.IncomingMessage }) =>
    sameOrigin(origin, req.headers.host),
});

const alive = new WeakMap<WebSocket, boolean>();
let last: Metrics | null = null;
let loop: NodeJS.Timeout | null = null;
let busy = false;

async function tick(): Promise<void> {
  if (busy) return; // si una lectura tarda más que el intervalo, no se apilan
  busy = true;
  try {
    last = await collector.collect();
    const msg = JSON.stringify({ type: 'metrics', data: last });
    for (const c of wss.clients) if (c.readyState === WebSocket.OPEN) c.send(msg);
  } catch (err) {
    console.error('[métricas] error:', err);
  } finally {
    busy = false;
  }
}

/** Solo se recogen métricas mientras haya al menos un cliente conectado. */
function syncLoop(): void {
  if (wss.clients.size > 0 && !loop) {
    loop = setInterval(tick, config.intervalMs);
    void tick();
  } else if (wss.clients.size === 0 && loop) {
    clearInterval(loop);
    loop = null;
  }
}

wss.on('connection', (ws, req) => {
  alive.set(ws, true);
  console.log(`[ws] cliente conectado (${req.socket.remoteAddress}) · total ${wss.clients.size}`);
  ws.send(JSON.stringify({ type: 'hello', version: VERSION, intervalMs: config.intervalMs, host }));
  if (last) ws.send(JSON.stringify({ type: 'metrics', data: last }));
  ws.on('pong', () => alive.set(ws, true));
  ws.on('close', () => {
    console.log(`[ws] cliente desconectado · total ${wss.clients.size}`);
    syncLoop();
  });
  ws.on('error', () => ws.terminate());
  syncLoop();
});

// Detecta conexiones muertas (móvil que se queda sin USB/wifi sin cerrar el socket).
const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (!alive.get(ws)) {
      ws.terminate();
      continue;
    }
    alive.set(ws, false);
    ws.ping();
  }
}, 15_000);

// ---------------------------------------------------------------------------
// Arranque y parada
// ---------------------------------------------------------------------------

server.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`El puerto ${config.port} ya está en uso. Cambia HUB_PORT o para el otro proceso.`);
  } else {
    console.error('Error del servidor:', err);
  }
  process.exit(1);
});

server.listen(config.port, config.host, () => {
  console.log(`Hub ${VERSION} escuchando en http://${config.host}:${config.port}`);
  console.log(`  Panel:   http://localhost:${config.port}`);
  console.log(`  Health:  http://localhost:${config.port}/health`);
  if (config.host === '0.0.0.0' || config.host === '::') {
    for (const a of lanAddresses(config.port)) console.log(`  LAN:     ${a.url}  (${a.iface})`);
    console.log(`  QR:      abre http://localhost:${config.port} en el Mac → menú → «Abrir en el móvil»`);
    console.log('  ⚠ Modo LAN: cualquiera en tu red puede ver las métricas.');
  }
  console.log(`  Acciones: ${config.token ? 'activadas (token)' : 'desactivadas (define HUB_TOKEN)'}`);
});

function shutdown(signal: string): void {
  console.log(`\n${signal} recibido, cerrando…`);
  clearInterval(heartbeat);
  if (loop) clearInterval(loop);
  for (const ws of wss.clients) ws.close(1001, 'server shutdown');
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
