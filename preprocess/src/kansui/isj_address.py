"""住所検索のデータを、国土交通省の位置参照情報（令和7年版）から作る（2026-12-10、利用者判断で NK-12 を見直し）。

SafeRoute（~/Developer/SafeRoute/tools/build/addresses.py）から移植。中身・形式は同じ。入口は tools/build_addresses.py。

元のファイル（<作業の場所>/raw/isj/<版>/ の zip。都道府県ごと。CSV は Shift_JIS）:
  <都道府県コード>000-<街区の版>.zip      街区レベル（「〇〇町△丁目□番」の代表点。都市計画区域相当の範囲だけ）
  <都道府県コード>000-<町丁目の版>.zip    大字・町丁目レベル（全国。〇〇町△丁目の代表点）
出典: 「位置参照情報ダウンロードサービス」（国土交通省）https://nlftp.mlit.go.jp/isj/
（利用規約は政府標準利用規約 第2.0版に準拠。加工したことを書く）

出力（<out>/addr/<版>/。版ごとに置き場所を分け、中身は変えない）:
  towns.json.gz        町字（大字・町丁目）の一覧。市区町村、名前、代表点、街区のファイルがあるか
  b/<市区町村コード>.json.gz   その市区町村の街区（町字の番号・街区符号または地番・住居表示か・代表点）
<out>/addr.json（中身が変わる。キャッシュしない）: 今の版の名前と出典。
"""
import csv
import glob
import gzip
import io
import json
import os
import re
import zipfile
from collections import OrderedDict

FORMAT_VERSION = 1
SOURCE = "「位置参照情報ダウンロードサービス」（国土交通省）（https://nlftp.mlit.go.jp/isj/）を加工して作成"


def _csv_rows(zip_path):
    z = zipfile.ZipFile(zip_path)
    names = [n for n in z.namelist() if n.lower().endswith(".csv")]
    if len(names) != 1:
        raise ValueError("%s に CSV が %d 個あります" % (zip_path, len(names)))
    with z.open(names[0]) as f:
        r = csv.reader(io.TextIOWrapper(f, encoding="cp932", newline=""))
        header = next(r)
        for row in r:
            yield dict(zip(header, row))


def _deg(v):
    return int(round(float(v) * 1e5))


def gz(obj) -> bytes:
    raw = json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return gzip.compress(raw, compresslevel=9, mtime=0)


def _match_muni(muni_code, pref, muni):
    """街区レベルの (都道府県名, 市区町村名) を、町丁目レベルの名前に合わせる。合わなければ None。

    元のデータに、都道府県名の後ろに数字が付いた行（「東京都1」）や、郡の名前が無い行（「当別町」と
    「石狩郡当別町」）があるため、数字を除き、同じ都道府県で名前の終わりが同じものが 1 つだけならそれにする。
    """
    if (pref, muni) in muni_code:
        return (pref, muni)
    pref = re.sub(r"\d+$", "", pref)
    if (pref, muni) in muni_code:
        return (pref, muni)
    same = [k for k in muni_code if k[0] == pref and k[1].endswith(muni)]
    return same[0] if len(same) == 1 else None


