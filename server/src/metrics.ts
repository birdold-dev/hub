import si from 'systeminformation';
import { exec, execFile } from 'node:child_process';
import os from 'node:os';

// ---------------------------------------------------------------------------
// Tipos del payload que recibe el frontend
// ---------------------------------------------------------------------------

export interface ProcInfo {
  pid: number;
  name: string;
  /** % de CPU (puede superar 100 en procesos multihilo). */
  cpu: number;
  /** % de RAM. */
  mem: number;
  /** Memoria residente en MB. */
  memMB: number;
}

export interface Metrics {
  t: number;
  cpu: { total: number; cores: number[] } | null;
  mem: { used: number; total: number; percent: number; swapUsed: number; swapTotal: number } | null;
  disk: { mount: string; used: number; total: number; percent: number } | null;
  /** Bytes por segundo en la interfaz por defecto. */
  net: { iface: string; rx: number; tx: number } | null;
  uptime: number;
  battery: { percent: number; charging: boolean; ac: boolean; minutesLeft: number | null } | null;
  procs: { byCpu: ProcInfo[]; byMem: ProcInfo[] };
  /** Opcionales: null si el SO no los da sin sudo / software externo. */
  temp: { celsius: number | null; source: string };
  gpu: { util: number | null; source: string };
}

export interface HostInfo {
  hostname: string;
  platform: string;
  arch: string;
  os: string;
  cpu: string;
  cores: number;
}

// ---------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------

const round = (n: number, d = 1): number => {
  if (!Number.isFinite(n)) return 0;
  const f = 10 ** d;
  return Math.round(n * f) / f;
};

/** Ejecuta una promesa con timeout; ante error o timeout devuelve `fallback` (nunca lanza). */
async function safe<T>(fn: () => Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      fn(),
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), ms);
      }),
    ]);
  } catch {
    return fallback;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function runFile(cmd: string, args: string[], timeout = 2000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) =>
      err ? reject(err) : resolve(String(stdout)),
    );
  });
}

function runShell(cmd: string, timeout = 2000): Promise<string> {
  return new Promise((resolve, reject) => {
    exec(cmd, { timeout }, (err, stdout) => (err ? reject(err) : resolve(String(stdout))));
  });
}

/**
 * Valor que se refresca en segundo plano cada `everyMs` sin bloquear la emisión.
 * `get()` devuelve siempre el último valor conocido al instante.
 */
class Cached<T> {
  private last = 0;
  private pending = false;
  constructor(
    private readonly fn: () => Promise<T>,
    private readonly everyMs: number,
    private value: T,
    private readonly timeoutMs = 5000,
  ) {}

  get(): T {
    if (!this.pending && Date.now() - this.last >= this.everyMs) {
      this.pending = true;
      safe(this.fn, this.timeoutMs, this.value)
        .then((v) => {
          this.value = v;
        })
        .finally(() => {
          this.last = Date.now();
          this.pending = false;
        });
    }
    return this.value;
  }
}

// ---------------------------------------------------------------------------
// Lectores individuales (cada uno tolera fallos y devuelve null / vacío)
// ---------------------------------------------------------------------------

async function readDisk(): Promise<Metrics['disk']> {
  const list = await si.fsSize();
  if (!list.length) return null;
  // En macOS (APFS) el volumen con los datos del usuario es /System/Volumes/Data.
  const pick =
    list.find((d) => d.mount === '/System/Volumes/Data') ??
    list.find((d) => d.mount === '/') ??
    list.find((d) => /^[A-Z]:/i.test(d.mount)) ??
    list[0];
  return {
    mount: pick.mount,
    used: pick.used,
    total: pick.size,
    percent: round(pick.use),
  };
}

async function readProcs(): Promise<Metrics['procs']> {
  const data = await si.processes();
  const self = process.pid;
  const list: ProcInfo[] = data.list
    .filter((p) => p.pid > 0 && p.pid !== self)
    .map((p) => ({
      pid: p.pid,
      name: p.name || String(p.pid),
      cpu: round(p.cpu),
      mem: round(p.mem),
      memMB: Math.round((p.memRss || 0) / 1024),
    }));
  const byCpu = [...list].sort((a, b) => b.cpu - a.cpu).slice(0, 5);
  const byMem = [...list].sort((a, b) => b.memMB - a.memMB).slice(0, 5);
  return { byCpu, byMem };
}

interface BatteryLike {
  hasBattery?: boolean;
  percent: number;
  isCharging: boolean;
  acConnected: boolean;
  timeRemaining: number | null;
}

async function readBattery(): Promise<Metrics['battery']> {
  // systeminformation 6 devuelve una lista (puede haber varias baterías); usamos la primera.
  const res = (await si.battery()) as unknown as BatteryLike | BatteryLike[];
  // En v6 cada elemento de la lista ya es una batería y no trae `hasBattery`.
  const b = Array.isArray(res) ? res[0] : res;
  if (!b || b.hasBattery === false || typeof b.percent !== 'number') return null;
  return {
    percent: Math.round(b.percent),
    charging: !!b.isCharging,
    ac: !!b.acConnected,
    minutesLeft: typeof b.timeRemaining === 'number' && b.timeRemaining > 0 && b.timeRemaining < 65535 ? b.timeRemaining : null,
  };
}

