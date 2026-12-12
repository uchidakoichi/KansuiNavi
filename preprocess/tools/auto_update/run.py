"""配布データの自動更新（2026-12-13・利用者の依頼「私が関わらずに更新したい」）。

毎晩 launchd から起動し、次のどれかをして終わる:
  - 前の公開から `DUE_DAYS` 日たっていなければ、何もしない
  - 新しい版があれば、夜の時間帯に少しずつ作り直す（1地域ごとに記録。次の晩に続きから）
  - できあがったら検査し、合格なら公開して本番でも確かめる。不合格なら**いまのデータのまま**にして知らせる

★アプリ（コード）には触らない。差し替えるのは kansui-data のデータだけ。
★作業はすべて `ROOT`（/Volumes/4TB/KansuiAuto）の中で行う。ふだんの作業フォルダは読まない・書かない
  （標高タイルのキャッシュだけは共有する）。

    run.py nightly            # launchd から（時間帯の外なら何もしない）
    run.py now                # 時間帯を無視して最後まで
    run.py status             # いまの状態
    run.py approve            # 初回の公開を認め、以後は検査に通れば自動で公開する
    run.py retry / abandon    # 止まった回をやり直す ／ 捨てる（配信中のデータはそのまま）
"""

from __future__ import annotations

import csv
import fcntl
import hashlib
import json
import os
import shutil
import subprocess
import sys
import time
import traceback
from datetime import date, datetime, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import dem  # noqa: E402
import sources as S  # noqa: E402
import validate as V  # noqa: E402
import webmap  # noqa: E402

ROOT = Path(os.environ.get("KANSUI_AUTO_ROOT", "/Volumes/4TB/KansuiAuto"))
REPO = ROOT / "repo"
PRE, WEB = REPO / "preprocess", REPO / "web"
OUT = WEB / "public/data"          # 書き出し先（＝公開の候補）
LIVE = ROOT / "live"               # いま配信しているデータの控え（比較と、戻すときに使う）
STATE = ROOT / "state.json"
CSV = ROOT / "road_kansui_points.csv"
INV = ROOT / "webmap_inventory.json"
OVERRIDE = ROOT / "override.json"

# ★以下はすべて自主基準
DUE_DAYS = 90                      # 前の公開からこの日数は作り直さない（幅員の更新が3か月ごと）
DEM_DAYS = 365                     # 標高タイルの確かめ直し（約82万枚）
WINDOW = (0, 6)                    # 新しい仕事を始めてよい時刻［時］
MAX_TRIES = 3                      # 同じ段で失敗してよい回数（＝晩）
GIVE_UP_DAYS = 14                  # 止まったままこの日数たったら捨てて、新しい版で始め直す
MIN_FREE_GB = 60
PROJECT = os.environ.get("KANSUI_DATA_PROJECT", "kansui-data")
DATA_URL = f"https://{PROJECT}.pages.dev/data"


class Pause(Exception):
    """時間切れ・承認待ち。失敗ではない"""


# ── 状態・記録 ──────────────────────────────────────────────────────
def load_state() -> dict:
    return json.loads(STATE.read_text(encoding="utf-8"))


def save_state(st: dict) -> None:
    tmp = STATE.with_suffix(".part")
    tmp.write_text(json.dumps(st, ensure_ascii=False, indent=1), encoding="utf-8")
    tmp.replace(STATE)


def log(*a) -> None:
    print(datetime.now().strftime("%m-%d %H:%M:%S"), *a, flush=True)


def notify(title: str, body: str) -> None:
    """この Mac の通知と、記録ファイル"""
    log(f"【{title}】{body}")
    with open(ROOT / "通知の記録.txt", "a", encoding="utf-8") as f:
        f.write(f"{datetime.now():%Y-%m-%d %H:%M} 【{title}】{body}\n")
    subprocess.run(["osascript", "-e", "on run a", "-e",
                    "display notification (item 2 of a) with title (item 1 of a)", "-e", "end run",
                    f"冠水ナビのデータ更新: {title}", body[:200]], check=False, capture_output=True)


def config() -> dict:
    import yaml

    return yaml.safe_load((PRE / "config.yaml").read_text(encoding="utf-8"))


# ── 判断（テストする） ─────────────────────────────────────────────────
def is_due(last: str, today: date, days: int = DUE_DAYS) -> bool:
    return today - date.fromisoformat(last) >= timedelta(days=days)


def in_window(now: datetime) -> bool:
    return WINDOW[0] <= now.hour < WINDOW[1]