def read_isj(src_dir):
    """元の zip を読み、(towns, blocks) を返す。

    towns: OrderedDict (都道府県名, 市区町村名, 町字) → {"code": 市区町村コード, "lat", "lon"（1e5 倍の整数、無ければ None）}
    blocks: dict 市区町村コード → [(町字, 街区符号・地番, 住居表示なら 1, lat, lon)]
    街区の行は代表フラグが 1 のものだけ使う。町丁目レベルに無い町字は、街区の代表点の平均を町字の点にする。
    """
    towns = OrderedDict()
    muni_code = {}
    for path in sorted(glob.glob(os.path.join(src_dir, "*000-*.zip"))):
        rows = _csv_rows(path)
        first = next(rows, None)
        if first is None or "大字町丁目名" not in first:
            continue  # 街区レベルは後で
        for row in [first] + list(rows):
            key = (row["都道府県名"], row["市区町村名"], row["大字町丁目名"])
            muni_code[key[:2]] = row["市区町村コード"]
            if key not in towns:
                towns[key] = {"code": row["市区町村コード"], "lat": _deg(row["緯度"]), "lon": _deg(row["経度"])}
    blocks = {}
    sums = {}
    unknown = set()
    for path in sorted(glob.glob(os.path.join(src_dir, "*000-*.zip"))):
        rows = _csv_rows(path)
        first = next(rows, None)
        if first is None or "街区符号・地番" not in first:
            continue
        for row in [first] + list(rows):
            if row["代表フラグ"] != "1":
                continue
            muni = _match_muni(muni_code, row["都道府県名"], row["市区町村名"])
            if muni is None:
                unknown.add((row["都道府県名"], row["市区町村名"]))
                continue
            code = muni_code[muni]
            town = row["大字・丁目名"]
            lat, lon = _deg(row["緯度"]), _deg(row["経度"])
            blocks.setdefault(code, []).append((town, row["街区符号・地番"], 1 if row["住居表示フラグ"] == "1" else 0, lat, lon))
            s = sums.setdefault(muni + (town,), [0, 0, 0, code])
            s[0] += lat
            s[1] += lon
            s[2] += 1
    for key, (slat, slon, n, code) in sums.items():
        if key not in towns:
            towns[key] = {"code": code, "lat": int(round(slat / n)), "lon": int(round(slon / n))}
    return towns, blocks, sorted(unknown)


def build_addresses(src_dir, version):
    """(files, stats)。files は addr/<版>/ からの相対の名前 → gzip したバイト列。"""
    towns, blocks, unknown = read_isj(src_dir)
    munis = OrderedDict()
    for (pref, muni, _), t in towns.items():
        munis.setdefault((pref, muni), t["code"])
    mlist = list(munis)
    mi = {m: i for i, m in enumerate(mlist)}
    tw = {"formatVersion": FORMAT_VERSION, "version": version, "source": SOURCE,
          "pref": [m[0] for m in mlist], "muni": [m[1] for m in mlist],
          "code": [munis[m] for m in mlist], "blocks": [1 if munis[m] in blocks else 0 for m in mlist],
          "town": [], "m": [], "lat": [], "lon": []}
    for (pref, muni, town), t in towns.items():
        tw["town"].append(town)
        tw["m"].append(mi[(pref, muni)])
        tw["lat"].append(t["lat"])
        tw["lon"].append(t["lon"])
    files = {"towns.json.gz": gz(tw)}
    nblocks = 0
    for code, rows in blocks.items():
        names = list(OrderedDict.fromkeys(r[0] for r in rows))
        ti = {n: i for i, n in enumerate(names)}
        files["b/%s.json.gz" % code] = gz({
            "formatVersion": FORMAT_VERSION, "code": code, "towns": names,
            "t": [ti[r[0]] for r in rows], "b": [r[1] for r in rows], "h": [r[2] for r in rows],
            "lat": [r[3] for r in rows], "lon": [r[4] for r in rows]})
        nblocks += len(rows)
    stats = {"towns": len(tw["town"]), "munis": len(mlist), "block_files": len(blocks), "blocks": nblocks,
             "unknown_munis": unknown}
    return files, stats


def write_addresses(files, out_dir, version):
    """addr/<版>/ に書いてから addr.json を置き換える（版の置き場所が既にあれば止まる）。"""
    base = os.path.join(out_dir, "addr", version)
    if os.path.exists(base):
        raise FileExistsError("%s は既にあります（版を変えるか、消してから作る）" % base)
    part = base + ".part"
    if os.path.exists(part):
        import shutil
        shutil.rmtree(part)
    for name, data in files.items():
        p = os.path.join(part, name)
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p, "wb") as f:
            f.write(data)
    os.replace(part, base)
    tmp = os.path.join(out_dir, "addr.json.tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump({"formatVersion": FORMAT_VERSION, "version": version, "source": SOURCE}, f, ensure_ascii=False)
    os.replace(tmp, os.path.join(out_dir, "addr.json"))
