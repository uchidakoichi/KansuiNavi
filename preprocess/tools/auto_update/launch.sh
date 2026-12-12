#!/bin/bash
# 自動更新の入口（launchd から毎晩）。install.sh が内蔵ディスクへ写して使う
#   （外付けの 4TB が外れていても、そのことを知らせられるように）。
set -u
R=/Volumes/4TB/KansuiAuto
N=$(ls -d "$HOME"/.nvm/versions/node/v22.*/bin 2>/dev/null | sort -V | tail -1)
# ★/usr/bin を /usr/local/bin より前に置く（/usr/local/bin/python3 は壊れている。2026-12-10）
export PATH="$N:$HOME/.local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin" LANG=ja_JP.UTF-8 PYTHONUNBUFFERED=1
if ! ls "$R/state.json" >/dev/null 2>&1; then
  /usr/bin/osascript -e 'display notification "外付けの 4TB が見えないため、今夜は何もしません" with title "冠水ナビのデータ更新"'
  echo "$(date '+%F %T') $R が読めない"; exit 1
fi
cd "$R/repo/preprocess" || exit 1
exec /usr/bin/caffeinate -i uv run python tools/auto_update/run.py "${1:-nightly}"
