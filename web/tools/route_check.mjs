/**
 * 決まった区間でルートを引き、結果を JSON で出す（データの自動更新の検査用。2026-12-13）。
 * ★配るものと同じ、ビルド済みのワーカーを動かす（→ route_probe.mjs）。配信はせず、フォルダから直に読む。
 *   node tools/route_check.mjs <配布データのフォルダ> <区間の JSON> （先に npm run build）
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [dir, casesFile] = process.argv.slice(2);
const dist = join(import.meta.dirname, "..", "dist", "assets");
const worker = readdirSync(dist).find((f) => /^router\.worker-.*\.js$/.test(f));
if (!worker) throw new Error("router.worker-*.js が無い。npm run build を先に");

const BASE = "https://data.test/data";
globalThis.fetch = async (u) => {
  const p = new URL(u).pathname.replace(/^\/data\//, "");
  try {
    return new Response(readFileSync(join(dir, p)));
  } catch {
    return new Response("", { status: 404 });
  }
};
let done;
globalThis.self = { onmessage: null, postMessage: (m) => { if (m.type !== "progress") done?.(m); } };
const ask = (data) => new Promise((ok, no) => {
  const t = setTimeout(() => no(new Error("ワーカーが応答しない")), 180_000);
  done = (m) => { clearTimeout(t); ok(m); };
  globalThis.self.onmessage({ data });
});

const index = JSON.parse(readFileSync(join(dir, "index.json"), "utf8"));
await import(pathToFileURL(join(dist, worker)).href);
const out = [];
for (const [i, c] of JSON.parse(readFileSync(casesFile, "utf8")).entries()) {
  // ★1本ごとに作り直す（区画が溜まってメモリを使い切らないように）
  const ready = await ask({ type: "init", index, base: BASE });
  if (ready.type !== "ready") throw new Error(`始められない: ${JSON.stringify(ready).slice(0, 300)}`);
  const r = await ask({ type: "route", id: i + 1, from: c.from, to: c.to, lambda: index.lambdaDefault,
    mu: index.muNarrowDefault, depth: index.calibratedDepthM, avoidUnderpass: !!c.avoid });
  out.push({ label: c.label, ok: !!r.ok, seconds: r.seconds ?? 0, baseline: r.baselineSeconds ?? 0, reason: r.reason ?? r.message ?? "" });
}
console.log(JSON.stringify(out));
