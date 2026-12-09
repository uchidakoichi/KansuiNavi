"""住所検索のデータ（国土交通省 位置参照情報 → addr/）。SafeRoute tests/python/test_addresses.py から移植（2026-12-10）。"""
import gzip
import json
import os
import tempfile
import unittest
import zipfile

from kansui.isj_address import build_addresses, write_addresses

TOWN_HEAD = ["都道府県コード", "都道府県名", "市区町村コード", "市区町村名", "大字町丁目コード", "大字町丁目名",
             "緯度", "経度", "原典資料コード", "大字・字・丁目区分コード"]
BLOCK_HEAD = ["都道府県名", "市区町村名", "大字・丁目名", "小字・通称名", "街区符号・地番", "座標系番号", "Ｘ座標", "Ｙ座標",
              "緯度", "経度", "住居表示フラグ", "代表フラグ", "更新前履歴フラグ", "更新後履歴フラグ"]


def _csv(head, rows):
    lines = [",".join('"%s"' % c for c in r) for r in [head] + rows]
    return ("\r\n".join(lines) + "\r\n").encode("cp932")


def _zip(path, inner, data):
    with zipfile.ZipFile(path, "w") as z:
        z.writestr(inner, data)


def fixture(d):
    _zip(os.path.join(d, "14000-19.0b.zip"), "14000-19.0b/14_2025.csv", _csv(TOWN_HEAD, [
        ["14", "神奈川県", "14205", "藤沢市", "1", "鵠沼海岸三丁目", "35.31", "139.47", "1", "3"],
        ["14", "神奈川県", "14205", "藤沢市", "2", "辻堂元町", "35.32", "139.45", "1", "1"],
        ["14", "神奈川県", "14205", "藤沢市", "2", "辻堂元町", "35.32", "139.45", "1", "1"],  # 重なり
        ["14", "神奈川県", "14361", "足柄上郡中井町", "3", "井ノ口", "35.33", "139.22", "1", "1"],
    ]))
    _zip(os.path.join(d, "14000-24.0a.zip"), "14_2025.csv", _csv(BLOCK_HEAD, [
        ["神奈川県", "藤沢市", "鵠沼海岸三丁目", "", "5", "9", "0", "0", "35.311", "139.471", "1", "1", "0", "0"],
        ["神奈川県", "藤沢市", "鵠沼海岸三丁目", "", "5", "9", "0", "0", "35.312", "139.472", "1", "0", "0", "0"],  # 代表でない
        ["神奈川県1", "藤沢市", "辻堂元町", "", "1234", "9", "0", "0", "35.321", "139.451", "0", "1", "0", "0"],
        ["神奈川県", "藤沢市", "大庭", "", "10", "9", "0", "0", "35.35", "139.44", "0", "1", "0", "0"],  # 町丁目に無い
        ["神奈川県", "中井町", "井ノ口", "", "7", "9", "0", "0", "35.331", "139.221", "0", "1", "0", "0"],  # 郡が無い
        ["神奈川県", "無い市", "どこか", "", "1", "9", "0", "0", "35", "139", "1", "1", "0", "0"],
    ]))


class AddressesTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        fixture(self.tmp.name)
        self.files, self.stats = build_addresses(self.tmp.name, "R7")

    def tearDown(self):
        self.tmp.cleanup()

    def load(self, name):
        return json.loads(gzip.decompress(self.files[name]).decode("utf-8"))

    def test_towns(self):
        t = self.load("towns.json.gz")
        self.assertEqual(t["formatVersion"], 1)
        self.assertEqual(t["muni"], ["藤沢市", "足柄上郡中井町"])
        self.assertEqual(t["code"], ["14205", "14361"])
        self.assertEqual(t["blocks"], [1, 1])
        rows = list(zip(t["town"], t["m"], t["lat"], t["lon"]))
        self.assertEqual(rows[0], ("鵠沼海岸三丁目", 0, 3531000, 13947000))
        self.assertEqual([r[0] for r in rows], ["鵠沼海岸三丁目", "辻堂元町", "井ノ口", "大庭"])
        self.assertEqual(rows[3], ("大庭", 0, 3535000, 13944000))  # 街区の点の平均

    def test_blocks(self):
        b = self.load("b/14205.json.gz")
        rows = [(b["towns"][t], c, h, la, lo) for t, c, h, la, lo in zip(b["t"], b["b"], b["h"], b["lat"], b["lon"])]
        self.assertEqual(rows, [("鵠沼海岸三丁目", "5", 1, 3531100, 13947100), ("辻堂元町", "1234", 0, 3532100, 13945100),
                                ("大庭", "10", 0, 3535000, 13944000)])
        self.assertEqual(self.load("b/14361.json.gz")["b"], ["7"])
        self.assertEqual(self.stats["unknown_munis"], [("神奈川県", "無い市")])

    def test_write_and_refuse_existing(self):
        with tempfile.TemporaryDirectory() as out:
            write_addresses(self.files, out, "R7")
            self.assertTrue(os.path.exists(os.path.join(out, "addr", "R7", "b", "14205.json.gz")))
            with open(os.path.join(out, "addr.json"), encoding="utf-8") as f:
                self.assertEqual(json.load(f)["version"], "R7")
            with self.assertRaises(FileExistsError):
                write_addresses(self.files, out, "R7")


if __name__ == "__main__":
    unittest.main()
