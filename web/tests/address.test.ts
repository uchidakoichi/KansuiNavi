import { test } from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { anorm, parseTail, AddressIndex, createAddressLoader, looksLikeAddress } from "../src/address.ts";
import { DataError } from "../src/search.ts";

const ADDR_URL = "/data/addr.json";

const towns = () => ({
  formatVersion: 1, version: "R7", source: "x",
  pref: ["神奈川県", "神奈川県", "北海道"], muni: ["藤沢市", "茅ヶ崎市", "旭川市"], code: ["14205", "14207", "01204"],
  blocks: [1, 0, 1],
  town: ["鵠沼海岸三丁目", "鵠沼海岸二丁目", "辻堂元町", "茅ヶ崎一丁目", "本町一丁目", "鵠沼海岸三丁目"],
  m: [0, 0, 0, 1, 2, 2],
  lat: [3531000, 3530000, 3532000, 3533000, 4377000, 4300000],
  lon: [13947000, 13946000, 13945000, 13940000, 14235000, 14200000],
});
const blocks = {
  14205: { formatVersion: 1, code: "14205", towns: ["鵠沼海岸三丁目", "辻堂元町"], t: [0, 0, 1], b: ["5", "6", "1234"], h: [1, 1, 0],
    lat: [3531100, 3531200, 3532100], lon: [13947100, 13947200, 13945100] },
  "01204": { formatVersion: 1, code: "01204", towns: ["本町一丁目"], t: [0], b: ["1"], h: [1], lat: [4377100], lon: [14235100] },
};

function index(log = []) {
  return new AddressIndex(towns(), async (code) => { log.push(code); return blocks[code]; });
}

test("anorm folds kana variants, kanji numerals and separators between digits", () => {
  assert.equal(anorm("茅ケ崎市 茅ヶ崎一丁目"), anorm("茅ヶ崎市茅ヶ崎1丁目"));
  assert.equal(anorm("鵠沼海岸３−５の１"), "鵠沼海岸3-5-1");
  assert.equal(anorm("上の宮"), anorm("上ノ宮"));
  assert.equal(anorm("センター"), "センター"); // 数字のあいだでなければ長音はそのまま
});

test("parseTail reads the block or lot number", () => {
  assert.deepEqual(parseTail(""), { block: null });
  for (const s of ["5", "5番", "5番1号", "5-1", "5-1-2", "-5", "5番地", "5番地1"]) assert.deepEqual(parseTail(s), { block: "5" }, s);
  assert.equal(parseTail("5番館"), null);
  assert.equal(parseTail("市役所"), null);
});

test("looksLikeAddress needs a digit (kanji numerals count)", () => {
  assert.equal(looksLikeAddress("藤沢駅"), false);
  assert.equal(looksLikeAddress("鵠沼海岸三丁目"), true);
  assert.equal(looksLikeAddress("鵠沼海岸3-5"), true);
});

test("block hit with the city name, in several spellings", async () => {
  const ix = index();
  for (const q of ["藤沢市鵠沼海岸3-5-1", "神奈川県藤沢市鵠沼海岸三丁目5番1号", "藤沢市 鵠沼海岸3丁目5"]) {
    const { hits } = await ix.search(q);
    assert.deepEqual(hits[0], { name: "鵠沼海岸三丁目5番", kind: "住所", muni: "神奈川県 藤沢市", lat: 35.311, lon: 139.471 }, q);
    assert.equal(hits.length, 1, q); // 市区町村名が付けば旭川市の同名の町は出ない
  }
});

test("without the city name every town of that name is a candidate; the city prefix ranks first", async () => {
  const { hits } = await index().search("鵠沼海岸3-5");
  assert.deepEqual(hits.map((h) => h.muni), ["神奈川県 藤沢市"]); // 旭川市の方は 5 番が無いので落ちる
  const t = await index().search("鵠沼海岸3丁目");
  assert.deepEqual(t.hits.map((h) => h.muni), ["神奈川県 藤沢市", "北海道 旭川市"]);
});

test("lot numbers (地番) and missing blocks", async () => {
  const { hits } = await index().search("藤沢市辻堂元町1234番地");
  assert.equal(hits[0].name, "辻堂元町1234番地");
  const miss = await index().search("藤沢市辻堂元町99");
  assert.equal(miss.hits[0].name, "辻堂元町");
  assert.equal(miss.hits[0].blockMissing, "99");
  assert.equal(miss.hits[0].lat, 35.32);
});

test("a town with chome found by its base name shows once, without the chome", async () => {
  const { hits } = await index().search("藤沢市鵠沼海岸");
  assert.deepEqual(hits.map((h) => h.name), ["鵠沼海岸"]);
});

test("towns in a city without block files give the town point; no block file is read", async () => {
  const log = [];
  const { hits } = await index(log).search("茅ヶ崎市茅ヶ崎1-1");
  assert.deepEqual(log, []);
  assert.equal(hits[0].name, "茅ヶ崎一丁目");
  assert.equal(hits[0].blockMissing, "1");
});

test("a prefix that is not the end of the city name rejects the town", async () => {
  assert.deepEqual((await index().search("湘南鵠沼海岸3-5")).hits, []);
  assert.deepEqual((await index().search("藤沢駅")).hits, []);
});

const buf = (obj, zip) => {
  const raw = Buffer.from(JSON.stringify(obj));
  const b = zip ? gzipSync(raw) : raw;
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
};

test("loader reads addr.json, gzip towns once, and each block file once", async () => {
  const calls = [];
  const files = { [ADDR_URL]: { formatVersion: 1, version: "R7" }, "/data/addr/R7/towns.json.gz": towns(),
    "/data/addr/R7/b/14205.json.gz": blocks[14205] };
  const fetchFn = async (url) => {
    calls.push(url);
    return files[url] ? { ok: true, status: 200, arrayBuffer: async () => buf(files[url], url.endsWith(".gz")) } : { ok: false, status: 404 };
  };
  const load = createAddressLoader("/data", fetchFn);
  const [a, b] = await Promise.all([load(), load()]);
  assert.equal(a, b);
  await a.search("藤沢市鵠沼海岸3-5");
  await a.search("藤沢市鵠沼海岸3-6");
  assert.deepEqual(calls, [ADDR_URL, "/data/addr/R7/towns.json.gz", "/data/addr/R7/b/14205.json.gz"]);
});

test("loader rejects a bad version name and retries after failures", async () => {
  let n = 0;
  const load = createAddressLoader("/data", async (url) => {
    n++;
    if (n === 1) return { ok: true, status: 200, arrayBuffer: async () => buf({ formatVersion: 1, version: "../x" }) };
    if (n === 2) return { ok: false, status: 500 };
    return { ok: true, status: 200, arrayBuffer: async () => buf(url === ADDR_URL ? { formatVersion: 1, version: "R7" } : towns(), true) };
  });
  await assert.rejects(load(), (e) => e instanceof DataError && e.key === "dataFormatUnsupported");
  await assert.rejects(load(), (e) => e instanceof DataError && e.key === "dataLoadFailed");
  assert.ok((await load()) instanceof AddressIndex);
});

test("kanji numerals alone (station or town names) do not trigger address search; next to 丁目・番・号・地 they do", () => {
  for (const q of ["三条", "一宮", "八王子", "五反田", "十日町"]) assert.equal(looksLikeAddress(q), false, q);
  for (const q of ["羽鳥五丁目", "藤沢市 羽鳥五丁目二番", "羽鳥一丁目", "辻堂元町二番地", "鵠沼海岸3-5", "鵠沼海岸３"]) {
    assert.equal(looksLikeAddress(q), true, q);
  }
});
