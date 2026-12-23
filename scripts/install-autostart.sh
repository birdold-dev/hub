#!/usr/bin/env bash
# Instala el Hub como servicio de usuario: arranca al iniciar sesión y se reinicia si se cae.
#   macOS -> LaunchAgent (launchd)      Linux -> servicio de usuario de systemd
#
#   ./scripts/install-autostart.sh            # instala/actualiza (y lo arranca)
#   ./scripts/install-autostart.sh --remove   # lo para y lo desinstala
#
# Variables opcionales que se copian al servicio: HUB_PORT, HUB_LAN, HUB_TOKEN, HUB_TEMP_CMD, HUB_INTERVAL_MS
#   p. ej.: HUB_LAN=1 ./scripts/install-autostart.sh
# Después, para arrancar/parar a mano o desactivar el inicio automático: ./scripts/hub.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HUB_VARS="HUB_PORT HUB_LAN HUB_TOKEN HUB_TEMP_CMD HUB_INTERVAL_MS"

# ===========================================================================
# Linux (systemd --user)
# ===========================================================================
install_linux() {
  command -v systemctl >/dev/null || { echo "No se encontró systemd (systemctl). Usa ./scripts/start.sh directamente." >&2; exit 1; }
  local UNIT="hub-dashboard.service"
  local UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
  local UNIT_FILE="$UNIT_DIR/$UNIT"
  local ENV_FILE="${XDG_CONFIG_HOME:-$HOME/.config}/hub-dashboard.env"
  local LOG="${XDG_STATE_HOME:-$HOME/.local/state}/hub-dashboard.log"

  if [ "${1:-}" = "--remove" ]; then
    systemctl --user disable --now "$UNIT" 2>/dev/null || true
    rm -f "$UNIT_FILE" "$ENV_FILE"
    systemctl --user daemon-reload
    echo "Inicio automático desinstalado."
    return
  fi

  # systemd arranca con un PATH mínimo: añadimos la carpeta del node actual (nvm, /usr/local...).
  local NODE_BIN
  NODE_BIN="$(command -v node || true)"
  [ -n "$NODE_BIN" ] || { echo "Falta Node.js en el PATH. Instálalo (20 o superior) y repite." >&2; exit 1; }

  mkdir -p "$UNIT_DIR" "$(dirname "$ENV_FILE")" "$(dirname "$LOG")"
  # Variables en un fichero aparte con permisos 600 (puede contener HUB_TOKEN).
  ( umask 077
    {
      echo "PATH=$(dirname "$NODE_BIN"):/usr/local/bin:/usr/bin:/bin"
      for v in $HUB_VARS; do
        # `if` y no `[ ] && …`: con set -e, una variable vacía al final abortaría el script
        if [ -n "${!v:-}" ]; then printf '%s=%s\n' "$v" "${!v}"; fi
      done
    } >"$ENV_FILE" )

  cat >"$UNIT_FILE" <<EOF
[Unit]
Description=Hub · panel de monitorización
After=network-online.target

[Service]
Type=simple
WorkingDirectory=$ROOT
EnvironmentFile=$ENV_FILE
ExecStart=/bin/bash "$ROOT/scripts/start.sh"
Restart=always
RestartSec=10
StandardOutput=append:$LOG
StandardError=append:$LOG

[Install]
WantedBy=default.target
EOF

  systemctl --user daemon-reload
  systemctl --user enable "$UNIT" >/dev/null 2>&1
  systemctl --user restart "$UNIT"
  echo "Instalado: $UNIT_FILE"
  echo "Variables: $ENV_FILE"
  echo "Logs:      $LOG   (./scripts/hub.sh logs)"
  echo "Control:   ./scripts/hub.sh start|stop|status|autostart on|off"
  echo "Nota: arranca al iniciar sesión. Para que arranque aunque nadie inicie sesión:"
  echo "      sudo loginctl enable-linger \"$USER\""
}

# ===========================================================================
# macOS (launchd)
# ===========================================================================
install_macos() {
  local LABEL="local.hub.dashboard"
  local PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
  local MANUAL_PLIST="$ROOT/.service/$LABEL.plist"   # copia usada cuando el inicio automático está desactivado
  local LOG="$HOME/Library/Logs/hub-dashboard.log"
  local DOMAIN
  DOMAIN="gui/$(id -u)"

  if [ "${1:-}" = "--remove" ]; then
    launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
    rm -f "$PLIST" "$MANUAL_PLIST"
    echo "Inicio automático desinstalado."
    return
  fi

  xml_escape() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }

  local ENV_XML="    <key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>"
  for v in $HUB_VARS; do
    if [ -n "${!v:-}" ]; then
      ENV_XML="$ENV_XML
    <key>$v</key><string>$(xml_escape "${!v}")</string>"
    fi
  done

  mkdir -p "$(dirname "$PLIST")" "$(dirname "$LOG")"
  cat >"$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>$(xml_escape "$ROOT/scripts/start.sh")</string>
  </array>
  <key>WorkingDirectory</key><string>$(xml_escape "$ROOT")</string>
  <key>EnvironmentVariables</key>
  <dict>
$ENV_XML
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>$(xml_escape "$LOG")</string>
  <key>StandardErrorPath</key><string>$(xml_escape "$LOG")</string>
</dict>
</plist>
EOF
  chmod 600 "$PLIST"     # puede contener HUB_TOKEN
  rm -f "$MANUAL_PLIST"  # la versión nueva sustituye a la copia manual, si la había

  launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
  # bootout es asíncrono: esperamos a que launchd suelte el servicio antes de volver a cargarlo.
  for _ in $(seq 1 50); do
    launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1 || break
    sleep 0.2
  done
  launchctl bootstrap "$DOMAIN" "$PLIST"
  echo "Instalado: $PLIST"
  echo "Logs:      $LOG   (./scripts/hub.sh logs)"
  echo "Control:   ./scripts/hub.sh start|stop|status|autostart on|off"
}

case "$(uname -s)" in
  Darwin) install_macos "$@" ;;
  Linux)  install_linux "$@" ;;
  *) echo "Sistema no soportado: $(uname -s). Usa ./scripts/start.sh directamente." >&2; exit 1 ;;
esac
