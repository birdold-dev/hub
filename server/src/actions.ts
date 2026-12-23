import { Router, type NextFunction, type Request, type Response } from 'express';
import { createHash, timingSafeEqual } from 'node:crypto';

/**
 * Acciones remotas (botones del panel). Para añadir una nueva, agrega una entrada aquí.
 * Todas se invocan con POST /api/actions/<id> y requieren el token (HUB_TOKEN).
 *
 * Ejemplo futuro:
 *   lock: { description: 'Bloquear pantalla', run: () => runFile('pmset', ['displaysleepnow']) },
 */
export interface ActionDef {
  description: string;
  run: (params: unknown) => Promise<unknown> | unknown;
}

export const actions: Record<string, ActionDef> = {
  ping: {
    description: 'Prueba de conectividad (no hace nada en el sistema)',
    run: () => ({ pong: true, at: new Date().toISOString() }),
  },
};

const digest = (s: string) => createHash('sha256').update(s).digest();

function tokenFrom(req: Request): string | null {
  const auth = req.get('authorization');
  if (auth?.startsWith('Bearer ')) return auth.slice(7).trim();
  return req.get('x-hub-token') ?? null;
}

export function requireToken(token: string | null) {
  const expected = token ? digest(token) : null;
  return (req: Request, res: Response, next: NextFunction) => {
    if (!expected) {
      res.status(503).json({ error: 'Acciones desactivadas: define la variable HUB_TOKEN para activarlas' });
      return;
    }
    const given = tokenFrom(req);
    // Comparación en tiempo constante sobre hashes de igual longitud.
    if (!given || !timingSafeEqual(digest(given), expected)) {
      res.status(401).json({ error: 'Token inválido' });
      return;
    }
    next();
  };
}

export function actionsRouter(token: string | null): Router {
  const r = Router();

  r.get('/', (_req, res) => {
    res.json({
      enabled: !!token,
      actions: Object.entries(actions).map(([id, a]) => ({ id, description: a.description })),
    });
  });

  r.post('/:id', requireToken(token), async (req, res) => {
    const id = String(req.params.id);
    const action = Object.hasOwn(actions, id) ? actions[id] : undefined;
    if (!action) {
      res.status(404).json({ error: `Acción desconocida: ${id}` });
      return;
    }
    try {
      const result = await action.run(req.body ?? {});
      console.log(`[acción] ${id} ejecutada desde ${req.ip}`);
      res.json({ ok: true, result });
    } catch (err) {
      console.error(`[acción] ${id} falló:`, err);
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  return r;
}
