/**
 * F-01 地名・駅・バス停・施設・交差点名の検索（全国版）。NK-12 決定 2026-09-28: **OSM を同梱**して端末内で引く。
 * ★2026-12-10（利用者判断）: 駅・バス停・主な施設を足した（SafeRoute と同じ種別）。データは `places.json.gz`
 *   （圧縮前は 25MiB を超える）。番地まで書いた住所は `address.ts`（位置参照情報）が引く。
 *
 * ★地理院の住所検索 API は使わない（仕様変更のたびに保守が要る。国土地理院も
 *   「主に地理院地図からの利用を想定」「予告なく変更する場合がある」としている）。
 * ★データ（`data/places.json.gz`、全国で約9MB）は**検索欄を使い始めたときに初めて読む**。
 *   起動を重くしない。オフラインでも Service Worker の data キャッシュから読める。
 * ★ここで探せるのは町丁目・大字・地区・駅・バス停・施設と、名前の付いた信号交差点。**よみがなでは探せない。**
 *   網羅は保証しない（地域でばらつく）。画面に書く。
 * ★同名が全国に多い（「本町」等）。候補ごとに「都道府県 市区町村」を出す。
 *   「藤沢市 羽鳥」のように市区町村名を前に付けて絞り込める。
 */

export interface PlaceData {
  version: number;
  maxResults: number;
  kinds: string[];
  munis: string[];
  name: string[];
  k: number[];
  m: number[];
  lon: number[];
  lat: number[];
}

export interface Hit {
  name: string;
  kind: string;
  muni: string;
  lon: number;
  lat: number;
  /** 住所で、書かれた番・番地が見つからず町字の点を出したとき、その番号 */
  blockMissing?: string;
}

/** places.json.gz の形の版（2: 駅・バス停・施設を足し gzip にした） */
export const PLACES_VERSION = 2;

/** 読み込みの失敗。key は dataLoadFailed（通信）/ dataCorrupt（中身）/ dataFormatUnsupported（版） */
export class DataError extends Error {
  key: string;
  constructor(key: string, detail: string) {
    super(`${key}: ${detail}`);
    this.key = key;
  }
}

type FetchFn = (url: string) => Promise<Response>;
const defaultFetch: FetchFn = (url) => fetch(url);

/**
 * gzip した JSON（または gzip していない JSON）を読む。
 * ★先頭 2 バイト（0x1f 0x8b）で見分ける。配信側が Content-Encoding で gzip を外して返すことがあるため。
 */
export async function fetchJson(url: string, fetchFn: FetchFn = defaultFetch): Promise<unknown> {
  let buf: ArrayBuffer;
  try {
    const res = await fetchFn(url);
    if (!res || !res.ok) throw new Error(`HTTP ${res && res.status}`);
    buf = await res.arrayBuffer();
  } catch (e) {
    throw new DataError("dataLoadFailed", `${url}: ${(e as Error)?.message}`);
  }
  const head = new Uint8Array(buf, 0, Math.min(2, buf.byteLength));
  if (head.length === 2 && head[0] === 0x1f && head[1] === 0x8b) {
    try {
      const st = new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"));
      buf = await new Response(st).arrayBuffer();
    } catch (e) {
      throw new DataError("dataCorrupt", `${url}: gzip ${(e as Error)?.message}`);
    }
  }
  try {
    return JSON.parse(new TextDecoder().decode(buf));
  } catch {
    throw new DataError("dataCorrupt", `${url}: JSON でない`);
  }
}

