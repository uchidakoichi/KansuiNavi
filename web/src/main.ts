/**
 * 全国版クライアント（★最小構成）。
 *
 * ★**この版に入っていないもの**（藤沢版にはある。後から足す）:
 *   （F-01 住所検索は 2026-09-28 に入れた。現在地・F-08 も入っている）
 *   F-09 オフライン（Service Worker）／ 内水・土砂の重畳表示
 *
 * ★**この版で確かめたいこと**（P-7 を実機でやり直すため）:
 *   - 区画の遅延読み込み（F-11）が本当に効くか
 *   - A* にしたときの確定ノード数・読んだ区画数・転送量
 *   - T-13（MapLibre の Worker）/ T-14（.gz と 200+HTML）が本番で出ないか
 *   → 画面に**実測値をそのまま出す**。隠さない。
 *
 * ★文言のルール（藤沢版から継承）:
 *   絶対ルール5「**安全**」と書かない ／ 絶対ルール7 出典を常時表示 ／
 *   絶対ルール8 免責に同意を取る ／ T-02 表示のない区域にもリスクがある
 */

import type { DataSources } from "./data-version";
import { loadRoadKansui } from "./roadkansui";
import { DATA_BASE, dataUrl } from "./data-base";
import { createMap, STATE, type HazardKey, type MapHandles } from "./map";
import {
  HIGHTIDE_PREFS,
  LANDLOCKED_PREFS,
  NAISUI_EXTRA,
  naisui,
  naisuiCovered,
  setNaisui,
  naisuiExtraFor,
} from "./hazard-coverage";
import { registerServiceWorker } from "./sw-register";
import { buildCoverage, type Coverage } from "./coverage";
import { meshBbox } from "./mesh";
import { buildHazardList, fmtLen, hazardWhat, hazardWhere, type HazardKind } from "./hazards";
import { drawProfile } from "./profile";
import { loadPlaces, type Hit } from "./search";
import { anorm, createAddressLoader, looksLikeAddress } from "./address";
import { setPoint, slotForTap, swapPoints, type Point, type Points, type Slot } from "./points";
import { isDefault, loadSettings, saveSettings, type Settings } from "./settings";
import { summaryRows } from "./summary";
import type { RegionIndex } from "./meshgraph";
import type { RouteResult } from "./router.worker";
import type { Feature, FeatureCollection } from "geojson";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

let index: RegionIndex;
/** ★現在地（F-01）の範囲判定で初めて要るときに作る。起動時には作らない（全国で数百ms かかる） */
let coverageCache: Coverage | null = null;
const getCoverage = () => (coverageCache ??= buildCoverage(index));
/** 外周の線（ワーカーから届く）と、地図の読み込みの両方がそろったら描く */
let outline: [number, number][][] | null = null;
let mapLoaded = false;
function drawCoverage() {
  if (!outline || !mapLoaded) return;
  // ★対象範囲の外周。ワーカーの「範囲外」判定と同じ coverage.ts の結果を描く
  handles.setCoverage({
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: {},
        geometry: { type: "MultiLineString", coordinates: outline },
      },
    ],
  });
}
let handles: MapHandles;
let worker: Worker;
let points: Points = { from: null, to: null };
/** 「地図で選ぶ」を押した欄。次のタップをこの欄に入れる */
let pick: Slot | null = null;
const SLOTS: Slot[] = ["from", "to"];
const SLOT_NAME: Record<Slot, string> = { from: "出発地", to: "目的地" };
let reqId = 0;
/** 次に経路が出たとき、全体が入るように地図を合わせ、パネルをつまみまで送るか（地点を決めたときだけ） */
let reveal = false;
/** 直近の経路の頂点（区画の枠を描くのに使う） */
let lastMeshes = new Set<string>();

// -----------------------------------------------------------------------------
// 免責（F-10）★同意を取るまで使わせない
// -----------------------------------------------------------------------------
const AGREED = "kansui-national-agreed";

function showDisclaimer(): Promise<void> {
  return new Promise((resolve) => {
    if (localStorage.getItem(AGREED) === "1") return resolve();
    $("disclaimer").hidden = false;
    // NK-15: 同意の画面はパネルを覆うので、ポリシーは画面の中に写して開く（同意の前に読めるように）
    $("privacy-link").addEventListener("click", (ev) => {
      ev.preventDefault();
      if (document.getElementById("privacy-copy")) return;
      const copy = $("privacy").cloneNode(true) as HTMLDetailsElement;
      copy.id = "privacy-copy";
      copy.open = true;
      $("agree").before(copy);
    });
    $("agree").addEventListener("click", () => {
      try {
        localStorage.setItem(AGREED, "1");
      } catch {
        /* プライベートウィンドウ等。同意は取れているので進める */
      }
      $("disclaimer").hidden = true;
      resolve();
    });
  });
}

// -----------------------------------------------------------------------------
/** 地図の読み込み（スタイルと最初のタイル）が済んだら解決する。★地図は index.json より先に作るので、後から待てる形にする */
let mapReady: Promise<void>;
function startMap() {
  handles = createMap("map", onMapClick, onMapError);
  mapReady = new Promise((r) => void handles.map.once("load", () => r()));
  void mapReady.then(() => {
    mapLoaded = true;
    drawCoverage();
  });
}