function readTempFactory(tempCmd: string | null) {
  return async (): Promise<Metrics['temp']> => {
    // 1) Comando externo configurado por el usuario (tiene prioridad).
    if (tempCmd) {
      try {
        const out = await runShell(tempCmd, 3000);
        const n = parseFloat(out.trim().replace(',', '.'));
        if (Number.isFinite(n) && n > 0) return { celsius: round(n), source: 'HUB_TEMP_CMD' };
      } catch {
        /* sigue con el siguiente método */
      }
    }
    // 2) systeminformation (funciona en Linux/Windows; en Apple Silicon suele devolver null).
    try {
      const t = await si.cpuTemperature();
      if (typeof t.main === 'number' && t.main > 0) return { celsius: round(t.main), source: 'systeminformation' };
    } catch {
      /* no disponible */
    }
    return {
      celsius: null,
      source: process.platform === 'darwin' ? 'no disponible sin sudo (usa HUB_TEMP_CMD)' : 'no disponible',
    };
  };
}

async function readGpu(): Promise<Metrics['gpu']> {
  if (process.platform === 'darwin') {
    // Sin sudo: IOAccelerator expone el % de uso de la GPU (Apple Silicon e Intel con GPU integrada).
    try {
      const out = await runFile('ioreg', ['-r', '-d', '1', '-w', '0', '-c', 'IOAccelerator']);
      const vals = [...out.matchAll(/"Device Utilization %"\s*=\s*(\d+)/g)].map((m) => Number(m[1]));
      if (vals.length) return { util: Math.max(...vals), source: 'ioreg' };
    } catch {
      /* sigue */
    }
  }
  // NVIDIA (Linux/Windows) si nvidia-smi está instalado.
  try {
    const out = await runFile('nvidia-smi', ['--query-gpu=utilization.gpu', '--format=csv,noheader,nounits']);
    const vals = out.split(/\r?\n/).map(Number).filter(Number.isFinite);
    if (vals.length) return { util: Math.max(...vals), source: 'nvidia-smi' };
  } catch {
    /* no disponible */
  }
  return { util: null, source: 'no disponible' };
}

// ---------------------------------------------------------------------------
// Colector
// ---------------------------------------------------------------------------

export class MetricsCollector {
  private readonly iface = new Cached<string>(() => si.networkInterfaceDefault(), 30_000, '');
  private readonly disk = new Cached(readDisk, 30_000, null as Metrics['disk'], 10_000);
  private readonly procs = new Cached(readProcs, 3_000, { byCpu: [], byMem: [] } as Metrics['procs']);
  private readonly battery = new Cached(readBattery, 15_000, null as Metrics['battery']);
  private readonly temp: Cached<Metrics['temp']>;
  private readonly gpu = new Cached(readGpu, 3_000, { util: null, source: 'pendiente' } as Metrics['gpu']);

  constructor(opts: { tempCmd: string | null }) {
    this.temp = new Cached(readTempFactory(opts.tempCmd), 5_000, { celsius: null, source: 'pendiente' });
  }

  /** Lanza las primeras lecturas para que el primer envío ya tenga datos de referencia. */
  prime(): void {
    this.iface.get();
    this.disk.get();
    this.procs.get();
    this.battery.get();
    this.temp.get();
    this.gpu.get();
    void safe(() => si.currentLoad(), 2000, null);
  }

  async collect(): Promise<Metrics> {
    const iface = this.iface.get();
    const [load, mem, net] = await Promise.all([
      safe(() => si.currentLoad(), 1200, null),
      safe(() => si.mem(), 1200, null),
      iface ? safe(() => si.networkStats(iface), 1200, []) : Promise.resolve([]),
    ]);

    const n = net[0];
    return {
      t: Date.now(),
      cpu: load
        ? { total: round(load.currentLoad), cores: load.cpus.map((c) => round(c.load, 0)) }
        : null,
      mem: mem
        ? {
            // `active` excluye caché/buffers: es lo que el usuario percibe como "usada".
            used: mem.active,
            total: mem.total,
            percent: round((mem.active / mem.total) * 100),
            swapUsed: mem.swapused,
            swapTotal: mem.swaptotal,
          }
        : null,
      disk: this.disk.get(),
      net: n
        ? { iface: n.iface, rx: Math.max(0, Math.round(n.rx_sec ?? 0)), tx: Math.max(0, Math.round(n.tx_sec ?? 0)) }
        : null,
      uptime: Math.round(os.uptime()),
      battery: this.battery.get(),
      procs: this.procs.get(),
      temp: this.temp.get(),
      gpu: this.gpu.get(),
    };
  }
}

export async function getHostInfo(): Promise<HostInfo> {
  const [osInfo, cpu] = await Promise.all([safe(() => si.osInfo(), 4000, null), safe(() => si.cpu(), 4000, null)]);
  return {
    hostname: os.hostname().replace(/\.local$/, ''),
    platform: process.platform,
    arch: process.arch,
    os: osInfo ? `${osInfo.distro} ${osInfo.release}`.trim() : `${os.type()} ${os.release()}`,
    cpu: cpu ? `${cpu.manufacturer} ${cpu.brand}`.trim() : (os.cpus()[0]?.model ?? 'CPU'),
    cores: os.cpus().length,
  };
}
