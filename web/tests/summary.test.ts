import { test } from "node:test";
import assert from "node:assert/strict";
import { summaryRows } from "../src/summary.ts";

test("最速と回避の時間・差・注意地点を出す", () => {
  assert.deepEqual(summaryRows({ seconds: 1380, baselineSeconds: 1080, unavoidable: 1 }, { count: 3, meters: 342 }), [
    { line: "baseline", name: "最速", text: "約18分" },
    { line: "route", name: "回避", text: "約23分（+5分）" },
    { line: null, name: "注意地点", text: "3か所（計 340m）", list: true },
    { line: null, name: "避けられない区間", text: "1か所" },
  ]);
});

test("最速と同じなら1行にまとめる", () => {
  assert.deepEqual(summaryRows({ seconds: 1080, baselineSeconds: 1080 }, { count: 0, meters: 0 }), [
    { line: "route", name: "所要", text: "約18分（最速と同じ）" },
    { line: null, name: "注意地点", text: "該当なし（安全を意味しません）" },
  ]);
});

test("差が1分に満たないときは +0分 と書かない", () => {
  assert.equal(summaryRows({ seconds: 1100, baselineSeconds: 1080 }, { count: 2, meters: 50 })[1].text, "約18分（+1分未満）");
});

test("最速が分からないときは所要だけ", () => {
  assert.deepEqual(summaryRows({ seconds: 4000 }, { count: 1, meters: 1260 }), [
    { line: "route", name: "所要", text: "約1時間7分" },
    { line: null, name: "注意地点", text: "1か所（計 1.3km）", list: true },
  ]);
});

test("短い経路を 0分 と書かない", () => {
  assert.equal(summaryRows({ seconds: 10 }, { count: 1, meters: 20 })[0].text, "約1分");
});