async function boot() {
  // ★同意が済んでいれば、index.json を待たずに地図を出し始める（同意の前には国土地理院へ通信しない）
  const agreed = localStorage.getItem(AGREED) === "1";
  if (agreed) startMap();

  // ★index.json を**同意画面より前**に読む（同じ配信元。外部への通信ではない）。
  //   NK-09 の免責は、データを配っているときだけ同意画面に入れるため（7回目のレビューの申し送り）
  const res = await fetch(dataUrl("index.json"));
  if (!res.ok) throw new Error(`index.json が取得できません: ${res.status}`);
  index = await res.json();
  const extra = index as unknown as { naisui?: Parameters<typeof setNaisui>[0]; sources?: DataSources };
  setNaisui(extra.naisui);
  const rkCount = (index as { roadKansuiCount?: number }).roadKansuiCount ?? 0;
  if (rkCount) for (const el of document.querySelectorAll<HTMLElement>(".nk09")) el.hidden = false;

  await showDisclaimer();
  if (!agreed) startMap();
  const codes = Object.keys(index.meshes);

  worker = new Worker(new URL("./router.worker.ts", import.meta.url), { type: "module" });
  worker.onmessage = onWorker;
  // ★★base は**絶対 URL** で渡す。ワーカーは `/assets/` に置かれるので、
  //   相対パスだと `/assets/data/...` に解決される。
  //   2026-09-21 に実際に踏んだ: `vite preview` が SPA フォールバックで
  //   **index.html を 200 で返し**、3,626バイトの HTML をバイナリとして読もうとした。
  //   ★`res.ok` では気づけない（T-14 と同じ形）。中身の大きさで落ちて気づけた。
  worker.postMessage({ type: "init", index, base: DATA_BASE });

  wireControls();
  wireHazards();
  wirePoints();
  for (const slot of SLOTS) wireSearch(slot);
  // ホーム画面から開いているときは追加の案内を出さない（navigator.standalone は iOS Safari 独自）
  const standalone = matchMedia("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  if (standalone) $("a2hs").hidden = true;
  // ★NK-09: 道路冠水注意箇所（データを配っているときだけ。同意画面の文言は boot の先頭で出している）
  if (rkCount) void mapReady.then(() => loadRoadKansui(handles.map, $("rk-list")));
  // F-09 ★地図とデータが出てから登録する（起動の邪魔をしない）
  registerServiceWorker($<HTMLButtonElement>("update"), $("swnote"));
  // ★対象の地域の一覧は長い（51 地域）。狭い画面でパネルを埋めないよう、1行の要約＋開くと一覧にする
  {
    const el = $("region");
    const mb = (Object.values(index.meshes).reduce((a, m) => a + m.gzip, 0) / 1e6).toFixed(1);
    const nreg = (index as { regions?: string[] }).regions?.length;
    el.textContent = "";
    const d = document.createElement("details");
    const sm = document.createElement("summary");
    sm.textContent = `対象: ${nreg ? `${nreg} 地域` : "全国"} ／ 区画 ${codes.length} 枚（合計 ${mb}MB）`;
    const p = document.createElement("span");
    p.textContent = `${index.regionLabel ?? index.region}`;
    d.append(sm, p);
    el.append(d);
    // ★データがいつの時点のものか（自動更新が止まっていても気づけるように出す）
    if (extra.sources?.length) {
      const s = document.createElement("div");
      s.textContent = `データの時点: ${extra.sources.map((x) => `${x.label} ${x.date}`).join(" ／ ")}`;
      el.append(s);
    }
  }
  sayNext();
}

/** 次にすることの案内 */
function sayNext() {
  $("status").textContent =
    !points.from && !points.to ? "上の欄か、地図を2回タップして、出発地と目的地を決めます。"
    : !points.to ? "目的地を決めてください（地図のタップでも選べます）。"
    : !points.from ? "出発地を決めてください（地図のタップでも選べます）。"
    : "";
}

/**
 * ★地図側の失敗を**画面に出す**（最初の1件だけ）。
 *
 *   2026-09-21 に実機で `glyphs: string expected, undefined found` を踏んだ。
 *   スタイルの検証に落ちると MapLibre は**何も読み込まずに戻る**ので、
 *   **地図が真っ白になるだけで例外は出ない。** console を見るまで分からなかった。
 *
 *   ★タイルの取得失敗も同じ経路で届くため、**2件目以降は出さない。**
 *     出し続けると通信が不安定なだけで画面が警告で埋まる。
 */
let mapErrorShown = false;
function onMapError(message: string) {
  if (mapErrorShown) return;
  mapErrorShown = true;
  $("maperr").innerHTML =
    `<div class="box alert"><b>地図の表示に問題があります</b>` +
    `<div>${esc(message)}</div></div>`;
}

function defaults(): Settings {
  return { lambda: index.lambdaDefault, mu: index.muNarrowDefault, depth: index.calibratedDepthM, avoid: false };
}

function wireControls() {
  const lam = $<HTMLInputElement>("lambda");
  const mu = $<HTMLInputElement>("mu");
  const depth = $<HTMLInputElement>("depth");
  const avoid = $<HTMLInputElement>("avoid");
  lam.max = String(index.lambdaSteps.length - 1);
  const apply = (v: Settings) => {
    lam.value = String(index.lambdaSteps.indexOf(v.lambda));
    mu.value = String(v.mu);
    depth.value = String(v.depth);
    avoid.checked = v.avoid;
    // ★★入れた値がそのまま保たれたか**確かめる**。`step` が刻まれていると
    //   ブラウザが近い目盛りへ丸め、**校正点を選べないまま黙って動く。**
    //   2026-09-22 に実際にそうなっていた（1.407 → 1.40 ＝ 表示も「中」になる）。
    if (Number(depth.value) !== v.depth) {
      console.warn(
        `雨の強さが丸められた: ${v.depth} → ${depth.value}` +
          "（input#depth の step を確認すること）",
      );
    }
  };
  // ★前に変えた設定を戻す（2026-12-12）。覚えるのはつまみとチェックだけ（→ settings.ts）
  apply(loadSettings(defaults(), index.lambdaSteps));

  const changed = () => {
    saveSettings(settings());
    showParams();
    if (points.from && points.to) route();
  };
  for (const el of [lam, mu, depth, avoid]) {
    el.addEventListener("change", changed);
    el.addEventListener("input", showParams);
  }
  $("params-reset").addEventListener("click", () => {
    apply(defaults());
    changed();
  });
  showParams();
}

/** 経路と結果を消す。★計算中なら、その結果も捨てる（あとから経路が描かれないように） */
function clearResult() {
  reqId++;
  reveal = false;
  setBusy(null);
  const none: FeatureCollection = { type: "FeatureCollection", features: [] };
  handles.setRoute(none);
  handles.setBaseline(none);
  handles.setOverlay(none);
  handles.focusSegment(null);
  $("hazards").innerHTML = "";
  hideProfile();
  $("out").innerHTML = "";
  $("err").innerHTML = "";
  $("stats").hidden = true;
  $("map-summary").hidden = true;
}

/**
 * 浸水想定区域の重ね表示（2026-10-11）。★経路の計算には使わない。
 * ★内水は配信が一部の市町村だけ。**地図の中心の市区町村が配信対象かを出す**（空白を「安全」と読ませない。利用者の要望）。
 *   市区町村は places.json の最寄りの地名から引く（面は持っていないので、境の近くでは隣を返すことがある）。
 */
function wireHazards() {
  $("naisui-n").textContent = `${naisui.munis.length} 市町村・${naisui.date}時点`;
  const cov = $("naisui-cov");
  const tcov = $("hightide-cov");
  let places: Awaited<ReturnType<typeof loadPlaces>> | null = null;
  const on = (id: string) => $<HTMLInputElement>(id).checked;
  // ★ポータルに無い市区町村の面（藤沢市）。地図がその範囲に掛かったときだけ読む・出す
  const showExtras = () => {
    const b = handles.map.getBounds();
    for (const x of NAISUI_EXTRA) {
      const hit = on("naisui") && b.getWest() < x.bbox[2] && b.getEast() > x.bbox[0] && b.getSouth() < x.bbox[3] && b.getNorth() > x.bbox[1];
      handles.setPolygonOverlay(`naisui-x-${x.muni}`, dataUrl(x.file), x.attribution, hit);
    }
  };
  /** 地図の中心の市区町村（分からなければ null）。★配信の有無を出すときにだけ使う */
  const centerMuni = (): string | null | undefined => {
    if (!places) return undefined; // まだ読み込み中
    const c = handles.map.getCenter();
    return places.nearestMuni(c.lng, c.lat, 5);
  };
  const say = (el: HTMLElement, text: string, bad = false) => {
    el.textContent = text;
    el.classList.toggle("bad", bad);
  };
  const showCoverage = () => {
    showExtras();
    $("naisui-extra").hidden = true;
    if (!on("naisui") && !on("hightide")) return;
    const wide = handles.map.getZoom() < 10;
    const muni = wide ? null : centerMuni();
    if (on("naisui")) {
      if (wide) say(cov, "地図を拡大すると、地図の中心の市区町村に内水浸水想定区域が配信されているかを表示します。");
      else if (muni === undefined) say(cov, "市区町村を調べています…");
      else if (!muni) say(cov, "地図の中心の市区町村が分かりません（近くに地名のデータがありません）。");
      else if (naisuiCovered(muni)) say(cov, `地図の中心（${muni}）の内水浸水想定区域を表示しています。`);
      else if (naisuiExtraFor(muni)) {
        const x = naisuiExtraFor(muni)!;
        say(cov,
          `地図の中心（${muni}）の内水浸水想定区域を表示しています（ハザードマップポータルには無いため、` +
            `${x.muni}の区域図から作った面です。色分けは下の「${x.muni}」の凡例）。`);
        $("naisui-extra-src").textContent = `出典: ${x.source}`;
        $("naisui-extra").hidden = false;
      } else
        say(cov,
          `地図の中心（${muni}）の内水浸水想定区域は配信されていません。` +
            "着色が無くても浸水しないという意味ではありません。市区町村のハザードマップを確認してください。", true);
    }
    if (on("hightide")) {
      const pref = muni ? muni.split(" ")[0] : null;
      if (wide) say(tcov, "地図を拡大すると、地図の中心の都道府県に高潮浸水想定区域が配信されているかを表示します。");
      else if (muni === undefined) say(tcov, "都道府県を調べています…");
      else if (!pref) say(tcov, "地図の中心の都道府県が分かりません（近くに地名のデータがありません）。");
      else if (HIGHTIDE_PREFS.includes(pref)) say(tcov, `地図の中心（${pref}）の高潮浸水想定区域を表示しています。`);
      else if (LANDLOCKED_PREFS.includes(pref)) say(tcov, `地図の中心（${pref}）は海に面していないため、高潮浸水想定区域はありません。`);
      else
        say(tcov,
          `地図の中心（${pref}）の高潮浸水想定区域は配信されていません（作成中の場合があります）。` +
            "着色が無くても浸水しないという意味ではありません。都道府県・市区町村のハザードマップを確認してください。", true);
    }
  };
  handles.map.on("moveend", showCoverage);
  // ★チェック欄 → 重ねるレイヤ。土砂災害警戒区域等は現象ごとの3枚を一緒に出す
  const groups: Record<string, HazardKey[]> = {
    naisui: ["naisui"],
    flood_l2: ["flood_l2"],
    hightide: ["hightide"],
    lsld: ["lsld_dosekiryu", "lsld_kyukeisha", "lsld_jisuberi"],
  };
  for (const [id, keys] of Object.entries(groups)) {
    const el = $<HTMLInputElement>(id);
    el.addEventListener("change", () => {
      for (const k of keys) handles.setHazard(k, el.checked);
      $(`${id}-info`).hidden = !el.checked;
      showCoverage(); // ★消すときも藤沢市の面を消す
      // ★配信の有無を出すレイヤだけ、市区町村を引くための地名データを読む
      if (!el.checked || (id !== "naisui" && id !== "hightide") || places) return;
      loadPlaces(dataUrl("places.json.gz"))
        .then((idx) => {
          places = idx;
          showCoverage();
        })
        .catch(() => {
          const msg = "市区町村を調べるためのデータを読み込めませんでした。通信の状態を確かめてください。";
          say(cov, msg, true);
          say(tcov, msg, true);
        });
    });
  }
}

function settings(): Settings {
  return {
    lambda: index.lambdaSteps[Number($<HTMLInputElement>("lambda").value)],
    mu: Number($<HTMLInputElement>("mu").value),
    depth: Number($<HTMLInputElement>("depth").value),
    avoid: $<HTMLInputElement>("avoid").checked,
  };
}

function showParams() {
  const p = settings();
  $("lambda-v").textContent = String(p.lambda);
  $("mu-v").textContent = p.mu.toFixed(1);
  // ★mm/h の目盛りにしない（校正点が1点しかなく、予報と誤読される）
  $("depth-v").textContent = p.depth >= index.calibratedDepthM ? "強" : p.depth > 0.6 ? "中" : "弱";
  $("params-note").hidden = isDefault(p, defaults());
}

/** 地点を入れ替えたあとの画面。両方決まっていれば経路を計算する */
function applyPoints(next: Points) {
  points = next;
  pick = null;
  renderPoints();
  clearResult();
  sayNext();
  if (points.from && points.to) {
    reveal = true;
    route();
  }
}

function renderPoints() {
  for (const slot of SLOTS) {
    // ★書きかけの文字も、決まっている地点の名前に戻す（欄と地図の点が食い違わないように）
    $<HTMLInputElement>(`search-${slot}`).value = points[slot]?.label ?? "";
    $(`search-out-${slot}`).innerHTML = "";
    const b = document.querySelector<HTMLButtonElement>(`#pt-${slot} .pt-pick`)!;
    b.textContent = pick === slot ? "やめる" : "地図で選ぶ";
    b.setAttribute("aria-pressed", String(pick === slot));
  }
  $<HTMLButtonElement>("swap").disabled = !points.from && !points.to;
  document.body.classList.toggle("picking", !!pick);
  clearTimeout(hintTimer); // 「地図で選ぶ」の案内を、前の案内のタイマーで消さない
  $("pick-prompt").textContent = pick ? `地図をタップして${SLOT_NAME[pick]}を選んでください` : "";
  $("pick-prompt").hidden = !pick;
  handles.setEnds({
    type: "FeatureCollection",
    features: SLOTS.flatMap((kind): Feature[] => {
      const p = points[kind];
      return p ? [{ type: "Feature", properties: { kind }, geometry: { type: "Point", coordinates: [p.lon, p.lat] } }] : [];
    }),
  });
}

/** 出発地・目的地の欄のボタン（2026-12-12） */
function wirePoints() {
  for (const slot of SLOTS) {
    document.querySelector<HTMLButtonElement>(`#pt-${slot} .pt-pick`)!.onclick = () => {
      pick = pick === slot ? null : slot;
      renderPoints();
    };
  }
  $("swap").onclick = () => applyPoints(swapPoints(points));
  $("clear").onclick = () => {
    $("locate-msg").hidden = true;
    applyPoints({ from: null, to: null });
  };
  renderPoints();
  wireLocate();
}

/**
 * F-01 現在地（藤沢版の規則を継承）。
 *
 * ★位置情報は端末内でのみ使う。送信も保存もしない（ルール6）。localStorage にも置かない。
 * ★範囲の外なら断る。判定は地図の赤い破線・ワーカーと**同じ coverage** を使う。
 *   道路への寄せ距離はワーカーが見る（遠くの道へ勝手に寄せない）。
 * ★★Geolocation は**安全なコンテキスト（HTTPS / localhost）でしか動かない**（T-26 と同じ）。
 *   LAN の IP で開くと使えない。黙ってボタンを消さず、理由を出す。
 */
function wireLocate() {
  const btns = SLOTS.map((slot) => [slot, document.querySelector<HTMLButtonElement>(`#pt-${slot} .pt-here`)!] as const);
  const msg = $("locate-msg");
  const say = (text: string, bad = false) => {
    msg.textContent = text;
    msg.classList.toggle("bad", bad);
    msg.hidden = false;
  };
  if (!window.isSecureContext || !navigator.geolocation) {
    for (const [, b] of btns) b.hidden = true;
    say("★現在地はこの開き方では使えません（位置情報は HTTPS で開いたときだけ使えます）。");
    return;
  }
  const enable = (on: boolean) => {
    for (const [, b] of btns) b.disabled = !on;
  };
  for (const [slot, btn] of btns) btn.onclick = () => {
    enable(false);
    say("現在地を取得しています…");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        enable(true);
        const { longitude: lon, latitude: lat } = pos.coords;
        if (!getCoverage().contains(lon, lat)) {
          return say(
            `現在地の周辺には道路データがありません（対象: ${index.regionLabel ?? index.region}）。`,
            true,
          );
        }
        choose(slot, { lon, lat, label: "現在地" }, 14);
        say(`現在地を${SLOT_NAME[slot]}にしました。位置情報は端末内でのみ使い、送信していません。`);
      },
      (err) => {
        enable(true);
        say(
          err.code === err.PERMISSION_DENIED
            ? "位置情報の利用が許可されていません。ブラウザの設定を確認してください。"
            : err.code === err.TIMEOUT
              ? "現在地の取得に時間がかかりすぎました。"
              : "現在地を取得できませんでした。",
          true,
        );
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 },
    );
  };
}

