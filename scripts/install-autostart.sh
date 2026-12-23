#!/usr/bin/env bash
# Instala el Hub como LaunchAgent de macOS: arranca al iniciar sesión y se reinicia si se cae.
#   ./scripts/install-autostart.sh            # instala/actualiza
#   ./scripts/install-autostart.sh --remove   # desinstala
#
# Variables opcionales que se copian al servicio: HUB_PORT, HUB_LAN, HUB_TOKEN, HUB_TEMP_CMD, HUB_INTERVAL_MS
set -euo pipefail

LABEL="local.hub.dashboard"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/hub-dashboard.log"
DOMAIN="gui/$(id -u)"

if [ "${1:-}" = "--remove" ]; then
  launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
  rm -f "$PLIST"
  echo "Inicio automático desinstalado."
  exit 0
fi

xml_escape() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }

ENV_XML="    <key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>"
for v in HUB_PORT HUB_LAN HUB_TOKEN HUB_TEMP_CMD HUB_INTERVAL_MS; do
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
chmod 600 "$PLIST"   # puede contener HUB_TOKEN

launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
# bootout es asíncrono: esperamos a que launchd suelte el servicio antes de volver a cargarlo.
for _ in $(seq 1 50); do
  launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1 || break
  sleep 0.2
done
launchctl bootstrap "$DOMAIN" "$PLIST"
echo "Instalado: $PLIST"
echo "Logs:      $LOG   (tail -f \"$LOG\")"
echo "Estado:    launchctl print $DOMAIN/$LABEL | head"
