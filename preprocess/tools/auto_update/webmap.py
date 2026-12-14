"""冠水想定箇所（各地方整備局の道路防災情報Webマップ）の取り直し。

★局ごとに独立。取れない・中身がおかしい・急に減った局は**前のデータのまま**にして警告を返す
  （沖縄総合事務局は KML の URL に 200 で HTML を返していた。2026-12-13）。
★逐次・1秒待ち・UA 明示。説明表 PDF は If-Modified-Since で、変わったものだけ取る。
"""

from __future__ import annotations

import json
import re
import time
from datetime import date
from email.utils import formatdate, parsedate_to_datetime
from pathlib import Path
from urllib.parse import urljoin, urlsplit

import requests
from urllib3.exceptions import LocationParseError
from urllib3.util import parse_url

SLEEP = 1.0
#: 前より減ってよい割合（これを超えて減ったら、その局は前のまま）★自主基準
MAX_DROP = 0.2
#: 前にあった点のうち、同じ場所（約100m）に残っているべき割合 ★自主基準
MIN_STAY = 0.7
#: 追う転送の回数の上限
MAX_REDIRECTS = 5


def allowed(url: str) -> bool:
    """公開元は国の機関のサイトだけ（一覧ページに混ざった別のサイトへのリンクを取りに行かない・配らない）

    ★2つの読み方（urllib と、実際に取りに行く requests が使う urllib3）でホストが一致するときだけ通す。
      `\\` や `@`（利用者名）が入ると読み方が食い違い、検査と通信で別のホストになりうる（2026-12-14 の点検）。
    """
    if any(c in url for c in "\\@") or any(ord(c) < 33 for c in url):
        return False
    try:
        a, b = urlsplit(url), parse_url(url)
    except (ValueError, LocationParseError):
        return False
    h = (a.hostname or "").lower()
    return (a.scheme in ("http", "https") and (b.host or "").lower() == h
            and h.endswith((".mlit.go.jp", ".ogb.go.jp")))


def secure(url: str) -> str:
    return "https://" + url[7:] if url.startswith("http://") else url


def stay_share(old: bytes, new: bytes) -> float:
    """前の点のうち、新しい KML でも約100m以内の升目に残っている割合"""
    def pts(b):
        out = []
        for x, y in re.findall(rb"<coordinates>\s*([-\d.]+),([-\d.]+)", b):
            try:
                out.append((round(float(x), 3), round(float(y), 3)))
            except ValueError:  # 壊れた数（"-" だけなど）は数えない。中身がおかしければ点の数の検査で落ちる
                pass
        return out
    a, b = pts(old), {(round(x + i / 1000, 3), round(y + j / 1000, 3))
                      for x, y in pts(new) for i in (-1, 0, 1) for j in (-1, 0, 1)}
    return sum(p in b for p in a) / len(a) if a else 1.0


def kml_points(data: bytes) -> int:
    """KML の点の数。KML でなければ 0（HTML のエラーページなど）"""
    if b"<kml" not in data[:2000]:
        return 0
    return len(re.findall(rb"<Placemark.*?<coordinates>\s*[-\d.]+,[-\d.]+", data, re.S))


def pdf_links(html: str, base: str) -> list[str]:
    """一覧ページにある説明表（attachment/…pdf、北海道は hokkaido-02-…pdf）の URL。順序を保つ"""
    out = []
    for h in re.findall(r"""href\s*=\s*["']?([^"' >]+\.pdf)""", html, re.I):
        u = urljoin(base, h)
        path = urlsplit(u).path
        if allowed(u) and ("/attachment/" in path or re.search(r"/[a-z]+-02-\d+\.pdf$", path)):
            if (u := secure(u)) not in out:
                out.append(u)
    return out


def kml_url(lists: list[str], name: str) -> str | None:
    for u in lists:
        if "/html/" in u:
            return u.split("/html/")[0] + "/kml/" + name
    return None


def too_few(new: int, old: int) -> bool:
    return new < old * (1 - MAX_DROP)