/** 検索・現在地で地点を決めた。地図をそこへ寄せてから入れる（両方決まれば、経路の全体に合わせ直す） */
function choose(slot: Slot, p: Point, zoom: number) {
  handles.map.easeTo({ center: [p.lon, p.lat], zoom: Math.max(handles.map.getZoom(), zoom) });
  applyPoints(setPoint(points, slot, p));
}

/**
 * F-01 地名・駅・バス停・施設・住所・交差点名の検索。★データは検索欄に触れたときに初めて読む（→ search.ts・address.ts）。
 * ★選ぶと、その欄の地点だけが変わる（2026-12-12）。範囲の外・遠い道はワーカーが断る。
 * ★2026-12-10: 数字を含む語は住所（位置参照情報）も引いて先に出す。含まない語は、地名で見つからなかったときだけ
 *   住所（町の名前）を引く（SafeRoute と同じ）。
 */
const MAX_SEARCH_HITS = 8;
const loadAddresses = createAddressLoader(DATA_BASE);

function wireSearch(slot: Slot) {
  const input = $<HTMLInputElement>(`search-${slot}`);
  const out = $(`search-out-${slot}`);
  const url = dataUrl("places.json.gz");
  let hits: Hit[] = [];
  /** ★入力のたびに増やす。読み込み中に入力が変わった・候補を選んだあとに、古い結果を出さない */
  let seq = 0;
  const say = (html: string) => (out.innerHTML = `<p>${html}</p>`);
  const reset = () => {
    seq++;
    hits = []; // ★古い候補を残さない（Enter を押すと前の候補をもう一度選んでしまう）
    out.innerHTML = "";
  };

  const choosing = (h: Hit) => {
    reset();
    input.blur(); // 画面のキーボードを閉じて、地図を見えるようにする
    choose(slot, { lon: h.lon, lat: h.lat, label: `${h.name}（${h.muni}）` }, h.blockMissing ? 15 : 16);
  };

  const render = async () => {
    const q = input.value;
    const mine = ++seq;
    if (!q.trim()) {
      reset(); // ★欄を空にしても地点は消さない（打ち替えの途中でルートが消えないように）。欄を離れると名前が戻る
      return;
    }
    hits = []; // ★前の語の候補を Enter で選ばせない
    // ★地図の上の「処理中」は使わない（文字を入れるたびに点滅し、経路の計算中の表示も消していた）
    if (!out.innerHTML) say("検索データを読み込んでいます（初回だけ・約9MB）…");
    const addr = () => loadAddresses().then((ix) => ix.search(q));
    let [pr, ar]: [
      PromiseSettledResult<{ hits: Hit[]; more: boolean }>,
      PromiseSettledResult<{ hits: Hit[]; more: boolean } | null>,
    ] = await Promise.allSettled([
      loadPlaces(url).then((ix) => ix.search(q)),
      looksLikeAddress(q) ? addr() : Promise.resolve(null),
    ]);
    if (ar.status === "fulfilled" && !ar.value && pr.status === "fulfilled" && !pr.value.hits.length) {
      [ar] = await Promise.allSettled([addr()]);
    }
    if (mine !== seq || input.value !== q) return; // 入力が変わった・ほかの操作で地点が決まった
    const failed = [pr, ar].filter((r) => r.status === "rejected");
    for (const r of failed) console.error("検索データ:", (r as PromiseRejectedResult).reason);
    const p = pr.status === "fulfilled" ? pr.value : { hits: [], more: false };
    const a = ar.status === "fulfilled" ? ar.value : null;
    // ★住所の町字と同じ町丁目・大字（同じ名前・同じ市区町村）は住所の方だけ出す
    const ah = a ? a.hits : [];
    const sameMuni = (x: string, y: string) => anorm(x).endsWith(anorm(y).replace(/^.*?[都道府県]/, ""));
    const dup = (h: Hit) =>
      (h.kind === "町丁目" || h.kind === "大字") && ah.some((x) => anorm(x.name) === anorm(h.name) && sameMuni(x.muni, h.muni));
    const all = [...ah, ...p.hits.filter((h) => !dup(h))];
    hits = all.slice(0, MAX_SEARCH_HITS);
    const more = all.length > MAX_SEARCH_HITS || p.more || !!a?.more;
    if (!hits.length) {
      say(
        failed.length
          ? "検索データを読み込めませんでした。通信の状態を確かめて、もう一度入力してください。"
          : `該当がありません。<b>よみがなでは探せません</b>。漢字で、住所（例: 藤沢市羽鳥5丁目2番）・駅名・施設名・交差点名を入力してください。
        駅・施設は OpenStreetMap にあるものだけで、網羅していません。`,
      );
      return;
    }
    out.innerHTML =
      hits
        .map(
          (h, i) =>
            `<button role="option" data-i="${i}"><span>${esc(h.name)}<span class="mu">${esc(h.muni)}` +
            (h.blockMissing ? `。${esc(h.blockMissing)}番・番地は見つからないので、町の代表点` : "") +
            `</span></span><span class="k">${esc(h.kind)}</span></button>`,
        )
        .join("") +
      (more ? `<p>ほかにも候補があります。市区町村名や丁目まで入力して絞り込んでください。</p>` : "") +
      (failed.length ? `<p>一部の検索データを読み込めませんでした（通信の状態を確かめてください）。</p>` : "");
    for (const b of out.querySelectorAll<HTMLButtonElement>("button")) {
      b.onclick = () => choosing(hits[Number(b.dataset.i)]);
    }
  };

  input.oninput = () => void render();
  input.onfocus = () => input.select(); // 決めた地点の名前を、そのまま打ち替えられるように
  input.onblur = () => {
    // 候補を出していない書きかけは、決まっている地点の名前に戻す。候補が出ている間は残す（押せなくなるため）
    if (!out.innerHTML) input.value = points[slot]?.label ?? "";
  };
  input.onkeydown = (e) => {
    // ★日本語入力の変換を確定する Enter で候補を選ばない（Safari は確定後に keyCode 229 が来る）
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === "Enter" && input.value.trim() && hits.length) {
      e.preventDefault();
      choosing(hits[0]);
    } else if (e.key === "Escape") {
      e.preventDefault(); // ★ブラウザに欄を空にさせない（地点が消える）
      reset();
      input.value = points[slot]?.label ?? "";
    }
  };
}

