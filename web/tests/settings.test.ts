import { test } from "node:test";
import assert from "node:assert/strict";
import { isDefault, loadSettings, saveSettings, SETTINGS_KEY, type Settings } from "../src/settings.ts";

const STEPS = [0, 4, 8, 16, 64];
const DEF: Settings = { lambda: 8, mu: 0.5, depth: 1.407, avoid: false };
const store = (text: string | null = null) => {
  let v = text;
  return { getItem: () => v, setItem: (_: string, x: string) => void (v = x) };
};

test("保存した設定を読み戻す", () => {
  const s = store();
  const x: Settings = { lambda: 16, mu: 2, depth: 0.73, avoid: true };
  assert.equal(saveSettings(x, s), true);
  assert.deepEqual(loadSettings(DEF, STEPS, s), x);
});

test("保存が無い・壊れている・範囲の外は既定に戻す", () => {
  assert.deepEqual(loadSettings(DEF, STEPS, store()), DEF);
  assert.deepEqual(loadSettings(DEF, STEPS, store("{")), DEF);
  assert.deepEqual(loadSettings(DEF, STEPS, store("null")), DEF);
  const bad = JSON.stringify({ lambda: 5, mu: 9, depth: 0, avoid: "yes" });
  assert.deepEqual(loadSettings(DEF, STEPS, store(bad)), DEF);
  // 使える値だけ生かす
  assert.deepEqual(loadSettings(DEF, STEPS, store(JSON.stringify({ lambda: 64, mu: null }))), { ...DEF, lambda: 64 });
});

test("localStorage が使えなくても落ちない", () => {
  const broken = {
    getItem: () => { throw new Error("x"); },
    setItem: () => { throw new Error("x"); },
  };
  assert.deepEqual(loadSettings(DEF, STEPS, broken), DEF);
  assert.equal(saveSettings(DEF, broken), false);
  assert.deepEqual(loadSettings(DEF, STEPS, null), DEF);
});

test("覚えるのは設定だけ（地点を書かない）", () => {
  let key = "", text = "";
  saveSettings({ ...DEF, from: [139, 35] } as Settings, { getItem: () => null, setItem: (k, v) => { key = k; text = v; } });
  assert.equal(key, SETTINGS_KEY);
  assert.deepEqual(Object.keys(JSON.parse(text)).sort(), ["avoid", "depth", "lambda", "mu"]);
});

test("既定かどうか", () => {
  assert.equal(isDefault({ ...DEF }, DEF), true);
  assert.equal(isDefault({ ...DEF, depth: 0.6 }, DEF), false);
});
