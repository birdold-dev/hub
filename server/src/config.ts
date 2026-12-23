import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

function truthy(v: string | undefined): boolean {
  return !!v && ['1', 'true', 'yes', 'on', 'si', 'sí'].includes(v.toLowerCase());
}

function num(v: string | undefined, fallback: number, min: number): number {
  const n = Number(v);
  return Number.isFinite(n) && n >= min ? n : fallback;
}

const lan = truthy(process.env.HUB_LAN);

export const config = {
  /** Puerto HTTP/WS. HUB_PORT (o PORT). */
  port: num(process.env.HUB_PORT ?? process.env.PORT, 3000, 1),
  /** Por defecto solo localhost. HUB_LAN=1 escucha en todas las interfaces; HUB_HOST fuerza una IP concreta. */
  host: process.env.HUB_HOST || (lan ? '0.0.0.0' : '127.0.0.1'),
  lan,
  /** Intervalo de emisión de métricas en ms. */
  intervalMs: num(process.env.HUB_INTERVAL_MS, 1500, 250),
  /** Token para las acciones protegidas. Sin token, las acciones quedan desactivadas. */
  token: process.env.HUB_TOKEN || null,
  /** Comando opcional que imprime la temperatura de CPU en ºC (p. ej. `smctemp -c`). */
  tempCmd: process.env.HUB_TEMP_CMD || null,
  /** Carpeta del frontend que se sirve como estático. */
  webDir: process.env.HUB_WEB_DIR || path.resolve(here, '../../web'),
};

export type Config = typeof config;
