// 地名・駅・バス停・施設の検索（search.ts）。SafeRoute tests/js/places.test.mjs を元に全国版の形へ（2026-12-10）
import { test } from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { norm, PlaceIndex, loadPlaces, fetchJson, DataError } from "../src/search.ts";

const sample = () => ({
  version: 2,
  maxResults: 3,
  kinds: ["駅", "町丁目", "大字", "病院", "バス停", "交差点"],
  munis: ["神奈川県 藤沢市", "神奈川県 茅ヶ崎市", "北海道 札幌市中央区"],
  name: ["藤沢駅", "羽鳥一丁目", "羽鳥二丁目", "本町", "本町", "大鳥", "羽鳥", "南4条西10丁目", "藤沢市民病院", "羽鳥中学校前"],
  k: [0, 1, 1, 1, 1, 2, 5, 1, 3, 4],
  m: [0, 0, 0, 0, 1, 0, 0, 2, 0, 0],
  lat: [3533800, 3534000, 3534100, 3533000, 3533500, 3536000, 3534200, 4305000, 3535000, 3534300],
  lon: [13948700, 13947000, 13947100, 13948000, 13940000, 13946000, 13947200, 14135000, 13947500, 13947300],
});

test("norm folds width, case, spaces and kanji numerals", () => {
  assert.equal(norm(" ＡＢＣ　公園 前 "), "abc公園前");
  assert.equal(norm("南四条西"), "南4条西");
  assert.equal(norm("北二十四条"), "北24条");
  assert.equal(norm("十条"), "10条");
  assert.equal(norm("二〇二五"), "2025");
  assert.equal(norm("一宮"), norm("1宮"));
});

test("stations, facilities and bus stops are found with kind and municipality", () => {
  const idx = new PlaceIndex(sample());
  assert.deepEqual(idx.search("藤沢駅").hits[0], { name: "藤沢駅", kind: "駅", muni: "神奈川県 藤沢市", lon: 13948700 / 1e5, lat: 3533800 / 1e5 });
  assert.equal(idx.search("市民病院").hits[0].kind, "病院");
  assert.equal(idx.search("羽鳥中学校前").hits[0].kind, "バス停");
});

test("kanji-numeral query finds arabic-numeral names", () => {
  const idx = new PlaceIndex(sample());
  assert.equal(idx.search("南四条西十丁目").hits[0].name, "南4条西10丁目");
  assert.equal(idx.search("札幌市中央区 南四条西").hits.length, 1);
});

test("prefix before substring; more is set when cut; municipality narrows", () => {
  const idx = new PlaceIndex(sample());
  const r = idx.search("羽鳥");
  assert.deepEqual(r.hits.map((h) => h.name), ["羽鳥一丁目", "羽鳥二丁目", "羽鳥"]);
  assert.equal(r.more, true);
  assert.deepEqual(idx.search("茅ヶ崎市 本町").hits.map((h) => h.muni), ["神奈川県 茅ヶ崎市"]);
});

const ab = (b: Buffer) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
const res = (body: Buffer) => ({ ok: true, status: 200, arrayBuffer: async () => ab(body) }) as unknown as Response;

test("fetchJson reads gzip and plain JSON (配信側が gzip を外して返しても読める)", async () => {
  const raw = Buffer.from(JSON.stringify({ a: 1 }));
  assert.deepEqual(await fetchJson("x", async () => res(gzipSync(raw))), { a: 1 });
  assert.deepEqual(await fetchJson("x", async () => res(raw)), { a: 1 });
  await assert.rejects(fetchJson("x", async () => res(Buffer.from("<html>"))), (e) => e instanceof DataError && e.key === "dataCorrupt");
  await assert.rejects(fetchJson("x", async () => ({ ok: false, status: 404 }) as Response), (e) => e instanceof DataError && e.key === "dataLoadFailed");
});

test("loadPlaces rejects the old format and broken columns, and retries after a failure", async () => {
  const bad = { ...sample(), version: 1 };
  await assert.rejects(loadPlaces("u1", async () => res(gzipSync(Buffer.from(JSON.stringify(bad))))));
  const broken = { ...sample(), lat: [1] };
  await assert.rejects(loadPlaces("u1", async () => res(gzipSync(Buffer.from(JSON.stringify(broken))))));
  const ok = await loadPlaces("u1", async () => res(gzipSync(Buffer.from(JSON.stringify(sample())))));
  assert.equal(ok.size, 10);
});
