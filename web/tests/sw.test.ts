// public/sw.js（ビルドを通さない素の JS）を、偽の Cache API の上で動かす
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const CODE = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");
const TILE = "https://cyberjapandata.gsi.go.jp/xyz/pale/5/28/";

function load({ put = async () => {}, stored = 0, net = async () => new Response("tile"), now = () => Date.now() }: { put?: () => Promise<void>; stored?: number; net?: () => Promise<Response>; now?: () => number }) {
  const store = new Map<string, Response>();
  for (let i = 0; i < stored; i++) store.set(`${TILE}old${i}.png`, new Response("x"));
  const n = { keys: 0, fetch: 0 };
  const cache = {
    match: async (r: Request) => store.get(r.url)?.clone(),
    put: async (r: Request, res: Response) => { await put(); store.set(r.url, res); },
    keys: async () => { n.keys++; return [...store.keys()].map((u) => new Request(u)); },
    delete: async (r: Request) => store.delete(r.url),
  };
  const on: Record<string, (e: unknown) => void> = {};
  const self = { location: { href: "https://app.test/sw.js", origin: "https://app.test" }, addEventListener: (t: string, f: never) => { on[t] = f; } };
  vm.runInNewContext(CODE, {
    self, URL, Response, Request, Set, Map, Promise, console,
    setTimeout: (f: () => void) => setTimeout(f, 0),
    caches: { open: async () => cache, match: async () => undefined, keys: async () => [] },
    fetch: async () => { n.fetch++; return net(); },
    Headers, Date: class extends Date { static now() { return now(); } },
  });
  const get = (name: string, base = TILE) => {
    const waits: Promise<unknown>[] = [];
    let res: Promise<Response> | undefined;
    on.fetch({ request: new Request(base + name), respondWith: (p: Promise<Response>) => { res = p; }, waitUntil: (p: Promise<unknown>) => { waits.push(p); } });
    return { res: res!, saved: async () => { await res; await Promise.all(waits); } };
  };
  return { get, store, n };
}

const soon = <T>(p: Promise<T>) => Promise.race([p, new Promise<never>((_, no) => setTimeout(() => no(new Error("保存を待っている")), 200))]);

test("タイルは保存が終わるのを待たずに返す", async () => {
  const sw = load({ put: () => new Promise(() => {}) }); // 終わらない保存
  assert.equal(await (await soon(sw.get("a.png").res)).text(), "tile");
});

test("保存に失敗しても（容量切れなど）タイルは返す", async () => {
  const sw = load({ put: async () => { throw new Error("quota"); } });
  const r = sw.get("a.png");
  assert.equal(await (await soon(r.res)).text(), "tile");
  await r.saved();
});

test("取ったタイルは保存し、2回目は通信しない", async () => {
  const sw = load({});
  await sw.get("a.png").saved();
  assert.equal(await (await sw.get("a.png").res).text(), "tile");
  assert.equal(sw.n.fetch, 1);
});

test("まとめて取ったとき、件数を数えるのは1回で、上限より下まで減らす", async () => {
  const sw = load({ stored: 1100 });
  await Promise.all(Array.from({ length: 30 }, (_, i) => sw.get(`n${i}.png`).saved()));
  assert.equal(sw.n.keys, 1);
  assert.ok(sw.store.size <= 900, String(sw.store.size));
  assert.ok(sw.store.has(`${TILE}n29.png`)); // 新しいものは残す
});

const DAY = 86_400_000;
test("30日より古いタイルは、まず出してから裏で取り直す", async () => {
  let t = 0, body = "旧";
  const sw = load({ net: async () => new Response(body, { headers: { "content-type": "image/png" } }), now: () => t });
  await sw.get("a.png").saved();
  t = 29 * DAY; body = "新";
  await sw.get("a.png").saved();
  assert.equal(sw.n.fetch, 1);
  t = 31 * DAY;
  const r = sw.get("a.png");
  assert.equal(await (await r.res).text(), "旧"); // 待たせない
  await r.saved();
  const after = await sw.get("a.png").res;
  assert.equal(await after.text(), "新");
  assert.equal(after.headers.get("content-type"), "image/png");
  assert.equal(sw.n.fetch, 2);
});

test("古いタイルの取り直しに失敗しても、前のタイルを残す", async () => {
  let t = 0, down = false;
  const sw = load({ net: async () => { if (down) throw new Error("offline"); return new Response("旧"); }, now: () => t });
  await sw.get("a.png").saved();
  t = 40 * DAY; down = true;
  await sw.get("a.png").saved();
  assert.equal(await (await sw.get("a.png").res).text(), "旧");
});

const DATA = "https://app.test/data/";
test("index.json は新しいものを先に取りに行き、通信できなければ保存済みを返す", async () => {
  let body = "v1", down = false;
  const sw = load({ net: async () => { if (down) throw new Error("offline"); return new Response(body); } });
  await sw.get("index.json", DATA).saved();
  body = "v2";
  assert.equal(await (await sw.get("index.json", DATA).res).text(), "v2");
  await new Promise((r) => setTimeout(r, 5));
  down = true;
  assert.equal(await (await sw.get("index.json", DATA).res).text(), "v2");
});

test("index.json の応答が遅すぎるときは保存済みを返す", async () => {
  let slow = false;
  const sw = load({ net: () => (slow ? new Promise<Response>((r) => setTimeout(() => r(new Response("遅い")), 150)) : Promise.resolve(new Response("v1"))) });
  await sw.get("index.json", DATA).saved();
  slow = true;
  assert.equal(await (await sw.get("index.json", DATA).res).text(), "v1");
});
