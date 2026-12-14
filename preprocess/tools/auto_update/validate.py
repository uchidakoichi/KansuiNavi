"""公開してよいかの検査。問題の一覧（空なら合格）を返す。

★しきい値はすべて**自主基準**（公式の根拠は無い）。OSM の3か月ぶんの自然な増減は通し、
  地域の欠け・取り違え・属性名の変更のような事故は止める、という大きさに置いた。
"""

from __future__ import annotations

import gzip
import json
from collections import Counter
from pathlib import Path

from webmap import allowed

MAX_FILE = 25 * 1024 * 1024
MAX_FILES = 20_000


def ratio_ng(name: str, old: float, new: float, lo: float, hi: float) -> list[str]:
    if old and not lo <= new / old <= hi:
        return [f"{name}: {old:,.0f} → {new:,.0f}（{new / old - 1:+.1%}）"]
    return []


def index_problems(old: dict, new: dict) -> list[str]:
    ng = []
    for k in ("format", "origin", "coordScale", "timeScale", "scoreScale", "narrowScale", "elevScale", "meshLevel"):
        if old[k] != new[k]:
            ng.append(f"index.json の {k} が変わった: {old[k]} → {new[k]}")
    if set(old["regions"]) != set(new["regions"]):
        ng.append(f"地域が違う: {sorted(set(old['regions']) ^ set(new['regions']))}")
    lost = set(old["meshes"]) - set(new["meshes"])
    if len(lost) > len(old["meshes"]) * 0.005:
        ng.append(f"無くなった区画が {len(lost)} 枚")

    def edges(d):
        c: Counter = Counter()
        for m, v in d["meshes"].items():
            c[m[:4]] += v["edges"]
        return c

    a, b = edges(old), edges(new)
    ng += ratio_ng("道路の区間の総数", sum(a.values()), sum(b.values()), 0.98, 1.06)
    for k, n in a.items():
        if n >= 5000:
            ng += ratio_ng(f"1次メッシュ {k} の道路", n, b[k], 0.90, 1.25)
    for k in ("main_share", "components_share", "components_no_underpass_share"):
        o, n = old["connectivity"][k], new["connectivity"][k]
        if n < o - 0.01:
            ng.append(f"道路のつながり {k}: {o:.2%} → {n:.2%}")
    if not 20 <= new["vmaxMps"] <= 45:
        ng.append(f"最高速度がおかしい: {new['vmaxMps'] * 3.6:.0f}km/h")
    if not new.get("builtAt"):
        ng.append("builtAt が無い")
    return ng


def region_stats(path: Path) -> dict:
    """地域の最終表の要約（標高・幅員が黙って抜けていないかを見る）"""
    import pandas as pd

    d = pd.read_parquet(path, columns=["s_topo", "state", "narrow", "dem_low"])
    topo = d["state"] == "topo"
    return {"rows": len(d), "nodata": float(d.loc[topo, "s_topo"].isna().mean()),
            "underpass": int((d["state"] == "underpass").sum()),
            "narrow": float(d["narrow"].mean()), "narrow_kinds": int(d["narrow"].round(4).nunique()),
            "risk": float(d["s_topo"].mean()), "dem_low": float(d["dem_low"].mean())}


def region_problems(old: dict, new: dict) -> list[str]:
    ng = []
    for r, o in old.items():
        n = new.get(r)
        if not n:
            ng.append(f"{r}: 最終表が無い")
            continue
        ng += ratio_ng(f"{r} の道路", o["rows"], n["rows"], 0.92, 1.20)
        if n["nodata"] > o["nodata"] + 0.005:
            ng.append(f"{r} の標高なし: {o['nodata']:.2%} → {n['nodata']:.2%}")
        if o["underpass"] >= 200:
            ng += ratio_ng(f"{r} のアンダーパス", o["underpass"], n["underpass"], 0.7, 1.4)
        if abs(n["narrow"] - o["narrow"]) > 0.03:
            ng.append(f"{r} の道幅の平均: {o['narrow']:.3f} → {n['narrow']:.3f}")
        if abs(n["risk"] - o["risk"]) > 0.03:
            ng.append(f"{r} の地形スコアの平均: {o['risk']:.3f} → {n['risk']:.3f}")
        if n["dem_low"] > o["dem_low"] + 0.03:
            ng.append(f"{r} の10mメッシュの割合: {o['dem_low']:.2%} → {n['dem_low']:.2%}")
    return ng


