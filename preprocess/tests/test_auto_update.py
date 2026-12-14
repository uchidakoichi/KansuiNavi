"""自動更新（tools/auto_update）の判断の部分"""
import copy
import sys
from datetime import date, datetime
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools/auto_update"))
import dem  # noqa: E402
import run as R  # noqa: E402
import sources as S  # noqa: E402
import validate as V  # noqa: E402
import webmap as W  # noqa: E402

CUR = {"osm": "260922", "pmtiles": {"date": "20260917", "bytes": 1}, "n03": "2026", "dem": "2026-09-27",
       "isj": {"block": "24.0a", "town": "19.0b", "label": "R7"}}


def test_due_and_window():
    assert not R.is_due("2026-12-13", date(2027, 3, 12))
    assert R.is_due("2026-12-13", date(2027, 3, 13))
    assert R.in_window(datetime(2026, 12, 13, 5, 59))
    assert not R.in_window(datetime(2026, 12, 13, 6, 0))


def test_osm_date_needs_all_regions_on_the_same_day():
    u = "https://x/{}-{}.osm.pbf"
    assert S.osm_date([u.format("kanto", "261211"), u.format("kansai", "261211")]) == "261211"
    assert S.osm_date([u.format("kanto", "261211"), u.format("kansai", "261210")]) == ""
    assert S.osm_date(["https://x/kanto-latest.osm.pbf"]) == ""


def test_newer():
    assert S.newer(CUR, {}) == []  # 何も確かめられなければ作り直さない
    assert S.newer(CUR, {"osm": "260922", "pmtiles": {"date": "20260917"}}) == []
    assert S.newer(CUR, {"osm": "261211", "pmtiles": {"date": "20261126"}, "n03": "2027"}) == ["osm", "pmtiles", "n03"]
    assert S.isj_next(CUR["isj"]) == {"block": "25.0a", "town": "20.0b", "label": "R8"}


def test_naisui_csv():
    b = "﻿01_1,1,北海道,室蘭市,,○\n40_1,40,福岡県,福岡市,\n40_2,40,福岡県,福岡市（天神周辺）,\nx,y\n".encode()
    assert S.parse_naisui(b) == [["北海道", "室蘭市"], ["福岡県", "福岡市"]]


def test_override_keys_exist_in_config(tmp_path, monkeypatch):
    import json

    from kansui.config import Config, ConfigError

    o = R.override_for({**CUR, "naisui": {"date": "20260917", "munis": [["北海道", "室蘭市"]]}}, tmp_path, "2026-12-13")
    p = tmp_path / "o.json"
    p.write_text(json.dumps(o))
    monkeypatch.setenv("KANSUI_CONFIG_OVERRIDE", str(p))
    c = Config.load()
    assert c.require("osm.extracts.kanto.path") == str(tmp_path / "external/kanto-260922.osm.pbf")
    assert c.require("boundary.url_template").endswith("N03-2026/N03-20260101_{pref}_GML.zip")
    assert c.get("national.sources")[0]["date"] == "2026年9月22日"
    p.write_text('{"osm.extract.kanto.path": "x"}')  # 綴りの誤り
    with pytest.raises(ConfigError):
        Config.load()


def test_split_pref_gaps():
    reg = {"a": {"pref_codes": ["01"], "municipality_codes": ["01101"]},
           "b": {"pref_codes": ["01"], "municipality_codes": ["01202"], "exclude_municipality_codes": ["01695"]},
           "c": {"pref_codes": ["13"], "municipality_codes": None}}
    codes = {"01": {"01101", "01202", "01695", "01000"}}
    assert R.split_pref_gaps(reg, list(reg), codes) == []
    codes["01"].add("01999")
    assert R.split_pref_gaps(reg, list(reg), codes) == ["01999"]


KML = b"<?xml?><kml>" + b"<Placemark><coordinates>139.1,35.2</coordinates></Placemark>" * 10