// ★処理中の表示（2026-10-08）。null で消す
let busy = false;
function setBusy(text: string | null) {
  busy = text !== null;
  $("busy").hidden = !busy;
  if (text !== null) $("busy-text").textContent = text;
}
/** 処理中に地図をタップされたとき。★出発地・目的地を変えず、処理中だと知らせる */
function nudgeBusy() {
  const el = $("busy");
  $("busy-text").textContent = "計算中です。終わるまでお待ちください";
  el.classList.remove("nudge");
  void el.offsetWidth; // アニメーションをやり直す
  el.classList.add("nudge");
}

/** 両方決まっているときのタップ。★ルートは変えず、変え方だけを少しの間出す */
let hintTimer = 0;
function hintTap() {
  const el = $("pick-prompt");
  el.textContent = "地点を変えるときは「地図で選ぶ」を押してください";
  el.hidden = false;
  clearTimeout(hintTimer);
  hintTimer = window.setTimeout(() => (el.hidden = true), 2500);
}

function onMapClick(lon: number, lat: number) {
  if (!worker) return; // index.json を読み込み中（地図だけ先に出ている）
  if (busy) return nudgeBusy();
  const slot = slotForTap(points, pick);
  if (!slot) return hintTap();
  applyPoints(setPoint(points, slot, { lon, lat, label: "地図で選んだ地点" }));
}