def places_problems(old: dict, new: dict) -> list[str]:
    def kinds(p):
        c = Counter(p["k"])
        return {k: c[i] for i, k in enumerate(p["kinds"])}

    a, b = kinds(old), kinds(new)
    ng = []
    for k, n in a.items():
        if n >= 500:
            ng += ratio_ng(f"検索の{k}", n, b.get(k, 0), 0.9, 1.3)
    return ng


def kansui_problems(old: dict, new: dict) -> list[str]:
    a, b = (Counter(x["tier"] for x in d["items"]) for d in (old, new))
    bad = [x["id"] for x in new["items"] if x["src"].get("url") and not (allowed(x["src"]["url"]) and x["src"]["url"].startswith("https://"))]
    return ([f"説明表のリンクが国の機関のサイトの https ではない: {bad[:3]}"] if bad else []) + (ratio_ng("冠水想定箇所（全部）", sum(a.values()), sum(b.values()), 0.95, 1.2)
            + ratio_ng("冠水想定箇所（確定）", a["confirmed"], b["confirmed"], 0.93, 1.2))


def file_problems(d: Path, index: dict) -> list[str]:
    ng, files = [], [p for p in d.rglob("*") if p.is_file()]
    if len(files) + 2 > MAX_FILES:
        ng.append(f"ファイルが多すぎる: {len(files)}")
    ng += [f"25MiB を超える: {p.name}" for p in files if p.stat().st_size >= MAX_FILE]
    for m, v in index["meshes"].items():
        p = d / "mesh" / f"{m}.bin.gz"
        try:
            ok = len(gzip.decompress(p.read_bytes())) == v["bytes"]
        except (OSError, EOFError):
            ok = False
        if not ok:
            ng.append(f"区画 {m} が壊れている")
    have = {p.name.split(".")[0] for p in (d / "mesh").iterdir()}
    if extra := have - set(index["meshes"]):
        ng.append(f"index に無い区画のファイル: {len(extra)}")
    for n in ("places.json.gz", "road_kansui.json", "addr.json", "naisui_fujisawa.json"):
        if not (d / n).exists():
            ng.append(f"{n} が無い")
    return ng


def route_problems(old: list[dict], new: list[dict]) -> list[str]:
    ng, n_far = [], 0
    for o, n in zip(old, new, strict=True):
        if o["ok"] and not n["ok"]:
            ng.append(f"ルートが引けなくなった: {o['label']}（{n.get('reason', '')}）")
        elif o["ok"] and not 0.7 <= n["seconds"] / o["seconds"] <= 1.4:
            ng.append(f"所要時間が大きく変わった: {o['label']} {o['seconds'] / 60:.0f}分 → {n['seconds'] / 60:.0f}分")
        elif o["ok"] and abs(n["seconds"] / o["seconds"] - 1) > 0.1:
            n_far += 1
    if n_far > len(old) * 0.2:
        ng.append(f"所要時間が1割以上変わったルートが {n_far}/{len(old)} 本")
    return ng


def load(d: Path, name: str) -> dict:
    b = (d / name).read_bytes()
    return json.loads(gzip.decompress(b) if name.endswith(".gz") else b)


def check_all(old: Path, new: Path, old_stats: dict, new_stats: dict) -> list[str]:
    oi, ni = load(old, "index.json"), load(new, "index.json")
    return (index_problems(oi, ni) + region_problems(old_stats, new_stats) + file_problems(new, ni)
            + places_problems(load(old, "places.json.gz"), load(new, "places.json.gz"))
            + kansui_problems(load(old, "road_kansui.json"), load(new, "road_kansui.json")))