def override_for(cur: dict, root: Path, fetched: str) -> dict:
    """使うデータの版 → config の上書き"""
    d = cur["osm"]
    o = {f"osm.extracts.{r}.path": str(root / f"external/{r}-{d}.osm.pbf") for r in S.EXTRACTS}
    o["gsi_vector.pmtiles_path"] = str(root / f"pmtiles/{cur['pmtiles']['date']}.pmtiles")
    y = cur["n03"]
    o["boundary.url_template"] = S.N03.replace("{y}", y)
    o["boundary.cache_dir"] = f"data/raw/n03_{y}"
    o["road_kansui.points_csv"] = str(root / CSV.name)

    def jp(s):  # YYYYMMDD → 日本語
        return f"{int(s[:4])}年{int(s[4:6])}月{int(s[6:])}日"

    o["national.sources"] = [
        {"label": "道路・地名（OpenStreetMap）", "date": jp("20" + d)},
        {"label": "道幅・水域（国土地理院）", "date": jp(cur["pmtiles"]["date"])},
        {"label": "標高（国土地理院）", "date": jp(cur["dem"].replace("-", "")) + "確認"},
        {"label": "住所（国土交通省）", "date": f"令和{cur['isj']['label'][1:]}年版"},
        {"label": "冠水想定箇所", "date": jp(fetched.replace("-", "")) + "確認"},
    ]
    if n := cur.get("naisui"):
        o["national.naisui"] = {"date": jp(n["date"]), "munis": n["munis"]}
    return o


def split_pref_gaps(regions: dict, names: list[str], codes: dict[str, set[str]]) -> list[str]:
    """市区町村を並べて分けている県（北海道・鹿児島・沖縄など）で、どの地域にも入らない市区町村"""
    covered: dict[str, set[str]] = {}
    for n in names:
        r = regions[n]
        if r.get("municipality_codes"):
            for p in r["pref_codes"]:
                covered.setdefault(p, set()).update(
                    r["municipality_codes"], r.get("exclude_municipality_codes") or [])
    return sorted(c for p, have in covered.items() for c in codes.get(p, set()) - have if not c.endswith("000"))


