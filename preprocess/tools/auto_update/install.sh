#!/bin/bash
# 自動更新をこの Mac に登録する（毎晩 0:10）。やめるとき: install.sh --remove
set -euo pipefail
L=jp.local.kansui-data-update
P="$HOME/Library/LaunchAgents/$L.plist"; A="$HOME/Library/Application Support/KansuiAuto"; G="$HOME/Library/Logs/kansui-data-update"
launchctl bootout "gui/$(id -u)/$L" 2>/dev/null || true
if [ "${1:-}" = "--remove" ]; then rm -f "$P"; echo "登録を外した（データと記録は残してある）"; exit 0; fi
mkdir -p "$A" "$G"
install -m 644 "$(dirname "$0")/launch.py" "$A/launch.py"
cat > "$P" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$L</string>
  <key>ProgramArguments</key><array><string>$HOME/.local/bin/uv</string><string>run</string><string>--no-project</string><string>python</string><string>$A/launch.py</string><string>nightly</string></array>
  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>0</integer><key>Minute</key><integer>10</integer></dict>
  <key>RunAtLoad</key><false/>
  <key>StandardOutPath</key><string>$G/out.log</string>
  <key>StandardErrorPath</key><string>$G/err.log</string>
</dict></plist>
PL
plutil -lint "$P"
launchctl bootstrap "gui/$(id -u)" "$P"
echo "登録した: 毎晩 0:10（${P}）"