def test_webmap_rejects_html_and_drops():
    assert W.kml_points(KML) == 10
    assert W.kml_points(b"<!DOCTYPE html><html>...") == 0
    assert W.too_few(7, 10) and not W.too_few(8, 10) and W.too_few(0, 9)
    h = """<a href="../attachment/a-02-001.pdf">x</a><a href='http://www.hkd.mlit.go.jp/hokkaido-02-003.pdf'>y</a><a href="/other.pdf">z</a><a href="https://evil.example/attachment/a-02-009.pdf">w</a>"""
    assert W.pdf_links(h, "https://www.thr.mlit.go.jp/w/html/l.html") == ["https://www.thr.mlit.go.jp/w/attachment/a-02-001.pdf", "https://www.hkd.mlit.go.jp/hokkaido-02-003.pdf"]


def test_webmap_keeps_old_data_when_bureau_fails(tmp_path):
    (tmp_path / "k").mkdir()
    f = tmp_path / "k/47_x.kml"
    f.write_bytes(KML)

    class G:
        def get(self, url, since=None):
            class A:
                status_code, content = 200, b"<!DOCTYPE html>"
            return A
    with pytest.raises(RuntimeError):
        W.refresh_bureau(G(), "沖縄", {"lists": ["https://www.thr.mlit.go.jp/w/html/l.html"], "pdfs": ["p"]}, tmp_path / "k", tmp_path / "p")
    assert f.read_bytes() == KML


class Resp:
    def __init__(self, code, body=b""):
        self.status_code, self.content, self.headers = code, body, {}


PNG = b"\x89PNG\r\n\x1a\n"


def test_dem_check(tmp_path):
    f, m = tmp_path / "1.png", tmp_path / "2.png.404"
    f.write_bytes(PNG + b"old")
    m.write_bytes(b"")
    st = {"sleep": 0}

    def s(r):
        return type("S", (), {"get": lambda self, *a, **k: r})()
    assert dem.check(s(Resp(304)), "l/15/1/1.png", f, st) == "same"
    assert dem.check(s(Resp(404)), "l/15/1/1.png", f, st) == "gone" and f.exists()
    assert dem.check(s(Resp(200, PNG + b"new")), "l/15/1/1.png", f, st) == "changed"
    assert f.read_bytes() == PNG + b"new"
    assert dem.check(s(Resp(404)), "l/15/1/2.png.404", m, st) == "same"
    assert dem.check(s(Resp(200, PNG)), "l/15/1/2.png.404", m, st) == "added"
    assert not m.exists() and (tmp_path / "2.png").exists()
    with pytest.raises(RuntimeError):
        dem.check(s(Resp(200, b"<html>")), "l/15/1/1.png", f, st)


IDX = {"format": 8, "origin": [1, 2], "coordScale": 1, "timeScale": 1, "scoreScale": 1, "narrowScale": 1, "elevScale": 1,
       "meshLevel": 2, "regions": ["a", "b"], "vmaxMps": 33, "builtAt": "x",
       "meshes": {f"5339{i:02d}": {"edges": 1000} for i in range(10)},
       "connectivity": {"main_share": 0.91, "components_share": 0.99, "components_no_underpass_share": 0.98}}


def test_index_problems():
    assert V.index_problems(IDX, copy.deepcopy(IDX)) == []
    for f in (lambda d: d.update(format=9), lambda d: d["regions"].pop(), lambda d: d["meshes"].pop("533900"),
              lambda d: d["connectivity"].update(main_share=0.5), lambda d: d.pop("builtAt"),
              lambda d: d["meshes"]["533901"].update(edges=0)):
        n = copy.deepcopy(IDX)
        f(n)
        assert V.index_problems(IDX, n)


