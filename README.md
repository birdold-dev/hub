# Hub · monitor del ordenador en un Android viejo

Panel web/PWA que muestra en tiempo real las métricas de este Mac en un móvil Android colocado en horizontal.
Funciona sin apps de terceros: Node.js en el ordenador y Chrome en el móvil, conectados por USB con `adb reverse`.

```
hub/
├── server/   Node.js + TypeScript + Express + ws + systeminformation
├── web/      Frontend (HTML/CSS/JS sin build), manifest.json, service worker, iconos
└── scripts/  start.sh, install-autostart.sh, make-icons.mjs
```

## Arranque rápido

```bash
./scripts/start.sh
```

- Compila el servidor si hace falta y lo levanta en `127.0.0.1:3000`.
- Si hay un Android conectado por USB: ejecuta `adb reverse tcp:3000 tcp:3000` y abre `http://localhost:3000` en el móvil.
- Cada 5 s vuelve a aplicar el reverse si desenchufas y vuelves a enchufar el móvil.
- Opciones: `--no-open`, `--no-adb`, `--lan`.

Para desarrollar con recarga automática: `cd server && npm run dev`.

## Variables de entorno

| Variable | Por defecto | Uso |
|---|---|---|
| `HUB_PORT` | `3000` | Puerto HTTP/WS |
| `HUB_LAN` | desactivado | `1` = escuchar en `0.0.0.0` (accesible desde la wifi) |
| `HUB_HOST` | — | Fuerza una IP de escucha concreta |
| `HUB_INTERVAL_MS` | `1500` | Frecuencia de emisión de métricas |
| `HUB_TOKEN` | — | Activa las acciones protegidas (`POST /api/actions/:id`) |
| `HUB_TEMP_CMD` | — | Comando que imprime la temperatura de CPU en °C |

## Endpoints

- `GET /health`: estado del servidor
- `GET /api/metrics`: última instantánea de métricas (JSON)
- `WS /ws`: mensaje `hello` (datos del equipo) y luego `metrics` cada 1,5 s
- `GET /api/actions`: lista de acciones disponibles
- `POST /api/actions/:id`: ejecuta una acción; requiere `Authorization: Bearer <HUB_TOKEN>`

Para añadir un botón de acción, define la acción en `server/src/actions.ts` y llámala desde el
frontend con `hubAction('id')` (el token se lee de `localStorage.hubToken`).

## Métricas opcionales en macOS (Apple Silicon)

- **GPU**: se lee sin sudo mediante `ioreg` (IOAccelerator).
- **Temperatura**: macOS no la expone sin `sudo powermetrics` ni sin herramientas externas, así que el panel muestra `n/d`.
  Si instalas una herramienta que la imprima (por ejemplo `smctemp`), configúrala así:
  `HUB_TEMP_CMD="smctemp -c" ./scripts/start.sh`.

## Requisitos

- **Node.js 20 o superior** (en Ubuntu, mejor vía NodeSource o `nvm`: el de `apt` suele ser antiguo).
- `curl`.
- Opcional, para USB: `adb` (macOS: `brew install android-platform-tools` · Ubuntu: `sudo apt install adb`).
- Linux con cortafuegos y modo LAN: `sudo ufw allow 3000/tcp`.
- Linux, temperatura: si sale `n/d`, instala `lm-sensors`. GPU: solo NVIDIA (`nvidia-smi`).

## Servicio en segundo plano (macOS y Linux)

Funciona igual en los dos sistemas (macOS usa launchd y Linux, `systemd --user`):

```bash
HUB_LAN=1 ./scripts/install-autostart.sh   # crea el servicio, lo arranca y activa el inicio automático
./scripts/hub.sh start | stop | restart | status | logs
./scripts/hub.sh autostart on | off        # arrancar o no al iniciar sesión
./scripts/install-autostart.sh --remove    # desinstalar
```

| | macOS | Linux |
|---|---|---|
| Servicio | `~/Library/LaunchAgents/local.hub.dashboard.plist` | `~/.config/systemd/user/hub-dashboard.service` |
| Variables | dentro del plist | `~/.config/hub-dashboard.env` (permisos 600) |
| Log | `~/Library/Logs/hub-dashboard.log` | `~/.local/state/hub-dashboard.log` |

En Linux, el servicio arranca al iniciar sesión. Para que arranque aunque nadie inicie sesión:
`sudo loginctl enable-linger "$USER"`.

En macOS, no instales el proyecto dentro de `~/Documents`, `~/Desktop` ni `~/Downloads`: los servicios
en segundo plano no tienen permiso para leer esas carpetas.