# ── 1回ぶんの作り直し ─────────────────────────────────────────────────
class Run:
    def __init__(self, st: dict, windowed: bool):
        self.st, self.r, self.windowed = st, st["run"], windowed
        self.logs = ROOT / "logs" / self.r["id"]
        self.logs.mkdir(parents=True, exist_ok=True)
        self.cfg = config()
        self.ua = self.cfg["tiles"]["user_agent"]

    def save(self) -> None:
        save_state(self.st)

    def stop(self) -> None:
        if self.windowed and not in_window(datetime.now()):
            raise Pause("今夜の時間帯が終わった。続きは次の晩")

    def sh(self, name: str, cmd: list[str], cwd: Path = PRE, hours: float = 4, **env) -> str:
        """1つの処理を流す。出力は記録へ。失敗したら例外"""
        p = self.logs / f"{name}.log"
        e = {**os.environ, "KANSUI_CONFIG_OVERRIDE": str(OVERRIDE), "NK09_POINTS_CSV": str(CSV),
             "NK09_INVENTORY": str(INV), **env}
        e.pop("VIRTUAL_ENV", None)
        with open(p, "w", encoding="utf-8") as f:
            rc = subprocess.run(["nice", "-n", "10", *cmd], cwd=cwd, env=e, stdout=f, stderr=subprocess.STDOUT,
                                stdin=subprocess.DEVNULL, timeout=hours * 3600).returncode
        text = p.read_text(encoding="utf-8", errors="replace")
        if rc != 0:
            tail = " / ".join(x.strip() for x in text.strip().splitlines()[-3:])
            raise RuntimeError(f"{name} が失敗（exit={rc}）: {tail[:400]}")
        return text

    def fetch(self, url: str, dst: Path, size: int | None = None) -> None:
        """大きなファイルの取得（途中から再開）"""
        if dst.exists():
            return
        dst.parent.mkdir(parents=True, exist_ok=True)
        part = dst.with_name(dst.name + ".part")
        subprocess.run(["curl", "-sfL", "-A", self.ua, "--retry", "5", "--retry-delay", "30", "-C", "-",
                        "-o", str(part), url], check=True, timeout=6 * 3600)
        if size and part.stat().st_size != size:
            part.unlink()
            raise RuntimeError(f"大きさが違う: {url}")
        part.replace(dst)

    # -- 段 --
    def prepare(self) -> None:
        free = shutil.disk_usage(ROOT).free / 1e9
        if free < MIN_FREE_GB:
            raise RuntimeError(f"空きが {free:.0f}GB（{MIN_FREE_GB}GB 要る）")
        git = ["git", "-C", str(REPO)]
        if os.environ.get("KANSUI_AUTO_NO_PULL") != "1":
            subprocess.run([*git, "fetch", "-q", "origin"], check=True, timeout=600)
            subprocess.run([*git, "checkout", "-q", "master"], check=True)
            subprocess.run([*git, "reset", "-q", "--hard", "origin/master"], check=True)
        self.r["commit"] = subprocess.run([*git, "rev-parse", "HEAD"], check=True, capture_output=True,
                                          text=True).stdout.strip()
        self.cfg = config()
        # ★前の回の中間生成物を捨てる（特に build は標高タイルの中身を鍵に含まない）
        for d in ("build", "final", "roads", "gsi", "elev"):
            shutil.rmtree(PRE / "data/raw" / d, ignore_errors=True)
            (PRE / "data/raw" / d).mkdir(parents=True)
        clone(LIVE, OUT)
        (OUT / "places.json").unlink(missing_ok=True)  # 2026-12-10 より前のアプリ用。もう読まれない
        shutil.copy2(PRE / "data/manual/road_kansui_points.csv", CSV)
        if not INV.exists():
            shutil.copy2(PRE / "data/manual/nk09_webmap_inventory.json", INV)
        self.sh("npm_ci", ["npm", "ci"], WEB)
        self.sh("npm_build", ["npm", "run", "build"], WEB)
        self.sh("npm_wrangler", ["npm", "ci"], WEB / "tools/wrangler")  # ★版を固定した wrangler
        self.sh("uv_sync", ["uv", "sync", "--locked"])

    def download(self) -> None:
        use = self.r["use"]
        for r in S.EXTRACTS:
            self.stop()
            f = ROOT / f"external/{r}-{use['osm']}.osm.pbf"
            if f.exists():
                continue
            u = f"{S.GEOFABRIK}/{r}/{f.name}"
            md5 = subprocess.run(["curl", "-sfL", "-A", self.ua, u + ".md5"], check=True, capture_output=True,
                                 text=True, timeout=300).stdout.split()[0]
            tmp = f.with_name(f.name + ".unchecked")
            self.fetch(u, tmp)
            if hashlib.file_digest(open(tmp, "rb"), "md5").hexdigest() != md5:
                tmp.unlink()
                raise RuntimeError(f"MD5 が違う: {u}")
            tmp.replace(f)
        self.stop()
        self.fetch(S.PMTILES, ROOT / f"pmtiles/{use['pmtiles']['date']}.pmtiles", use["pmtiles"]["bytes"])
        isj = ROOT / f"isj/{use['isj']['label']}"
        n03 = PRE / f"data/raw/n03_{use['n03']}"
        for i in range(1, 48):
            p = f"{i:02d}"
            for v in (use["isj"]["block"], use["isj"]["town"]):
                f = isj / f"{p}000-{v}.zip"
                if not f.exists():
                    time.sleep(1)
                    self.fetch(S.ISJ.format(v=v, pref=p), f)
            u = S.N03.format(y=use["n03"], pref=p)
            f = n03 / Path(u).name
            if not f.exists():
                time.sleep(1)
                self.fetch(u, f)

    def flood_points(self) -> None:
        """冠水想定箇所（Webマップ）。★取れない局は前のまま続ける"""
        done = self.r.setdefault("bureaus", [])

        def mark(b):
            done.append(b)
            self.save()
            self.stop()

        c = PRE / "data/cache"
        self.r["warnings"] += webmap.refresh(self.ua, INV, c / "nk09_kml", c / "nk09_pdf", done, mark, log)
        self.st["flood_checked"] = date.today().isoformat()
        write_json(OVERRIDE, override_for(self.r["use"], ROOT, self.st["flood_checked"]))

    def elevation(self) -> None:
        if not is_due(self.st["current"]["dem"], date.today(), DEM_DAYS):
            return
        d = self.r.setdefault("dem", {"cursor": "", "counts": {}})

        def mark(key, counts):
            d.update(cursor=key, counts=counts)
            self.save()

        dem.refresh(self.ua, PRE / "data/cache/xyz/xyz", d["cursor"], d["counts"], mark, self.stop, log)
        self.r["use"]["dem"] = date.today().isoformat()
        log(f"標高タイル: {d['counts']}")

    def check_boundary(self) -> None:
        """新しい境界データで、どの地域にも入らない市区町村が出ないか"""
        code = ("import json,sys;from pathlib import Path;from kansui import boundary as B;"
                "from kansui.region import N03_CODE;"
                "print(json.dumps({p:sorted(set(B.to_geodataframe(B.read_zip(next(Path(sys.argv[1]).glob("
                "f'N03-*_{p}_GML.zip'))))[N03_CODE].dropna().astype(str))) for p in sys.argv[2].split(',')}))")
        names = self.cfg["national"]["regions"]
        prefs = sorted({p for n in names for p in self.cfg["regions"][n]["pref_codes"]
                        if self.cfg["regions"][n].get("municipality_codes")})
        use, cur = self.r["use"], self.st["current"]
        if use["n03"] == cur["n03"]:
            return
        out = self.sh("boundary", ["uv", "run", "python", "-c", code, f"data/raw/n03_{use['n03']}", ",".join(prefs)])
        codes = {k: set(v) for k, v in json.loads(out.strip().splitlines()[-1]).items()}
        if gaps := split_pref_gaps(self.cfg["regions"], names, codes):
            # ★合併などで市区町村コードが変わった。地域の分け方（config.yaml の regions）を直すまで前の版を使う
            self.r["warnings"].append(f"市区町村の境界は {cur['n03']} 年版のまま（{use['n03']} 年版で増えたコード: {gaps[:10]}）")
            use["n03"] = cur["n03"]
            write_json(OVERRIDE, override_for(use, ROOT, self.st["flood_checked"]))

    def regions(self) -> None:
        done = self.r.setdefault("regions", [])
        for n in self.cfg["national"]["regions"]:
            if n in done:
                continue
            self.stop()
            t = time.time()
            for step, tool in (("roads", "p2_extract_roads"), ("width", "fetch_gsi_width"),
                               ("build", "build_region"), ("elev", "node_elevation")):
                self.sh(f"{n}_{step}", ["uv", "run", "python", f"tools/{tool}.py"], KANSUI_REGION=n)
            done.append(n)
            self.save()
            log(f"{n} できた（{(time.time() - t) / 60:.0f}分・{len(done)}/{len(self.cfg['national']['regions'])}）")

    def export(self) -> None:
        py = ["uv", "run", "--locked", "--group", "flood", "python"]
        c = PRE / "data/raw/nk09_webmap"
        c.mkdir(parents=True, exist_ok=True)
        self.sh("flood_kml", [*py, "tools/nk09_webmap/parse_kml.py"])
        self.sh("flood_points", [*py, "tools/nk09_webmap/build_points_webmap.py"])
        self.sh("export", ["uv", "run", "python", "tools/export_national.py"])
        self.sh("places", ["uv", "run", "python", "tools/build_places.py"])
        v = self.r["use"]["isj"]["label"]
        if v != self.st["current"]["isj"]["label"]:
            self.sh("addresses", ["uv", "run", "python", "tools/build_addresses.py", "--src", str(ROOT / f"isj/{v}"),
                                  "--version", v])
            # ★1つ前の版は残す（開いたままのアプリが読む）。それより古いものは消す
            for d in (OUT / "addr").iterdir():
                if d.name not in (v, self.st["current"]["isj"]["label"]):
                    shutil.rmtree(d)

    def stats(self) -> dict:
        code = ("import json,sys;from pathlib import Path;sys.path.insert(0,'tools/auto_update');import validate as V;"
                "print(json.dumps({p.stem:V.region_stats(p) for p in sorted(Path(sys.argv[1]).glob('*.parquet'))}))")
        return json.loads(self.sh("stats", ["uv", "run", "python", "-c", code, "data/raw/final"]).strip().splitlines()[-1])

    def routes(self, data: Path) -> list[dict]:
        out = self.sh(f"routes_{data.name}", ["node", "tools/route_check.mjs", str(data),
                                             str(PRE / "tools/auto_update/routes.json")], WEB, 1)
        return json.loads(out.strip().splitlines()[-1])

    def validate(self) -> None:
        new = self.stats()
        ng = V.check_all(LIVE, OUT, json.loads((ROOT / "live_stats.json").read_text()), new)
        ng += V.route_problems(self.routes(LIVE), self.routes(OUT))
        write_json(self.logs / "stats.json", new)
        (self.logs / "検査の結果.txt").write_text("\n".join(ng) or "合格", encoding="utf-8")
        if ng:
            raise RuntimeError(f"検査に落ちた（{len(ng)}件）。配信中のデータはそのまま: " + " ／ ".join(ng[:5]))

    def publish(self) -> None:
        if not self.st["auto_publish"]:
            raise Pause("検査に合格。初回なので公開の承認を待っている")
        try:
            self.deploy(OUT)
            self.verify(OUT)
        except Exception as e:
            log(f"★公開に失敗。前のデータに戻す: {e}")
            try:
                self.deploy(LIVE)
                self.verify(LIVE)
            except Exception as e2:
                raise RuntimeError(f"★★公開に失敗し、戻すのにも失敗した。本番を確かめること: {e} ／ {e2}") from e
            raise RuntimeError(f"公開に失敗したので前のデータに戻した: {e}") from e

    def deploy(self, data: Path) -> None:
        self.sh(f"deploy_{data.name}", ["bash", "tools/deploy-data.sh"], WEB, 2, KANSUI_DATA_PROJECT=PROJECT,
                KANSUI_DATA_DIR=str(data), KANSUI_DATA_FORCE="1")

    def verify(self, data: Path) -> None:
        """本番から取り直して、手元と1バイトも違わないことを確かめる（全区画ではなく抜き取り）"""
        meshes = sorted((data / "mesh").iterdir())
        pick = [p for p in data.iterdir() if p.is_file()] + meshes[:: max(1, len(meshes) // 40)]
        pick += sorted((data / "addr").rglob("*.gz"))[::400]
        pick.sort(key=lambda p: p.name != "index.json")
        s, bad = S.session(self.ua), []
        for attempt in range(10):
            bad = []
            for p in pick:
                r = s.get(f"{DATA_URL}/{p.relative_to(data)}", params={"check": str(time.time())}, timeout=120)
                if not r.ok or r.content != p.read_bytes():
                    bad.append(str(p.relative_to(data)))
                    if attempt < 9:
                        break  # まだ行き渡っていない。待ってもう一度
            if not bad:
                return
            time.sleep(60)
        raise RuntimeError(f"本番の中身が手元と違う: {bad[:5]}")

    def finish(self) -> None:
        clone(OUT, LIVE)
        shutil.copy2(self.logs / "stats.json", ROOT / "live_stats.json")
        use = self.r["use"]
        self.st["current"] = use
        self.st["last_success"] = date.today().isoformat()
        for d, keep in ((ROOT / "external", f"-{use['osm']}."), (ROOT / "pmtiles", use["pmtiles"]["date"])):
            for f in d.iterdir():
                if keep not in f.name:
                    f.unlink()

    STAGES = ("prepare", "download", "check_boundary", "elevation", "flood_points", "regions", "export",
              "validate", "publish", "finish")

    def go(self) -> None:
        for name in self.STAGES:
            if name in self.r["done"]:
                continue
            if name != "finish":  # ★公開した後の片付けは時間帯に関わらず終わらせる
                self.stop()
            log(f"── {name}")
            self.r["stage"] = name
            self.save()
            getattr(self, name)()
            self.r["done"].append(name)
            self.r["tries"] = 0
            self.save()


def write_json(p: Path, x) -> None:
    p.write_text(json.dumps(x, ensure_ascii=False, indent=1), encoding="utf-8")


def clone(src: Path, dst: Path) -> None:
    """フォルダを丸ごと写す（APFS の複製なので場所を取らない）。できてから入れ替える"""
    tmp, old = dst.with_name(dst.name + ".new"), dst.with_name(dst.name + ".old")
    for d in (tmp, old):
        shutil.rmtree(d, ignore_errors=True)
    subprocess.run(["cp", "-cR", str(src), str(tmp)], check=True)
    if dst.exists():
        dst.rename(old)
    tmp.rename(dst)
    shutil.rmtree(old, ignore_errors=True)


def watch_manual(st: dict, ua: str) -> None:
    """手作業の資料（関東の PDF・高潮の一覧）が変わったら知らせる（自動では読み取らない）"""
    with open(PRE / "data/manual/road_kansui_points.csv", encoding="utf-8") as f:
        urls = sorted({r["src_url"] for r in csv.DictReader(f) if "ktr.mlit.go.jp" in r["src_url"]})
    now = S.signature(ua, urls)
    old = st.get("manual", {})
    if ch := [u for u in urls if u in old and old[u] != now[u]]:
        notify("手作業が要る資料が変わりました", "関東の冠水想定箇所の PDF: " + " ".join(ch))
    st["manual"] = now


def start(st: dict) -> bool:
    """新しい版があれば回を始める"""
    ua = config()["tiles"]["user_agent"]
    now = S.latest(ua, st["current"])
    watch_manual(st, ua)
    st["checked"] = date.today().isoformat()
    what = S.newer(st["current"], now)
    log(f"新しい版: {what or 'なし'}")
    if what:
        st["run"] = {"id": datetime.now().strftime("%Y%m%d"), "started": date.today().isoformat(), "what": what,
                     "use": {**st["current"], **now}, "done": [], "tries": 0, "warnings": []}
        write_json(OVERRIDE, override_for(st["run"]["use"], ROOT, st["flood_checked"]))
    save_state(st)
    return bool(what)


def step(windowed: bool) -> int:
    st = load_state()
    r = st.get("run")
    if r and r.get("blocked"):
        if not is_due(r["blocked"], date.today(), GIVE_UP_DAYS):
            return 0
        notify("作り直しを捨てて始め直します", f"{r['stage']} で {GIVE_UP_DAYS} 日止まっていたため")
        st["run"] = r = None
    if not r:
        if windowed and not is_due(st["last_success"], date.today()):
            return 0
        # ★公開元を調べるのは1日1回まで。調べられなければ次の晩（配信は変わらない）
        if not start(st):
            return 0
    run = Run(st, windowed)
    try:
        run.go()
    except Pause as e:
        log(str(e))
        if run.r["stage"] == "publish" and not run.r.get("told"):
            notify("公開の確認待ち", str(e))
            run.r["told"] = True
        run.save()
        return 0
    except Exception as e:
        traceback.print_exc()
        run.r["tries"] += 1
        # 検査に落ちたもの・公開の失敗は、同じことを繰り返しても変わらないのですぐ止める
        if run.r["tries"] >= MAX_TRIES or run.r["stage"] in ("validate", "publish"):
            run.r["blocked"] = date.today().isoformat()
            notify("止まりました（配信中のデータはそのまま）", f"{run.r['stage']}: {e}")
        else:
            log(f"★{run.r['stage']} が失敗（{run.r['tries']}/{MAX_TRIES}）。次の晩にもう一度: {e}")
        run.save()
        return 1
    warn = "".join(f"\n注意: {w}" for w in run.r["warnings"])
    notify("新しいデータを公開しました", "・".join(x["date"] for x in json.loads(OVERRIDE.read_text())["national.sources"][:2]) + " 時点" + warn)
    st["run"] = None
    save_state(st)
    return 0


def status() -> None:
    st = load_state()
    r = st.get("run")
    print(f"前回の公開: {st['last_success']} ／ 自動公開: {'する' if st['auto_publish'] else 'しない（承認待ち）'}")
    if r:
        n = len(config()["national"]["regions"])
        print(f"作業中: {r['id']} の回 ／ 段 {r.get('stage')} ／ 地域 {len(r.get('regions', []))}/{n}"
              + (f" ／ ★止まっている（{r['blocked']}）" if r.get("blocked") else ""))
        for w in r["warnings"]:
            print("注意:", w)
    else:
        nxt = date.fromisoformat(st["last_success"]) + timedelta(days=DUE_DAYS)
        print(f"次に調べる日: {nxt}")


def main(argv: list[str]) -> int:
    cmd = argv[0] if argv else "status"
    if cmd == "status":
        status()
        return 0
    if cmd == "nightly" and not in_window(datetime.now()):
        return 0
    lock = open(ROOT / "lock", "w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        log("別の更新が動いている")
        return 0
    if cmd in ("approve", "retry", "abandon"):
        st = load_state()
        if cmd == "approve":
            st["auto_publish"] = True
        elif cmd == "abandon":
            st["run"] = None
        elif st.get("run"):
            st["run"].pop("blocked", None)
            st["run"]["tries"] = 0
            if st["run"]["stage"] == "publish":  # 検査からやり直す
                st["run"]["done"] = [x for x in st["run"]["done"] if x != "validate"]
        save_state(st)
        status()
        return 0
    if cmd not in ("nightly", "now"):
        print(__doc__)
        return 2
    try:
        return step(windowed=cmd == "nightly")
    except Exception as e:  # 公開元を調べる段での失敗など。配信には影響しない
        traceback.print_exc()
        st = load_state()
        st["check_failures"] = st.get("check_failures", 0) + 1
        if st["check_failures"] % 7 == 0:
            notify("公開元を調べられません", f"{st['check_failures']} 晩続けて失敗: {e}")
        save_state(st)
        return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
