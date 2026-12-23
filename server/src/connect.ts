import { Router } from 'express';
import os from 'node:os';
import QRCode from 'qrcode';
import type { Config } from './config.js';

export interface LanAddress {
  iface: string;
  address: string;
  url: string;
}

/** Prioridad de interfaces: wifi/ethernet reales primero; VPN, puentes y similares después. */
function ifaceRank(name: string): number {
  if (/^(en|eth|wl|wlan|wlp|enp)\d*/i.test(name)) return 0;
  if (/^(utun|tun|tap|bridge|vbox|vmnet|docker|llw|awdl|anpi)/i.test(name)) return 2;
  return 1;
}

/** IPs LAN actuales (se calculan en cada llamada: si el router cambia la IP, se refleja al momento). */
export function lanAddresses(port: number): LanAddress[] {
  const out: LanAddress[] = [];
  for (const [iface, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list ?? []) {
      if (a.family !== 'IPv4' || a.internal || a.address.startsWith('169.254.')) continue;
      out.push({ iface, address: a.address, url: `http://${a.address}:${port}` });
    }
  }
  return out.sort((a, b) => ifaceRank(a.iface) - ifaceRank(b.iface));
}

export function connectRouter(config: Config): Router {
  const r = Router();
  const listensOnLan = () => config.host === '0.0.0.0' || config.host === '::' || !/^(127\.|localhost$|::1$)/.test(config.host);

  r.get('/', (_req, res) => {
    const lan = listensOnLan();
    const addresses = lan ? lanAddresses(config.port) : [];
    res.set('Cache-Control', 'no-store').json({
      lan,
      port: config.port,
      primary: addresses[0]?.url ?? null,
      addresses,
    });
  });

  // QR de una de las direcciones LAN actuales (?i=índice). Solo codifica URLs propias del servidor.
  r.get('/qr.svg', async (req, res) => {
    if (!listensOnLan()) {
      res.status(409).json({ error: 'El servidor solo escucha en localhost: arráncalo con HUB_LAN=1' });
      return;
    }
    const addresses = lanAddresses(config.port);
    const i = Math.max(0, Math.min(addresses.length - 1, Number(req.query.i) || 0));
    const target = addresses[i];
    if (!target) {
      res.status(404).json({ error: 'No hay ninguna red local activa' });
      return;
    }
    const svg = await QRCode.toString(`${target.url}/?source=qr`, {
      type: 'svg',
      errorCorrectionLevel: 'M',
      margin: 2,
      color: { dark: '#000000', light: '#ffffff' },
    });
    res.set('Cache-Control', 'no-store').type('image/svg+xml').send(svg);
  });

  return r;
}