/** ★ワーカーの初期化に失敗したときの案内。以後の経路の要求はワーカーへ送らず、これを出し直す */
let initFailed: string | null = null;
let workerReady = false;

function route() {
  // ★初期化に失敗したワーカーへ送ると、汎用の null 参照エラーが返って案内を上書きしてしまう
  //   （2026-09-24 のレビューで指摘）
  if (initFailed) {
    showError(initFailed);
    return;
  }
  const id = ++reqId;
  $("status").textContent = "経路を計算しています…";
  setBusy("経路を計算しています…");
  $("map-summary").classList.add("stale"); // 前の結果が古いことを示す
  const { avoid, ...p } = settings();
  const { from, to } = points;
  worker.postMessage({
    type: "route", id, from: [from!.lon, from!.lat], to: [to!.lon, to!.lat], ...p, avoidUnderpass: avoid,
  });
}

/** 経路を出せないとき。★パネルのどこを見ていても気づけるように、地図の上にも出す */
function showError(html: string) {
  clearResult();
  $("err").innerHTML = html;
  const box = $("map-summary");
  box.textContent = "経路を出せませんでした（操作パネルの案内を見てください）";
  box.classList.remove("stale");
  box.hidden = false;
  scrollPanelTo($("err"));
}

/** パネルの中だけを送る（scrollIntoView はページ全体まで動かすことがある） */
function scrollPanelTo(el: HTMLElement) {
  const panel = $("panel");
  const top = el.getBoundingClientRect().top - panel.getBoundingClientRect().top + panel.scrollTop - 8;
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  panel.scrollTo({ top: Math.max(0, top), behavior: still ? "auto" : "smooth" });
}

