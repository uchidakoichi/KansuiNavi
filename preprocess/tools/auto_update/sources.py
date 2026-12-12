"""公開元に新しい版があるかを調べる（取得はしない。HEAD と小さな CSV だけ）。

公式の更新の案内（2026-12-13 確認）:
  OSM      … Geofabrik の地方別の抽出（ほぼ毎日）https://download.geofabrik.de/asia/japan.html
  幅員・水域 … 国土地理院 最適化ベクトルタイル PMTiles（3か月ごと）https://github.com/gsi-cyberjapan/optimal_bvmap
  住所      … 国土交通省 位置参照情報（街区レベルは毎年1回）https://nlftp.mlit.go.jp/isj/
  境界      … 国土数値情報 N03 https://nlftp.mlit.go.jp/ksj/
  内水      … ハザードマップポータル 掲載市町村一覧 naisui.csv
"""

from __future__ import annotations

import csv
import io
import re
import time
from email.utils import parsedate_to_datetime

import requests

EXTRACTS = ("hokkaido", "tohoku", "kanto", "chubu", "kansai", "chugoku", "shikoku", "kyushu")
GEOFABRIK = "https://download.geofabrik.de/asia/japan"
PMTILES = "https://cyberjapandata.gsi.go.jp/xyz/optimal_bvmap-v1/optimal_bvmap-v1.pmtiles"
ISJ = "https://nlftp.mlit.go.jp/isj/dls/data/{v}/{pref}000-{v}.zip"
N03 = "https://nlftp.mlit.go.jp/ksj/gml/data/N03/N03-{y}/N03-{y}0101_{pref}_GML.zip"
NAISUI = "https://disaportal.gsi.go.jp/hazardmap/copyright/csv/naisui.csv"


def session(ua: str) -> requests.Session:
    s = requests.Session()
    s.headers["User-Agent"] = ua
    return s


def head(s: requests.Session, url: str) -> requests.Response:
    time.sleep(1)
    return s.head(url, timeout=60, allow_redirects=True)


def http_date(r: requests.Response) -> str:
    """Last-Modified → YYYYMMDD（無ければ空）"""
    lm = r.headers.get("Last-Modified")
    return parsedate_to_datetime(lm).strftime("%Y%m%d") if lm else ""


def osm_date(urls: list[str]) -> str:
    """転送先のファイル名の日付（YYMMDD）。★8地方がそろった日だけ使う（境目の食い違いを減らす）"""
    ds = {m.group(1) if (m := re.search(r"-(\d{6})\.osm\.pbf$", u)) else "" for u in urls}
    return ds.pop() if len(ds) == 1 and "" not in ds else ""


def isj_next(v: dict) -> dict:
    """次の版の番号。街区 24.0a・大字 19.0b・R7 → 25.0a・20.0b・R8（毎年1つずつ進む）"""
    a, b = int(v["block"].split(".")[0]) + 1, int(v["town"].split(".")[0]) + 1
    return {"block": f"{a}.0a", "town": f"{b}.0b", "label": f"R{int(v['label'][1:]) + 1}"}


def parse_naisui(data: bytes) -> list[list[str]]:
    """naisui.csv → [[都道府県, 市町村], …]。（…周辺）のような一部だけの行は、同じ市があれば畳む"""
    out: list[list[str]] = []
    for r in csv.reader(io.StringIO(data.decode("utf-8-sig"))):
        if len(r) < 4 or not re.search(r"[都道府県]$", r[2]):
            continue
        x = [r[2].strip(), re.sub(r"（.*?）$", "", r[3].strip())]
        if x[1] and x not in out:
            out.append(x)
    return out


def latest(ua: str, cur: dict) -> dict:
    """いまの公開元の版。cur は使っている版（isj・n03 の次の版を探すため）。★確かめられないものは入れない"""
    s, out = session(ua), {}
    urls = [head(s, f"{GEOFABRIK}/{r}/{r}-latest.osm.pbf").url for r in EXTRACTS]
    if d := osm_date(urls):
        out["osm"] = d
    r = head(s, PMTILES)
    if r.ok and http_date(r):
        out["pmtiles"] = {"date": http_date(r), "bytes": int(r.headers["Content-Length"])}
    nx = isj_next(cur["isj"])
    if all(head(s, ISJ.format(v=nx[k], pref="47")).status_code == 200 for k in ("block", "town")):
        out["isj"] = nx
    y = int(cur["n03"]) + 1
    if head(s, N03.format(y=y, pref="47")).status_code == 200:
        out["n03"] = str(y)
    r = s.get(NAISUI, timeout=60)
    if r.ok and http_date(r):
        out["naisui"] = {"date": http_date(r), "munis": parse_naisui(r.content)}
    return out


def newer(cur: dict, now: dict) -> list[str]:
    """作り直すきっかけになる新しい版。★内水の一覧だけでは作り直さない（次の回に一緒に入る）"""
    out = []
    if now.get("osm", "") > cur["osm"]:
        out.append("osm")
    if now.get("pmtiles", {}).get("date", "") > cur["pmtiles"]["date"]:
        out.append("pmtiles")
    return out + [k for k in ("isj", "n03") if k in now]


def signature(ua: str, urls: list[str]) -> dict[str, str]:
    """手作業の資料（関東の PDF）が変わったかを見るための印"""
    s = session(ua)
    out = {}
    for u in urls:
        r = head(s, u)
        out[u] = f"{r.headers.get('Content-Length', '')}/{r.headers.get('Last-Modified', '')}" if r.ok else f"HTTP {r.status_code}"
    return out
