import { test } from "node:test";
import assert from "node:assert/strict";
import { meshUrl } from "../src/data-version.ts";
import { naisuiCovered, setNaisui } from "../src/hazard-coverage.ts";

test("区画の URL にデータの版を付ける（古い区画の保存分と混ぜない）", () => {
  assert.equal(meshUrl("https://d/data", "533944", "20261213T0100"), "https://d/data/mesh/533944.bin.gz?v=20261213T0100");
  assert.equal(meshUrl("https://d/data", "533944", undefined), "https://d/data/mesh/533944.bin.gz"); // 版の無い今の配布データ
});

test("内水の配信市町村は、配布データの一覧があればそちらを使う", () => {
  assert.equal(naisuiCovered("青森県 八戸市"), true);
  setNaisui({ date: "2026年12月1日", munis: [["大阪府", "堺市"]] });
  assert.equal(naisuiCovered("大阪府 堺市堺区"), true);
  assert.equal(naisuiCovered("青森県 八戸市"), false);
  setNaisui(undefined); // 無ければそのまま
  assert.equal(naisuiCovered("大阪府 堺市堺区"), true);
});