// 漢数字の並び（十を 1 つまで）を算用数字にする（SafeRoute と同じ）。OSM の名前は「南4条西」「北24条」と
// 書くことが多いため。名前と検索語の両方に当てるので、「一宮」も「1宮」になるが、どちらで探しても見つかる
const KANJI_DIGIT: Record<string, number> = { 〇: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const kanjiNum = (m: string) => {
  const i = m.indexOf("十");
  if (i < 0) return m.split("").map((c) => KANJI_DIGIT[c]).join("");
  if (m.indexOf("十", i + 1) >= 0 || i > 1 || m.length - i > 2) return m;
  const tens = i === 0 ? 1 : KANJI_DIGIT[m[0]];
  const ones = i === m.length - 1 ? 0 : KANJI_DIGIT[m[i + 1]];
  return String(tens * 10 + ones);
};

/** 表記ゆれを吸収する。全角英数・大小文字・空白・漢数字を畳む */
export const norm = (t: string) =>
  String(t ?? "").normalize("NFKC").toLowerCase().replace(/\s+/g, "").replace(/[〇一二三四五六七八九十]+/g, kanjiNum);

export class PlaceIndex {
  private d: PlaceData;
  private names: string[];
  /** 「市区町村＋名前」。市区町村名を前に付けた入力で引くため */
  private full: string[];
  constructor(d: PlaceData) {
    this.d = d;
    this.names = d.name.map(norm);
    // ★都道府県・市・区まで含めた全体（「横浜市 港北」「神奈川県 羽鳥」でも引けるように。7回目のレビュー）
    this.full = d.name.map((n, i) => norm(d.munis[d.m[i]] + n));
  }

  get size() {
    return this.d.name.length;
  }

  hit(i: number): Hit {
    const d = this.d;
    return {
      name: d.name[i],
      kind: d.kinds[d.k[i]],
      muni: d.munis[d.m[i]],
      lon: d.lon[i] / 1e5,
      lat: d.lat[i] / 1e5,
    };
  }

  /**
   * その地点に最も近い地名の市区町村（「都道府県 市区町村」）。`maxKm` より遠ければ null。
   * ★行政区域の面は持っていないので、**境の近くでは隣の市区町村を返すことがある**（内水の配信対象の目安に使う）。
   */
  nearestMuni(lon: number, lat: number, maxKm: number): string | null {
    const d = this.d;
    const k = Math.cos((lat * Math.PI) / 180);
    let best = -1;
    let bd = Infinity;
    for (let i = 0; i < d.lon.length; i++) {
      const dx = (d.lon[i] / 1e5 - lon) * k;
      const dy = d.lat[i] / 1e5 - lat;
      const q = dx * dx + dy * dy;
      if (q < bd) {
        bd = q;
        best = i;
      }
    }
    return best >= 0 && Math.sqrt(bd) * 111 <= maxKm ? d.munis[d.m[best]] : null;
  }

  /**
   * 名前の前方一致 → 名前の部分一致 → 「市区町村＋名前」の前方一致・部分一致 の順。
   * ★件数は `maxResults` で打ち切る。**打ち切ったことを返す**（黙って落とさない）。
   */
  search(query: string): { hits: Hit[]; more: boolean } {
    // ★空白で区切った語を**すべて含む**ものを探す（市区町村名と町名を別々に入れてよい）
    const toks = query.split(/[\s\u3000]+/).map(norm).filter(Boolean);
    if (!toks.length) return { hits: [], more: false };
    const last = toks[toks.length - 1];
    const max = this.d.maxResults;
    const all = (i: number) => toks.every((t) => this.full[i].includes(t));
    const tiers: ((i: number) => boolean)[] =
      toks.length === 1
        ? [(i) => this.names[i].startsWith(last), (i) => this.names[i].includes(last), all]
        : [(i) => all(i) && this.names[i].startsWith(last), all];
    const seen = new Set<number>();
    const out: number[] = [];
    let more = false;
    for (const t of tiers) {
      for (let i = 0; i < this.names.length; i++) {
        if (seen.has(i) || !t(i)) continue;
        if (out.length >= max) {
          more = true;
          break;
        }
        seen.add(i);
        out.push(i);
      }
      if (more) break;
    }
    return { hits: out.map((i) => this.hit(i)), more };
  }
}

const isStrings = (a: unknown) => Array.isArray(a) && a.every((x) => typeof x === "string");
const isIdx = (a: unknown, n: number) => Array.isArray(a) && a.every((v) => Number.isInteger(v) && v >= 0 && v < n);

/** 形を確かめる。★配信側が HTML を 200 で返すことがある（T-14）。中身で確かめる */
function parsePlaces(d: unknown): PlaceData {
  const p = d as PlaceData;
  if (!p || typeof p !== "object") throw new DataError("dataCorrupt", "places: object");
  if (p.version !== PLACES_VERSION) throw new DataError("dataFormatUnsupported", `places version=${p.version}`);
  const n = Array.isArray(p.name) ? p.name.length : -1;
  const ok =
    Number.isInteger(p.maxResults) && p.maxResults > 0 && isStrings(p.kinds) && isStrings(p.munis) && isStrings(p.name) &&
    (["k", "m", "lon", "lat"] as const).every((k) => Array.isArray(p[k]) && p[k].length === n) &&
    isIdx(p.k, p.kinds.length) && isIdx(p.m, p.munis.length) &&
    p.lon.every(Number.isInteger) && p.lat.every(Number.isInteger);
  if (!ok) throw new DataError("dataCorrupt", "places: columns");
  return p;
}

const loading = new Map<string, Promise<PlaceIndex>>();

/** ★URL ごとに一度だけ読む。失敗したら次の入力でもう一度試せるようにする */
export function loadPlaces(url: string, fetchFn: FetchFn = defaultFetch): Promise<PlaceIndex> {
  let p = loading.get(url);
  if (!p) {
    p = fetchJson(url, fetchFn).then((d) => new PlaceIndex(parsePlaces(d)));
    p.catch(() => loading.delete(url));
    loading.set(url, p);
  }
  return p;
}