function onWorker(ev: MessageEvent) {
  const m = ev.data;
  if (m.type === "ready") {
    workerReady = true;
    outline = m.outline ?? null;
    drawCoverage();
    return;
  }
  if (m.type === "progress") {
    if (m.id === reqId)
      setBusy(`道路データを読み込んでいます（${m.meshes} 枚目・${Number(m.mb).toFixed(1)}MB）…`);
    return;
  }
  if (m.type === "error") {
    if (m.id !== undefined && m.id !== reqId) return; // 古い要求の失敗で、いまの計算を止めない
    $("status").textContent = "";
    // ★★アプリだけ新しく、データが以前の Service Worker のキャッシュのまま、という組み合わせ。
    //   データの形式を上げた直後に起きる（2026-09-24 に手元で実際に起きた）。
    //   新しい Service Worker が待機しているので、「新しいデータに更新」を押せば直る。
    const stale = String(m.message).includes("配布データの形式が違う");
    const html =
      `<div class="box alert"><b>${stale ? "データの更新が必要です" : "エラー"}</b><div>` +
      (stale
        ? "アプリが新しくなりましたが、端末に保存されたデータが古いままです。" +
          "画面の「新しいデータに更新」を押してください。"
        : esc(m.message)) +
      "</div></div>";
    showError(html);
    // ★準備完了の前に届いたエラー＝初期化の失敗。以後の要求はワーカーへ送らない
    if (!workerReady) initFailed = html;
    if (stale) navigator.serviceWorker?.getRegistration().then((r) => r?.update()).catch(() => {});
    return;
  }
  if (m.type !== "route") return;
  const r = m as RouteResult;
  if (r.id !== reqId) return; // 古い応答は捨てる
  setBusy(null);
  $("status").textContent = "";

  $("stats").hidden = !r.stats;
  $("stats-out").innerHTML = statsHtml(r);

  if (!r.ok) {
    showError(`<div class="box alert"><b>経路が見つかりません</b><div>${esc(r.reason ?? "")}</div></div>`);
    return;
  }
  $("err").innerHTML = "";
  drawRoute(r);
  $("out").innerHTML = summaryHtml(r);
  showMapSummary(r, renderHazards(r));
  renderProfile(r);
  if (reveal) {
    reveal = false;
    handles.fitRoute(
      [r.geometry, r.baselineGeometry].filter(Boolean) as FeatureCollection[],
      overlayBottom(),
    );
    scrollPanelTo($("params"));
  }
}

