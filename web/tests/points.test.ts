import { test } from "node:test";
import assert from "node:assert/strict";
import { setPoint, slotForTap, swapPoints, type Points } from "../src/points.ts";

const A = { lon: 139.4, lat: 35.3, label: "藤沢駅" };
const B = { lon: 139.5, lat: 35.4, label: "辻堂駅" };
const none: Points = { from: null, to: null };

test("タップは空いている欄から埋まる", () => {
  assert.equal(slotForTap(none, null), "from");
  assert.equal(slotForTap({ from: A, to: null }, null), "to");
  // 目的地を先に決めていたら、出発地に入る
  assert.equal(slotForTap({ from: null, to: B }, null), "from");
});

test("両方決まったあとのタップでは何も変えない（地図を動かすときの押し間違いでルートを消さない）", () => {
  assert.equal(slotForTap({ from: A, to: B }, null), null);
});

test("「地図で選ぶ」の間は、その欄だけを変える", () => {
  assert.equal(slotForTap({ from: A, to: B }, "to"), "to");
  assert.equal(slotForTap(none, "to"), "to");
});

test("片方だけ変える・入れ替える（元の値は書き換えない）", () => {
  const p: Points = { from: A, to: null };
  assert.deepEqual(setPoint(p, "to", B), { from: A, to: B });
  assert.deepEqual(setPoint({ from: A, to: B }, "from", B), { from: B, to: B });
  assert.deepEqual(swapPoints(p), { from: null, to: A });
  assert.deepEqual(p, { from: A, to: null });
});
