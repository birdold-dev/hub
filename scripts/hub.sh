#!/usr/bin/env bash
# Control del servicio del Hub (macOS / launchd).
#
#   ./scripts/hub.sh start            # arranca en segundo plano
#   ./scripts/hub.sh stop             # lo para
#   ./scripts/hub.sh restart
#   ./scripts/hub.sh status           # ¿está en marcha? + URLs
#   ./scripts/hub.sh logs             # sigue el log (Ctrl+C para salir)
#   ./scripts/hub.sh autostart on     # arrancar solo al iniciar sesión
#   ./scripts/hub.sh autostart off    # no arrancar solo (start/stop siguen funcionando)
#
# El servicio se crea con ./scripts/install-autostart.sh (ahí se fijan HUB_LAN, HUB_PORT...).
set -euo pipefail

LABEL="local.hub.dashboard"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DOMAIN="gui/$(id -u)"
AUTO_PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"   # aquí launchd lo carga al iniciar sesión
MANUAL_PLIST="$ROOT/.service/$LABEL.plist"             # aquí solo se usa a mano
LOG="$HOME/Library/Logs/hub-dashboard.log"
PORT="${HUB_PORT:-3000}"

plist() {
  if [ -f "$AUTO_PLIST" ]; then echo "$AUTO_PLIST"
  elif [ -f "$MANUAL_PLIST" ]; then echo "$MANUAL_PLIST"
  else
    echo "No hay servicio creado. Créalo primero con: HUB_LAN=1 ./scripts/install-autostart.sh" >&2
    exit 1
  fi
}

running() { launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; }

wait_unloaded() {
  for _ in $(seq 1 50); do running || return 0; sleep 0.2; done
}

health() { curl -fsS --max-time 2 "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; }

do_start() {
  if running; then echo "Ya está en marcha."; return; fi
  launchctl bootstrap "$DOMAIN" "$(plist)"
  for _ in $(seq 1 40); do health && break; sleep 0.25; done
  if health; then echo "✅ Hub arrancado → http://localhost:$PORT"; else echo "⚠ Lanzado, pero aún no responde. Mira: $0 logs"; fi
}

do_stop() {
  if ! running; then echo "Ya estaba parado."; return; fi
  launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
  wait_unloaded
  echo "⏹ Hub parado."
}

do_status() {
  if running && health; then
    echo "🟢 En marcha → http://localhost:$PORT"
    grep -E "LAN: +http" "$LOG" 2>/dev/null | tail -1 | sed 's/^ */   /' || true
  elif running; then
    echo "🟡 Cargado pero sin responder (arrancando o con errores). Mira: $0 logs"
  else
    echo "⚪ Parado."
  fi
  if [ -f "$AUTO_PLIST" ]; then echo "   Inicio automático: activado"; else echo "   Inicio automático: desactivado"; fi
}

do_autostart() {
  case "${1:-}" in
    on)
      if [ -f "$AUTO_PLIST" ]; then echo "El inicio automático ya estaba activado."; return; fi
      [ -f "$MANUAL_PLIST" ] || { plist >/dev/null; }
      mkdir -p "$(dirname "$AUTO_PLIST")"
      local was_running=0; running && was_running=1
      [ "$was_running" = 1 ] && { launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true; wait_unloaded; }
      mv "$MANUAL_PLIST" "$AUTO_PLIST"
      [ "$was_running" = 1 ] && launchctl bootstrap "$DOMAIN" "$AUTO_PLIST"
      echo "✅ Inicio automático activado (arrancará al iniciar sesión)."
      ;;
    off)
      if [ ! -f "$AUTO_PLIST" ]; then echo "El inicio automático ya estaba desactivado."; return; fi
      local was_running=0; running && was_running=1
      [ "$was_running" = 1 ] && { launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true; wait_unloaded; }
      mkdir -p "$(dirname "$MANUAL_PLIST")"
      mv "$AUTO_PLIST" "$MANUAL_PLIST"
      # Si estaba en marcha, sigue en marcha (ahora gestionado a mano).
      [ "$was_running" = 1 ] && launchctl bootstrap "$DOMAIN" "$MANUAL_PLIST"
      echo "✅ Inicio automático desactivado. Arráncalo cuando quieras con: $0 start"
      ;;
    *) echo "Uso: $0 autostart on|off" >&2; exit 2 ;;
  esac
}

case "${1:-}" in
  start)     do_start ;;
  stop)      do_stop ;;
  restart)   do_stop; do_start ;;
  status)    do_status ;;
  logs)      tail -n 30 -f "$LOG" ;;
  autostart) do_autostart "${2:-}" ;;
  *) sed -n '2,12p' "$0"; exit 2 ;;
esac
