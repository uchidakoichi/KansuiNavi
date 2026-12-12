import { test } from "node:test";
import assert from "node:assert/strict";
import { clearPoint, setPoint, slotForTap, swapPoints, type Points } from "../src/points.ts";

const A = { lon: 139.4, lat: 35.3, label: "藤沢駅" };
const B = { lon: 139.5, lat: 35.4, label: "辻堂駅" };
const none: Points = { from: null, to: null };

test("タップは空いている欄から埋まる", () => {
  assert.deepEqual(slotForTap(none, null), { slot: "from", restart: false });
  assert.deepEqual(slotForTap({ from: A, to: null }, null), { slot: "to", restart: false });
  // 目的地を先に決めていたら、出発地に入る
  assert.deepEqual(slotForTap({ from: null, to: B }, null), { slot: "from", restart: false });
});

test("両方決まったあとのタップは出発地からやり直す", () => {
  assert.deepEqual(slotForTap({ from: A, to: B }, null), { slot: "from", restart: true });
});

test("「地図で選ぶ」の間は、その欄だけを変える", () => {
  assert.deepEqual(slotForTap({ from: A, to: B }, "to"), { slot: "to", restart: false });
  assert.deepEqual(slotForTap(none, "to"), { slot: "to", restart: false });
});

test("片方だけ変える・消す・入れ替える（元の値は書き換えない）", () => {
  const p: Points = { from: A, to: null };
  assert.deepEqual(setPoint(p, "to", B), { from: A, to: B });
  assert.deepEqual(setPoint({ from: A, to: B }, "from", B, true), { from: B, to: null });
  assert.deepEqual(clearPoint({ from: A, to: B }, "from"), { from: null, to: B });
  assert.deepEqual(swapPoints(p), { from: null, to: A });
  assert.deepEqual(p, { from: A, to: null });
});
