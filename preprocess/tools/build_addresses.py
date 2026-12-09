"""F-01 住所（番・番地まで）の検索データを作る（2026-12-10、利用者判断で NK-12 を見直し）。

    uv run python tools/build_addresses.py [--src DIR] [--version R7] [--out ../web/public/data]

★入力は国土交通省「位置参照情報ダウンロードサービス」の都道府県ごとの zip（大字・町丁目レベル と 街区レベル）。
  https://nlftp.mlit.go.jp/isj/ 。SafeRoute が取ってある R7 を既定で読む。**通信しない。**
★出力 addr.json・addr/<版>/towns.json.gz・addr/<版>/b/<市区町村コード>.json.gz。版の置き場所は上書きしない。
★対象範囲（cover3）で絞らない（範囲の外はタップと同じくクライアント・ワーカーが断る）。
"""

from __future__ import annotations

import argparse
import glob
import os
import sys

from kansui.isj_address import build_addresses, write_addresses

LIMIT = 25 * 1024 * 1024  # Cloudflare Pages の1ファイル上限


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--src", default="/Volumes/4TB/SafeRoute/raw/isj/R7")
    ap.add_argument("--version", default="R7")
    ap.add_argument("--out", default="../web/public/data")
    a = ap.parse_args(argv)
    if not glob.glob(os.path.join(a.src, "*000-*.zip")):
        print(f"★位置参照情報の zip がありません: {a.src}")
        return 2
    files, st = build_addresses(a.src, a.version)
    big = max(files.items(), key=lambda kv: len(kv[1]))
    print(f"町字 {st['towns']:,}（市区町村 {st['munis']:,}）、街区 {st['blocks']:,}（ファイル {st['block_files']:,}）、"
          f"合計 {sum(len(v) for v in files.values()):,} バイト、最大 {big[0]} {len(big[1]):,} バイト")
    if st["unknown_munis"]:
        print("★町丁目レベルに無い市区町村（街区を捨てた）: " + "、".join("".join(m) for m in st["unknown_munis"]))
    if len(big[1]) >= LIMIT:
        print("★25MiB 以上のファイルがある")
        return 1
    write_addresses(files, a.out, a.version)
    print(f"書いた: {os.path.join(a.out, 'addr', a.version)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