class Getter:
    def __init__(self, ua: str):
        self.s = requests.Session()
        self.s.headers["User-Agent"] = ua

    def get(self, url: str, since: float | None = None) -> requests.Response:
        """★https だけ（無人で公開するので、途中で書き換えられうる http は使わない）。
        ★転送は自動で追わず、1回ごとに行き先を確かめてから追う（国の機関のサイトの外へは取りに行かない）"""
        url = secure(url)
        if not allowed(url):
            raise RuntimeError(f"公開元のサイトではない: {url}")
        h = {"If-Modified-Since": formatdate(since, usegmt=True)} if since else {}
        for i in range(3):
            time.sleep(SLEEP * (1 if i == 0 else 10 * i))
            try:
                r = self._follow(url, h)
            except requests.RequestException:
                continue
            if r.status_code < 500:
                return r
        raise RuntimeError(f"取得できない: {url}")

    def _follow(self, url: str, h: dict) -> requests.Response:
        for _ in range(MAX_REDIRECTS + 1):
            r = self.s.get(url, headers=h, timeout=60, allow_redirects=False)
            if not r.is_redirect:
                if not (allowed(r.url) and r.url.startswith("https://")):  # 念のため、取りに行った先も確かめる
                    raise RuntimeError(f"公開元のサイトではない: {r.url}")
                return r
            nxt = urljoin(url, r.headers.get("Location", ""))
            if not (allowed(nxt) and nxt.startswith("https://")):
                raise RuntimeError(f"別のサイトへ転送された: {url} → {nxt}")
            url = nxt
        raise RuntimeError(f"転送が多すぎる: {url}")


def _save(dst: Path, r: requests.Response) -> None:
    import os

    dst.parent.mkdir(parents=True, exist_ok=True)
    part = dst.with_name(dst.name + ".part")
    part.write_bytes(r.content)
    part.replace(dst)
    if lm := r.headers.get("Last-Modified"):
        t = parsedate_to_datetime(lm).timestamp()
        os.utime(dst, (t, t))


def refresh_bureau(g: Getter, bureau: str, inv: dict, kml_dir: Path, pdf_dir: Path, log=print) -> dict:
    """1局ぶん。新しい inventory の項目を返す。おかしければ RuntimeError（呼ぶ側が前のまま使う）"""
    # 1. KML（点の位置）。★全部そろってから置き換える
    new_kml = []
    for f in sorted(kml_dir.glob("*.kml")):
        url = kml_url(inv["lists"], f.name)
        if url is None:
            continue  # 北海道は公開元の URL を記録していない → 点は前のまま
        r = g.get(url)
        n_old, n = kml_points(f.read_bytes()), kml_points(r.content) if r.status_code == 200 else 0
        if not n or too_few(n, n_old):
            raise RuntimeError(f"{f.name}: 点が {n_old} → {n}（HTTP {r.status_code}）")
        if (stay := stay_share(f.read_bytes(), r.content)) < MIN_STAY:
            raise RuntimeError(f"{f.name}: 前の点の {1 - stay:.0%} が動いたか消えた")
        if r.content != f.read_bytes():
            new_kml.append((f, r, n_old, n))
    # 2. 説明表の一覧
    pdfs: list[str] = []
    for u in inv["lists"]:
        r = g.get(u)
        if r.status_code != 200:
            raise RuntimeError(f"一覧ページが開けない（HTTP {r.status_code}）: {u}")
        r.encoding = r.apparent_encoding
        pdfs += [p for p in pdf_links(r.text, u) if p not in pdfs]
    if too_few(len(pdfs), len(inv["pdfs"])):
        raise RuntimeError(f"説明表の数が {len(inv['pdfs'])} → {len(pdfs)}")
    # 3. 説明表（変わったものだけ）
    changed = missing = 0
    for u in pdfs:
        dst = pdf_dir / Path(u).name
        r = g.get(u, dst.stat().st_mtime if dst.exists() else None)
        if r.status_code == 200 and r.content[:4] == b"%PDF":
            if not dst.exists() or dst.read_bytes() != r.content:
                changed += 1
            _save(dst, r)
        elif r.status_code != 304 and not dst.exists():
            missing += 1
    for f, r, n_old, n in new_kml:
        _save(f, r)
        log(f"  {bureau} {f.name}: 点 {n_old} → {n}")
    log(f"  {bureau}: 説明表 {len(pdfs)}（変わった {changed}・取れない {missing}）")
    return {**inv, "pdfs": pdfs, "fetched": date.today().isoformat()}


def refresh(ua: str, inv_path: Path, kml: Path, pdf: Path, done: list[str], mark, log=print) -> list[str]:
    """全局。`done` の局は飛ばす（中断からの再開）。警告の一覧を返す"""
    g, warns = Getter(ua), []
    inv = json.loads(inv_path.read_text(encoding="utf-8"))
    for b in inv:
        if b in done:
            continue
        try:
            inv[b] = refresh_bureau(g, b, inv[b], kml / b, pdf / b, log)
            tmp = inv_path.with_suffix(".part")
            tmp.write_text(json.dumps(inv, ensure_ascii=False, indent=1), encoding="utf-8")
            tmp.replace(inv_path)
        except RuntimeError as e:
            warns.append(f"冠水想定箇所（{b}）は前のデータのまま: {e}")
            log("  ★" + warns[-1])
        mark(b)
    return warns