/** 地図の上に重ねた要点の下端（地図の上端からの px） */
const overlayBottom = () => $("map-over").offsetTop + $("map-over").offsetHeight;

/** 結果の要点を地図の上に重ねる（2026-12-12） */
function showMapSummary(r: RouteResult, found: { count: number; meters: number }) {
  const box = $("map-summary");
  box.innerHTML = summaryRows(r, found)
    .map((x) => {
      const ln = x.line
        ? `<span class="ln ln-${x.line}" role="img" aria-label="${x.line === "route" ? "太い実線" : "灰色の破線"}"></span>`
        : "";
      const body = `${ln}<b>${esc(x.name)}</b> ${esc(x.text)}`;
      return x.list ? `<button type="button" id="to-hazards">${body}<span class="go">一覧 ▼</span></button>` : `<p>${body}</p>`;
    })
    .join("");
  // ★一覧はつまみより下にあり、ルートが出るとつまみまで送るので、そのままでは一覧に気づけない（2026-12-12 利用者の指摘）
  const go = document.getElementById("to-hazards");
  if (go) go.onclick = () => scrollPanelTo($("hazards"));
  box.classList.remove("stale");
  box.hidden = false;
}

/** F-03 ルート標高プロファイル。★標高が1点も無い経路では出さない */
function renderProfile(r: RouteResult) {
  const cv = $<HTMLCanvasElement>("profile");
  const note = $("profile-note");
  const fc = r.geometry as FeatureCollection | undefined;
  cv.hidden = false;
  const ok = !!fc && !!r.elev && drawProfile(cv, fc, r.elev, r.elevLow ?? []);
  cv.hidden = !ok;
  note.hidden = !ok;
  if (ok) {
    note.innerHTML =
      "標高プロファイル。<b>立体交差の下では標高データが橋の路面を測っている</b>ため、" +
      "実際の路面と食い違う区間があります（灰色の帯）。" +
      "<b>橋の上</b>は標高データが橋の下の地面を、<b>トンネルの中</b>は上の山の地表を測るため、" +
      "どちらも両端を結んだ破線で示しています。" +
      "標高データが無い区間は線を切っています（0m として描きません）。" +
      (r.elevLow?.some(Boolean)
        ? "<b>細かい点線</b>は精度の低い標高（10mメッシュ・誤差の目安 5m）の区間です。"
        : "");
  }
}

function hideProfile() {
  $("profile").hidden = true;
  $("profile-note").hidden = true;
}

const KIND_CLASS: Record<HazardKind, string> = {
  unknown: "hz-unknown", nodata: "hz-unknown", known: "hz-known", topo: "hz-topo", topolow: "hz-topo",
};

/**
 * F-08 経路上の注意地点一覧（藤沢版の規則を継承）。
 *
 * ★件数を切ったことを隠さない。maxItems で頭を切ったら「ほか N か所」を必ず出す。
 * ★選ぶのは危険な順、並べるのは経路の順。
 * ★T-02: 一覧に出ていない区間が安全という意味にならないよう、末尾に断りを置く。
 * 戻り値は注意地点の総数と長さの合計（地図の上の要点に出す）。
 */
function renderHazards(r: RouteResult): { count: number; meters: number } {
  const el = $("hazards");
  handles.focusSegment(null);
  const cfg = index.hazardList;
  const fc = r.geometry as FeatureCollection | undefined;
  if (!cfg || !fc) {
    el.innerHTML = "";
    return { count: 0, meters: 0 };
  }
  const all = buildHazardList(fc, { mergeGapM: cfg.mergeGapM });
  if (!all.length) {
    el.innerHTML =
      `<h3>経路上の注意地点</h3>
       <p class="note">この雨の強さでは、経路上に該当する区間はありません。
       <b>該当が無いことは安全を意味しません。</b>
       地形データは排水管の能力を反映できず、アンダーパスも検出しきれていない可能性があります。</p>`;
    return { count: 0, meters: 0 };
  }
  const shown = all.slice(0, cfg.maxItems).sort((a, b) => a.fromM - b.fromM);
  const rows = shown
    .map((h, i) => {
      const road = h.road ? `<span class="rd">${esc(h.road)}</span>` : "";
      return `<button class="${KIND_CLASS[h.kind]}" data-i="${i}">
        <span class="wh">${esc(hazardWhere(h))}</span>${road}
        <span class="wt">${hazardWhat(h)}</span>
        <span class="mt">区間 ${fmtLen(h.toM - h.fromM)}</span>
      </button>`;
    })
    .join("");
  const rest = all.length - shown.length;
  el.innerHTML =
    `<h3>経路上の注意地点（${all.length}か所）</h3>
     <div class="hzlist">${rows}</div>` +
    (rest > 0
      ? `<p class="note">危険な順に${cfg.maxItems}か所を選び、経路の順に並べています。ほか ${rest} か所。</p>`
      : "") +
    `<p class="note"><b>ここに出ていない区間が安全という意味ではありません。</b>
     地形データは排水管の能力を反映できず、アンダーパスも検出しきれていない可能性があります。</p>` +
    // ★NK-09: 道路冠水想定箇所を通るときは、その出典と免責をこの場で示す
    (all.some((h) => h.kind === "known")
      ? `<p class="note">道路冠水注意箇所は、各道路管理者の公表資料（PDF）をもとに<b>本アプリが位置を推定</b>して
         表示しています。国・自治体の公式な情報ではありません。地図の印を押すと元の資料と確かめ方を示します。
         掲載箇所以外でも冠水が発生する可能性があります。通行の際は現地の案内や規制情報に従ってください。</p>`
      : "");
  for (const b of el.querySelectorAll<HTMLButtonElement>(".hzlist button")) {
    b.onclick = () => {
      for (const o of el.querySelectorAll(".hzlist button")) o.classList.remove("on");
      b.classList.add("on");
      handles.focusSegment(shown[Number(b.dataset.i)].lines, overlayBottom());
    };
  }
  return { count: all.length, meters: all.reduce((a, h) => a + h.toM - h.fromM, 0) };
}

