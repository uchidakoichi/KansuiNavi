"""取得済みの標高タイルが新しくなっていないかを確かめ、変わったものだけ取り直す（年1回）。

★地理院タイルの更新一覧（mokuroku）は標高タイルには無かった（404。2026-12-13）ので、1枚ずつ問い合わせる。
  ETag は中身の MD5 なので（2026-12-13 確認）、手元の MD5 を If-None-Match で渡す → 変わっていなければ 304 で本文は来ない。
★「存在しない」と記録したタイル（.404）も問い合わせる。新しく測量された所で DEM5 が増えるため。
★逐次・同時接続1。429/503 を受けたら以後は1秒間隔。場所を記録して、次の晩に続きから始める。
"""

from __future__ import annotations

import hashlib
import time
from pathlib import Path

import requests

LAYERS = ("dem5a_png", "dem5b_png", "dem5c_png", "dem_png")
BASE = "https://cyberjapandata.gsi.go.jp/xyz"


def entries(root: Path):
    """(鍵, パス)。鍵の順は毎回同じ（続きから始めるため）"""
    for layer in LAYERS:
        for z in sorted(p for p in (root / layer).iterdir() if p.is_dir()):
            for x in sorted(p for p in z.iterdir() if p.is_dir()):
                for f in sorted(x.iterdir()):
                    if f.name.endswith((".png", ".png.404")):
                        yield f"{layer}/{z.name}/{x.name}/{f.name}", f


def check(s: requests.Session, key: str, f: Path, state: dict) -> str:
    """1枚。same / changed / added / gone を返す"""
    missing = f.name.endswith(".404")
    url = f"{BASE}/{key.removesuffix('.404')}"
    h = {} if missing else {"If-None-Match": f'"{hashlib.md5(f.read_bytes()).hexdigest()}"'}
    for i in range(6):
        time.sleep(state["sleep"])
        r = s.get(url, headers=h, timeout=60)
        if r.status_code in (429, 503):
            state["sleep"] = 1.0
            time.sleep(min(900, float(r.headers.get("Retry-After", "") or 10 * 2**i)))
            continue
        break
    if r.status_code == 304 or (missing and r.status_code == 404):
        return "same"
    if r.status_code == 200 and r.content[:8] == b"\x89PNG\r\n\x1a\n":
        dst = f.with_name(f.name.removesuffix(".404"))
        if not missing and dst.read_bytes() == r.content:
            return "same"
        part = dst.with_name(dst.name + ".part")
        part.write_bytes(r.content)
        part.replace(dst)
        if missing:
            f.unlink()
            return "added"
        return "changed"
    if r.status_code == 404:
        return "gone"  # ★あったものが無くなっても消さない（手元の値を使い続ける）
    raise RuntimeError(f"標高タイルの問い合わせに失敗（HTTP {r.status_code}）: {url}")


def refresh(ua: str, root: Path, cursor: str, counts: dict, mark, stop, log=print) -> None:
    """cursor の続きから最後まで。1000枚ごとに mark(鍵, 集計)、stop() が真なら抜ける（例外）"""
    s = requests.Session()
    s.headers["User-Agent"] = ua
    state, n, skip = {"sleep": 0.0}, 0, bool(cursor)
    for key, f in entries(root):
        if skip:
            skip = key.removesuffix(".404") != cursor.removesuffix(".404")
            continue
        k = check(s, key, f, state)
        counts[k] = counts.get(k, 0) + 1
        n += 1
        if n % 1000 == 0:
            mark(key, counts)
            log(f"  {key} {counts}")
            stop()
