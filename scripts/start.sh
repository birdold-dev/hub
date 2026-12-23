#!/usr/bin/env bash
# Arranca el servidor del Hub y prepara el móvil Android conectado por USB.
#
#   ./scripts/start.sh            # servidor + adb reverse + abre el navegador del móvil
#   ./scripts/start.sh --no-open  # no abre el navegador del móvil
#   ./scripts/start.sh --no-adb   # solo el servidor
#   ./scripts/start.sh --lan      # escucha también en la red local (HUB_LAN=1)
#
# Mientras corre, vigila cada 5 s si conectas o reconectas el móvil y vuelve a aplicar
# `adb reverse` (se pierde al desenchufar el cable o reiniciar el móvil).
# Compatible con el bash 3.2 que trae macOS.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# launchd arranca con un PATH mínimo: añadimos las rutas habituales de Homebrew.
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/Library/Android/sdk/platform-tools:$PATH"

PORT="${HUB_PORT:-3000}"
export HUB_PORT="$PORT"
OPEN_BROWSER=1
USE_ADB=1

for arg in "$@"; do
  case "$arg" in
    --no-open) OPEN_BROWSER=0 ;;
    --no-adb)  USE_ADB=0 ;;
    --lan)     export HUB_LAN=1 ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) echo "Opción desconocida: $arg" >&2; exit 2 ;;
  esac
done

log() { printf '[%s] %s\n' "$(date +%H:%M:%S)" "$*"; }

command -v node >/dev/null || { echo "Falta Node.js. Instálalo con: brew install node" >&2; exit 1; }

# --- Dependencias y compilación (solo si hace falta) ------------------------
cd "$ROOT/server"
if [ ! -d node_modules ]; then
  log "Instalando dependencias del servidor…"
  npm install --no-audit --no-fund
fi
if [ ! -f dist/index.js ] || [ -n "$(find src -name '*.ts' -newer dist/index.js -print -quit)" ]; then
  log "Compilando servidor…"
  npm run --silent build
fi

health() { curl -fsS --max-time 2 "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; }

# --- Servidor -------------------------------------------------------------
SERVER_PID=""
if health; then
  log "Ya hay un Hub respondiendo en el puerto $PORT; no arranco otro."
else
  node dist/index.js &
  SERVER_PID=$!
  cleanup() {
    trap - INT TERM EXIT
    rm -f "${STATE_FILE:-}"
    if [ -n "$SERVER_PID" ] && kill -0 "$SERVER_PID" 2>/dev/null; then
      kill "$SERVER_PID" 2>/dev/null || true
      wait "$SERVER_PID" 2>/dev/null || true
    fi
  }
  trap cleanup INT TERM EXIT

  for _ in $(seq 1 50); do
    health && break
    kill -0 "$SERVER_PID" 2>/dev/null || { echo "El servidor terminó al arrancar." >&2; exit 1; }
    sleep 0.2
  done
  health || { echo "El servidor no responde en /health." >&2; exit 1; }
fi

# --- Android por USB ------------------------------------------------------
# Números de serie ya atendidos (navegador abierto / aviso mostrado). El `while read` corre
# en un subshell, así que el estado se guarda en un fichero temporal.
STATE_FILE="$(mktemp "${TMPDIR:-/tmp}/hub-adb.XXXXXX")"  # sintaxis válida en macOS y Linux

setup_devices() {
  local serial status
  adb devices 2>/dev/null | sed '1d' | while read -r serial status _; do
    [ -z "$serial" ] && continue
    case "$status" in
      device)
        if ! adb -s "$serial" reverse --list 2>/dev/null | grep -q "tcp:$PORT tcp:$PORT"; then
          if adb -s "$serial" reverse "tcp:$PORT" "tcp:$PORT" >/dev/null 2>&1; then
            log "📱 $serial: adb reverse tcp:$PORT → localhost:$PORT"
          else
            log "📱 $serial: no se pudo aplicar adb reverse"
            continue
          fi
        fi
        if [ "$OPEN_BROWSER" = 1 ] && ! grep -q " $serial " "$STATE_FILE" 2>/dev/null; then
          adb -s "$serial" shell am start -a android.intent.action.VIEW \
            -d "http://localhost:$PORT/?source=usb" >/dev/null 2>&1 \
            && log "📱 $serial: abierto http://localhost:$PORT en el navegador"
          printf ' %s ' "$serial" >>"$STATE_FILE"
        fi
        ;;
      unauthorized)
        if ! grep -q " u:$serial " "$STATE_FILE" 2>/dev/null; then
          log "📱 $serial: acepta el diálogo «¿Permitir depuración USB?» en el móvil."
          printf ' u:%s ' "$serial" >>"$STATE_FILE"
        fi
        ;;
    esac
  done
}

if [ "$USE_ADB" = 1 ] && command -v adb >/dev/null; then
  adb start-server >/dev/null 2>&1 || true
  setup_devices
  if ! adb devices 2>/dev/null | sed '1d' | grep -q 'device$'; then
    log "No hay ningún Android conectado por USB (lo detectaré cuando lo enchufes)."
  fi
elif [ "$USE_ADB" = 1 ]; then
  log "adb no encontrado: sin reenvío USB. Instálalo con: brew install android-platform-tools"
  USE_ADB=0
fi

log "Panel en http://localhost:$PORT  (Ctrl+C para parar)"

# --- Bucle de vigilancia --------------------------------------------------
if [ -z "$SERVER_PID" ]; then
  exit 0   # el servidor lo gestiona otro proceso: solo hacíamos la parte de adb
fi
while kill -0 "$SERVER_PID" 2>/dev/null; do
  [ "$USE_ADB" = 1 ] && setup_devices
  sleep 5
done
wait "$SERVER_PID"
