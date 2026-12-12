#!/bin/bash
# 配布データ（web/public/data）を、データ用の Cloudflare Pages プロジェクトへ手動でデプロイする（2026-10-06）。
# ★アプリ本体は GitHub の master へのプッシュで自動デプロイされる。データはここから手で出す（git に入れていないため）。
# ★データを差し替えたら web/public/sw.js の DATA_VERSION を上げ、アプリ側もプッシュすること。
#
# 使い方（web/ で）:
#   KANSUI_DATA_PROJECT=<データのプロジェクト名> tools/deploy-data.sh
set -euo pipefail
cd "$(dirname "$0")/.."
: "${KANSUI_DATA_PROJECT:?データのプロジェクト名を KANSUI_DATA_PROJECT に入れること}"
BRANCH="${KANSUI_DATA_BRANCH:-master}"   # ★本番ブランチ名を確かめること（藤沢版 T-17: 違っても「成功」と出る）
DIR="${KANSUI_DATA_DIR:-public/data}"     # 自動更新（preprocess/tools/auto_update）は公開する候補のフォルダを渡す
[ -f "$DIR/index.json" ] || { echo "★public/data/index.json が無い（先に preprocess で書き出す）"; exit 1; }
python3 -c "import json;json.load(open('$DIR/road_kansui.json'),parse_constant=lambda c:1/0)" || { echo "★road_kansui.json が正しい JSON でない"; exit 1; }
# ★自動更新が公開したものより古いデータで上書きしない（2026-12-13）。承知で出すときは KANSUI_DATA_FORCE=1
if [ "${KANSUI_DATA_FORCE:-}" != "1" ]; then
  built() { python3 -c "import json,sys;print(json.load(sys.stdin).get('builtAt',''))"; }
  HERE=$(built < "$DIR/index.json"); LIVE=$(curl -sf "https://$KANSUI_DATA_PROJECT.pages.dev/data/index.json" | built)
  [[ ! "$LIVE" > "$HERE" ]] || { echo "★配信中のデータ（$LIVE）の方が新しい。/Volumes/4TB/KansuiAuto/live が配信中の控え"; exit 1; }
fi
# 版を固定した wrangler（tools/wrangler で npm ci）があればそれを使う
W="$PWD/tools/wrangler/node_modules/.bin/wrangler"; WRANGLER=(npx wrangler); [ -x "$W" ] && WRANGLER=("$W")
STAGE=$(mktemp -d)
trap 'rm -rf "$STAGE"' EXIT
# ★コピーせずハードリンクで並べる（約590MB を複製しない）
cp -al "$DIR" "$STAGE/data" 2>/dev/null || { rm -rf "$STAGE/data"; cp -R "$DIR" "$STAGE/data"; }   # ★別ボリュームでは -al が途中で失敗し、残ったフォルダへ data/data と入れ子にコピーされる（2026-12-10）
cp tools/data-site/_headers tools/data-site/robots.txt "$STAGE/"
[ -f "$STAGE/data/index.json" ] && [ ! -e "$STAGE/data/data" ] || { echo "★並べたデータの形がおかしい"; exit 1; }
echo "ファイル数: $(find "$STAGE" -type f | wc -l)（上限 20,000）"
"${WRANGLER[@]}" pages deploy "$STAGE" --project-name="$KANSUI_DATA_PROJECT" --branch="$BRANCH"
echo "★確かめる: curl -sI https://$KANSUI_DATA_PROJECT.pages.dev/data/index.json | grep -i access-control"
