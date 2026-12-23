#!/usr/bin/env bash
# Control del servicio del Hub (macOS: launchd · Linux: systemd --user).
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

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${HUB_PORT:-3000}"
NO_SERVICE_MSG="No hay servicio creado. Créalo primero con: HUB_LAN=1 ./scripts/install-autostart.sh"

# ===========================================================================
# Backends: cada sistema implementa las mismas funciones svc_* / auto_*
# ===========================================================================
case "$(uname -s)" in
  Darwin)
    LABEL="local.hub.dashboard"
    DOMAIN="gui/$(id -u)"
    AUTO_PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"   # aquí launchd lo carga al iniciar sesión
    MANUAL_PLIST="$ROOT/.service/$LABEL.plist"             # aquí solo se usa a mano
    LOG="$HOME/Library/Logs/hub-dashboard.log"

    plist() { if [ -f "$AUTO_PLIST" ]; then echo "$AUTO_PLIST"; else echo "$MANUAL_PLIST"; fi; }
    wait_unloaded() { for _ in $(seq 1 50); do svc_running || return 0; sleep 0.2; done; }

    svc_exists()   { [ -f "$AUTO_PLIST" ] || [ -f "$MANUAL_PLIST" ]; }
    svc_running()  { launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; }
    svc_start()    { launchctl bootstrap "$DOMAIN" "$(plist)"; }
    svc_stop()     { launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true; wait_unloaded; }
    auto_enabled() { [ -f "$AUTO_PLIST" ]; }
    # launchd carga al iniciar sesión todo lo que hay en LaunchAgents: activar/desactivar = mover el plist.
    auto_on() {
      local was=0; svc_running && was=1
      [ "$was" = 1 ] && svc_stop
      mkdir -p "$(dirname "$AUTO_PLIST")"; mv "$MANUAL_PLIST" "$AUTO_PLIST"
      [ "$was" = 1 ] && svc_start
      return 0
    }
    auto_off() {
      local was=0; svc_running && was=1
      [ "$was" = 1 ] && svc_stop
      mkdir -p "$(dirname "$MANUAL_PLIST")"; mv "$AUTO_PLIST" "$MANUAL_PLIST"
      [ "$was" = 1 ] && svc_start   # si estaba en marcha, sigue en marcha
      return 0
    }
    ;;
  Linux)
    command -v systemctl >/dev/null || { echo "No se encontró systemd (systemctl). Usa ./scripts/start.sh directamente." >&2; exit 1; }
    UNIT="hub-dashboard.service"
    UNIT_FILE="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/$UNIT"
    LOG="${XDG_STATE_HOME:-$HOME/.local/state}/hub-dashboard.log"

    svc_exists()   { [ -f "$UNIT_FILE" ]; }
    svc_running()  { systemctl --user is-active --quiet "$UNIT"; }
    svc_start()    { systemctl --user start "$UNIT"; }
    svc_stop()     { systemctl --user stop "$UNIT"; }
    auto_enabled() { systemctl --user is-enabled --quiet "$UNIT" 2>/dev/null; }
    auto_on()      { systemctl --user enable "$UNIT" >/dev/null 2>&1; }
    auto_off()     { systemctl --user disable "$UNIT" >/dev/null 2>&1; }
    ;;
  *)
    echo "Sistema no soportado: $(uname -s). Usa ./scripts/start.sh directamente." >&2
    exit 1
    ;;
esac

# ===========================================================================
# Comandos (iguales en ambos sistemas)
# ===========================================================================
need_service() { svc_exists || { echo "$NO_SERVICE_MSG" >&2; exit 1; }; }
health() { curl -fsS --max-time 2 "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; }

do_start() {
  need_service
  if svc_running; then echo "Ya está en marcha."; return; fi
  svc_start
  for _ in $(seq 1 40); do health && break; sleep 0.25; done
  if health; then echo "✅ Hub arrancado → http://localhost:$PORT"; else echo "⚠ Lanzado, pero aún no responde. Mira: $0 logs"; fi
}

do_stop() {
  need_service
  if ! svc_running; then echo "Ya estaba parado."; return; fi
  svc_stop
  echo "⏹ Hub parado."
}

do_status() {
  if ! svc_exists; then echo "⚪ Sin servicio instalado. $NO_SERVICE_MSG"; return; fi
  if svc_running && health; then
    echo "🟢 En marcha → http://localhost:$PORT"
    grep -E "LAN: +http" "$LOG" 2>/dev/null | tail -1 | sed 's/^ */   /' || true
  elif svc_running; then
    echo "🟡 Cargado pero sin responder (arrancando o con errores). Mira: $0 logs"
  else
    echo "⚪ Parado."
  fi
  if auto_enabled; then echo "   Inicio automático: activado"; else echo "   Inicio automático: desactivado"; fi
}

do_autostart() {
  need_service
  case "${1:-}" in
    on)
      if auto_enabled; then echo "El inicio automático ya estaba activado."; return; fi
      auto_on
      echo "✅ Inicio automático activado (arrancará al iniciar sesión)."
      ;;
    off)
      if ! auto_enabled; then echo "El inicio automático ya estaba desactivado."; return; fi
      auto_off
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
  logs)      touch "$LOG"; tail -n 30 -f "$LOG" ;;
  autostart) do_autostart "${2:-}" ;;
  *) sed -n '2,12p' "$0"; exit 2 ;;
esac