function drawRoute(r: RouteResult) {
  // ワーカーから座標も返してもらう形にしていないので、ここでは区画の枠だけ更新する。
  // ★経路の線はワーカーが返した geometry を使う（下の worker 側の拡張で埋める）
  const fc = (r as unknown as { geometry?: FeatureCollection }).geometry;
  if (fc) handles.setRoute(fc);
  const base = (r as unknown as { baselineGeometry?: FeatureCollection }).baselineGeometry;
  handles.setBaseline(base ?? { type: "FeatureCollection", features: [] });
  // ★読み込み済みの区画の点灯区間・判定不能区間（経路の周りだけ）
  handles.setOverlay(((r as unknown as { overlay?: FeatureCollection }).overlay) ?? { type: "FeatureCollection", features: [] });

  if (r.stats) {
    const codes = (r as unknown as { meshCodes?: string[] }).meshCodes ?? [];
    lastMeshes = new Set(codes);
    handles.setMeshes({
      type: "FeatureCollection",
      features: [...lastMeshes].map((c) => {
        const [w, s, e, n] = meshBbox(c);
        return {
          type: "Feature",
          properties: { code: c },
          geometry: {
            type: "LineString",
            coordinates: [
              [w, s],
              [e, s],
              [e, n],
              [w, n],
              [w, s],
            ],
          },
        } as Feature;
      }),
    });
  }
}

function summaryHtml(r: RouteResult): string {
  const min = (s: number) => `${Math.round(s / 60)}分`;
  let html = `<div class="box"><b>所要 約${min(r.seconds!)}</b>`;
  // ★除外モードでも、ほかに道が無いので通るアンダーパス等（出発地・目的地のすぐ近くに多い）
  if ((r.unavoidable ?? 0) > 0) {
    html +=
      `<div class="warn">★アンダーパス・冠水想定箇所を<b>避けられない区間を ${r.unavoidable} か所</b>通ります。` +
      `ほかに道が無いためです（出発地・目的地のすぐ近くに多い）。上の「経路上の注意地点」で場所を確かめてください。</div>`;
  }
  if (r.baselineSeconds && r.baselineSeconds > 0) {
    const ratio = r.seconds! / r.baselineSeconds;
    const diff = Math.round((r.seconds! - r.baselineSeconds) / 60);
    html +=
      `<div class="sub">最速の経路より <b>+${diff}分</b>（約${ratio.toFixed(2)}倍）</div>` +
      (ratio > index.acceptableTimeRatio
        ? `<div class="warn">★迂回の影響が大きい経路です。` +
          `アンダーパスの除外を外すと短くなることがあります。</div>`
        : "");
  }
  html += "</div>";
  return html;
}

/**
 * ★P-7 を実機でやり直すための実測値。隠さずそのまま出す。
 *
 * ★★**時間を2行に割った**（2026-09-21）。A* は途中で区画を読みに行くので、
 *   1つの数字にすると**回線の速さが探索の速さに混ざる。**
 *   実機の 4km で 659ms と出たが、そのうち何割が通信かが分からなかった。
 *   **NK-06 の性能要件は「探索そのもの」で決める。**
 *
 * ★★**通信量は `bytesGzip`（配信物の大きさ）で出す。**
 *   ブラウザが受け取ったバイト数は、配信側が `Content-Encoding: gzip` を
 *   付けるかどうかで**圧縮前にも圧縮後にもなる**（T-14）。
 *   実機で 20 区画が 20.55MB と出た（配信物は全 56 区画で 16.6MB）のがこれ。
 */
function statsHtml(r: RouteResult): string {
  if (!r.stats) return "";
  const s = r.stats;
  const mb = (b: number) => `${(b / 1e6).toFixed(2)} MB`;
  return (
    `<div class="box stats"><b>実測</b><table>` +
    row("読み込んだ区画", `${s.meshesTotal} 枚`) +
    row("通信量（累計）", mb(s.bytesGzip)) +
    row("展開後（累計）", mb(s.bytesRaw)) +
    row("確定ノード", s.settled.toLocaleString()) +
    row("★探索そのもの", `${s.msSearch} ms`) +
    row("区画の取得・展開", `${s.msLoad} ms`) +
    row("合計", `${s.ms} ms`) +
    (s.rounds[0]
      ? row("直線距離", `${s.rounds[0].km} km`) +
        row("道路への寄せ", `${s.rounds[0].snapM} m`) +
        row("★途中で読んだ区画", `${s.rounds[0].fringe} 回`)
      : "") +
    `</table><div class="note">★区画はキャッシュされます。` +
    "同じ地域で続けて引くと、2本目以降はほとんど増えません。<br>" +
    // ★T-14: 受け取ったバイト数は配信側の設定で意味が変わる。どちらだったか出す
    (s.meshesPreDecompressed > 0
      ? `★この配信は <code>.gz</code> を先に展開しています（${s.meshesPreDecompressed} 枚）。` +
        `ブラウザが受け取ったのは ${mb(s.bytesReceived)} ＝展開後の大きさで、` +
        `回線を通ったのは上の「通信量」のほうです。`
      : `★受け取ったのは ${mb(s.bytesReceived)}（圧縮済みのまま）。`) +
    "</div></div>"
  );
}

const row = (k: string, v: string) => `<tr><th>${k}</th><td>${v}</td></tr>`;
const esc = (s: string) => s.replace(/[<>&]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" })[c]!);

boot().catch((err) => {
  $("status").textContent = "";
  $("err").innerHTML = `<div class="box alert"><b>起動できません</b><div>${esc(
    String(err?.message ?? err),
  )}</div></div>`;
});

export { STATE };