def test_region_and_route_problems():
    o = {"a": {"rows": 1000, "nodata": 0.001, "underpass": 300, "narrow": 0.7, "risk": 0.1, "dem_low": 0.0}}
    assert V.region_problems(o, copy.deepcopy(o)) == []
    for k, v in (("rows", 800), ("nodata", 0.02), ("underpass", 10), ("narrow", 0.6), ("risk", 0.2), ("dem_low", 0.5)):
        assert V.region_problems(o, {"a": {**o["a"], k: v}}), k
    assert V.region_problems(o, {})
    a = [{"label": "x", "ok": True, "seconds": 600}]
    assert V.route_problems(a, a) == []
    assert V.route_problems(a, [{"label": "x", "ok": False, "seconds": 0}])
    assert V.route_problems(a, [{"label": "x", "ok": True, "seconds": 1000}])


def test_webmap_only_government_https(monkeypatch):
    assert W.allowed("https://www.cgr.mlit.go.jp/a.pdf")
    for u in ("https://evil.example/www.mlit.go.jp/a.pdf", "https://mlit.go.jp.evil.example/a", "file:///etc/hosts", "https://evilmlit.go.jp/",
              "https://evil.example\\@www.thr.mlit.go.jp/a", "https://www.thr.mlit.go.jp\\@evil.example/a",
              "https://u:p@www.thr.mlit.go.jp/a", "https://www.thr.mlit.go.jp/a b"):
        assert not W.allowed(u), u
    monkeypatch.setattr(W.time, "sleep", lambda s: None)
    g, seen = W.Getter("t"), []

    def resp(url, loc=None):
        return type("R", (), {"status_code": 302 if loc else 200, "is_redirect": bool(loc), "url": url,
                              "headers": {"Location": loc} if loc else {}})

    plan = {u: resp(u, loc) for u, loc in [("https://www.thr.mlit.go.jp/x", "https://evil.example/x"),
                                          ("https://www.thr.mlit.go.jp/a", "/b"), ("https://www.thr.mlit.go.jp/b", None),
                                          ("https://www.thr.mlit.go.jp/c", "http://www.thr.mlit.go.jp/d"),
                                          ("https://www.thr.mlit.go.jp/e", "https://evil.example\\@www.thr.mlit.go.jp/f")]}

    def get(url, **k):
        assert k["allow_redirects"] is False
        seen.append(url)
        return plan[url]
    g.s.get = get
    with pytest.raises(RuntimeError):
        g.get("http://www.thr.mlit.go.jp/x")  # https に直して取り、転送先が別のサイトなら断る
    assert seen == ["https://www.thr.mlit.go.jp/x"]  # ★別のサイトへは取りに行かない
    assert g.get("https://www.thr.mlit.go.jp/a").status_code == 200  # 同じサイトの中の転送は追う
    with pytest.raises(RuntimeError):
        g.get("https://www.thr.mlit.go.jp/c")  # http への転送は断る
    with pytest.raises(RuntimeError):
        g.get("https://www.thr.mlit.go.jp/e")  # 読み方で別のホストになる転送先は断る
    assert "https://evil.example\\@www.thr.mlit.go.jp/f" not in seen


def test_webmap_stay_share():
    one = b"<coordinates>%s,35.2</coordinates>"
    old = one % b"139.1000" + one % b"140.5000"
    assert W.stay_share(old, old) == 1
    assert W.stay_share(old, one % b"139.1005" + one % b"141.0") == 0.5
    assert W.stay_share(old + one % b"-", old) == 1  # 壊れた数で止まらない


def test_kansui_links_must_be_government_https():
    item = {"tier": "confirmed", "id": "a", "src": {"url": "https://www.thr.mlit.go.jp/a.pdf"}}
    ok = {"items": [item] * 10}
    assert V.kansui_problems(ok, ok) == []
    for url in ("http://www.thr.mlit.go.jp/a.pdf", "https://evil.example/a.pdf"):
        bad = {"items": [item] * 9 + [{**item, "id": "b", "src": {"url": url}}]}
        assert any("https ではない" in p for p in V.kansui_problems(ok, bad)), url
