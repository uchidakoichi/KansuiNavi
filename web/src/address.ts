/**
 * F-01 住所（番・番地まで）の検索（2026-12-10、利用者判断で NK-12 を見直し。SafeRoute public/js/address.js から移植）。
 *
 * 国土交通省の位置参照情報から作った町字（大字・町丁目）の一覧と、市区町村ごとの街区のファイルを端末の中で引く。
 * ★検索語はどこへも送らない。**街区のファイルを読むときだけ、どの市区町村のファイルかが配信元に届く**
 *   （区画のファイルと同じ）。プライバシーポリシーに書いてある。
 *   addr.json                            今の版の名前（キャッシュしない）
 *   addr/<版>/towns.json.gz               町字の一覧（数字を含む語で初めて探したときに読む・約2MB）
 *   addr/<版>/b/<市区町村コード>.json.gz    その市区町村の街区（番・番地まで書いたときに読む）
 * ★街区レベルは都市計画区域相当の範囲だけ。無いところは町字の点を出し、番が見つからなかったと示す。
 */
import { DataError, fetchJson, norm, type Hit } from "./search.ts";

export const ADDR_FORMAT_VERSION = 1;
const MAX_RESULTS = 8;
/** 街区のファイルを読む市区町村の数（候補の上位から） */
const MAX_BLOCK_FILES = 3;

type FetchFn = (url: string) => Promise<Response>;

/** norm に加えて「ヶ・ヵ・ケ」「の・ノ」をそろえ、数字のあいだの「ー・−・の」などを「-」にする */
export function anorm(t: string): string {
  return norm(t)
    .replace(/(\d)(?:[ー−‐‑–—―]|の|之)(?=\d)/g, "$1-")
    .replace(/[ヶヵ]/g, "ケ")
    .replace(/の/g, "ノ");
}

/**
 * 町字の後ろ（丁目を除いたあと）の「5」「5番」「5番1号」「5-1」「1234番地」「1234番地5」などから、
 * 街区符号・地番（先頭の数）を取る。何も無ければ block は null。読めなければ null
 */
export function parseTail(rest: string): { block: string | null } | null {
  if (rest === "") return { block: null };
  const m = rest.match(/^-?(\d+)(?:番地?|-)?(?:\d+(?:号|番地?|-)?)?(?:\d+号?)?$/);
  return m ? { block: m[1] } : null;
}

export interface TownsData {
  formatVersion: number;
  pref: string[];
  muni: string[];
  code: string[];
  blocks: number[];
  town: string[];
  m: number[];
  lat: number[];
  lon: number[];
}

export interface BlocksData {
  code: string;
  towns: string[];
  t: number[];
  b: string[];
  h: number[];
  lat: number[];
  lon: number[];
}

const corrupt = (detail: string): never => {
  throw new DataError("dataCorrupt", "addr " + detail);
};
const sameLen = (d: Record<string, unknown>, keys: string[], n: number) =>
  keys.every((k) => Array.isArray(d[k]) && (d[k] as unknown[]).length === n);

export function parseTowns(x: unknown): TownsData {
  const d = x as TownsData;
  if (!d || typeof d !== "object") corrupt("towns object");
  if (d.formatVersion !== ADDR_FORMAT_VERSION) throw new DataError("dataFormatUnsupported", `addr formatVersion=${d.formatVersion}`);
  const r = d as unknown as Record<string, unknown>;
  const nm = Array.isArray(d.muni) ? d.muni.length : -1;
  if (nm < 0 || !sameLen(r, ["pref", "code", "blocks"], nm)) corrupt("munis");
  const n = Array.isArray(d.town) ? d.town.length : -1;
  if (n < 0 || !sameLen(r, ["m", "lat", "lon"], n)) corrupt("towns");
  if (!d.m.every((v) => Number.isInteger(v) && v >= 0 && v < nm)) corrupt("town muni");
  return d;
}

export function parseBlocks(x: unknown, code: string): BlocksData {
  const d = x as BlocksData;
  if (!d || typeof d !== "object" || d.code !== code) corrupt("blocks " + code);
  const n = Array.isArray(d.t) ? d.t.length : -1;
  if (n < 0 || !Array.isArray(d.towns) || !sameLen(d as unknown as Record<string, unknown>, ["b", "h", "lat", "lon"], n)) {
    corrupt("blocks columns " + code);
  }
  return d;
}

interface Cand {
  i: number;
  block: string | null;
  bare?: boolean;
  score: number;
}

export class AddressIndex {
  private d: TownsData;
  private loadBlocks: (code: string) => Promise<BlocksData>;
  private towns: { base: string; chome: number; full: string }[];

  constructor(d: TownsData, loadBlocks: (code: string) => Promise<BlocksData>) {
    this.d = d;
    this.loadBlocks = loadBlocks;
    const muniFull = d.muni.map((m, i) => anorm(d.pref[i] + m));
    this.towns = d.town.map((name, i) => {
      const n = anorm(name);
      const c = n.match(/^(.*?)(\d+)丁目$/);
      return { base: c ? c[1] : n, chome: c ? Number(c[2]) : 0, full: muniFull[d.m[i]] };
    });
  }

  get size() {
    return this.d.town.length;
  }

  /** 「都道府県 市区町村」（地名の検索と同じ書き方。郡は位置参照情報のまま付く） */
  private muniName(i: number) {
    return this.d.pref[this.d.m[i]] + " " + this.d.muni[this.d.m[i]];
  }

  /** 町字の候補（よく合うものから） */
  candidates(query: string): Cand[] {
    const q = anorm(query).replace(/号$/, "");
    if (!q) return [];
    const out: Cand[] = [];
    const bare = new Set<string>(); // 丁目を書かずに探した町（同じ町は 1 つだけ出す）
    for (let i = 0; i < this.towns.length; i++) {
      const t = this.towns[i];
      if (!t.base) continue;
      const at = q.lastIndexOf(t.base);
      if (at < 0) continue;
      const pre = q.slice(0, at);
      // 町字の前は、都道府県・市区町村の名前の終わりの部分だけ（「藤沢市」「神奈川県藤沢市」）
      if (pre && !t.full.endsWith(pre)) continue;
      let rest = q.slice(at + t.base.length);
      if (t.chome && rest === "") {
        const key = t.full + "|" + t.base;
        if (bare.has(key)) continue;
        bare.add(key);
        out.push({ i, block: null, bare: true, score: (pre ? 1000 : 0) + t.base.length - 1 });
        continue;
      }
      if (t.chome) {
        const c = rest.match(/^(\d+)(?:丁目|-)?(.*)$/);
        if (!c || Number(c[1]) !== t.chome) continue;
        rest = c[2];
      }
      const tail = parseTail(rest);
      if (!tail) continue;
      out.push({ i, block: tail.block, score: (pre ? 1000 : 0) + t.base.length + (t.chome ? 1 : 0) });
    }
    out.sort((a, b) => b.score - a.score || a.i - b.i);
    return out;
  }

  private townHit(i: number, bare = false, blockMissing?: string): Hit {
    const d = this.d;
    // 丁目を書かずに探したときは、丁目を除いた町の名前（点は 1 つ目の丁目のもの）
    const name = bare ? d.town[i].replace(/[〇一二三四五六七八九十]+丁目$/, "") : d.town[i];
    const h: Hit = { name, kind: "住所", muni: this.muniName(i), lat: d.lat[i] / 1e5, lon: d.lon[i] / 1e5 };
    if (blockMissing) h.blockMissing = blockMissing;
    return h;
  }

  /**
   * 住所を探す。街区（番・番地）まで書いてあれば街区のファイルを読んで代表点を出す。
   * 街区が見つからなければ町字の点を出し、blockMissing を付ける
   */
  async search(query: string): Promise<{ hits: Hit[]; more: boolean }> {
    const cands = this.candidates(query);
    if (!cands.length) return { hits: [], more: false };
    const top = cands.slice(0, MAX_RESULTS);
    const d = this.d;
    const codes: string[] = [];
    for (const c of top) {
      const code = d.code[d.m[c.i]];
      if (c.block && d.blocks[d.m[c.i]] && !codes.includes(code) && codes.length < MAX_BLOCK_FILES) codes.push(code);
    }
    const files = new Map<string, BlocksData>();
    await Promise.all(codes.map(async (code) => void files.set(code, await this.loadBlocks(code))));
    const hits: Hit[] = [];
    for (const c of top) {
      if (!c.block) {
        hits.push(this.townHit(c.i, c.bare));
        continue;
      }
      const b = files.get(d.code[d.m[c.i]]);
      const ti = b ? b.towns.indexOf(d.town[c.i]) : -1;
      let found = -1;
      if (b && ti >= 0) {
        for (let k = 0; k < b.t.length; k++) {
          if (b.t[k] === ti && b.b[k] === c.block) {
            found = k;
            break;
          }
        }
      }
      if (!b || found < 0) {
        hits.push(this.townHit(c.i, false, c.block));
        continue;
      }
      hits.push({
        name: d.town[c.i] + c.block + (b.h[found] ? "番" : "番地"),
        kind: "住所",
        muni: this.muniName(c.i),
        lat: b.lat[found] / 1e5,
        lon: b.lon[found] / 1e5,
      });
    }
    // 番・番地まで見つかったものがあれば、見つからなかった町だけの候補は出さない
    const exact = hits.filter((h) => !h.blockMissing);
    return { hits: exact.length && exact.length < hits.length ? exact : hits, more: cands.length > MAX_RESULTS };
  }
}

/**
 * 1 回だけ読み込む関数を作る。街区のファイルは市区町村ごとに 1 回だけ読む。失敗したら次の呼び出しでもう一度読む。
 * @param base データの置き場（末尾の / なし。`DATA_BASE`）
 */
export function createAddressLoader(base: string, fetchFn: FetchFn = (u) => fetch(u)): () => Promise<AddressIndex> {
  let loading: Promise<AddressIndex> | null = null;
  return function load() {
    if (!loading) {
      loading = (async () => {
        const meta = (await fetchJson(`${base}/addr.json`, fetchFn)) as { formatVersion?: number; version?: unknown };
        if (!meta || meta.formatVersion !== ADDR_FORMAT_VERSION || typeof meta.version !== "string" || !/^[\w.-]+$/.test(meta.version)) {
          throw new DataError("dataFormatUnsupported", "addr.json");
        }
        const root = `${base}/addr/${meta.version}/`;
        const blocks = new Map<string, Promise<BlocksData>>();
        const loadBlocks = (code: string) => {
          if (!/^\d{5}$/.test(code)) return Promise.reject(new DataError("dataCorrupt", "addr code " + code));
          let p = blocks.get(code);
          if (!p) {
            p = fetchJson(`${root}b/${code}.json.gz`, fetchFn).then((b) => parseBlocks(b, code));
            p.catch(() => blocks.delete(code));
            blocks.set(code, p);
          }
          return p;
        };
        return new AddressIndex(parseTowns(await fetchJson(root + "towns.json.gz", fetchFn)), loadBlocks);
      })();
      loading.catch(() => {
        loading = null;
      });
    }
    return loading;
  };
}

/**
 * 住所らしい検索語か。算用数字（全角を含む）を含むか、漢数字が丁目・番・号・地の前にあるとき。
 * ★漢数字だけでは住所としない（2026-12-10 のレビュー）。「三条」「八王子」「一宮」で住所の大字が先に並び、
 *   駅が候補から押し出されていた。漢数字だけの町の名前は、地名で見つからなかったときに住所を引く（main.ts）
 */
export const looksLikeAddress = (q: string) =>
  /\d/.test(String(q ?? "").normalize("NFKC")) || /[〇一二三四五六七八九十]+\s*(?:丁目|番|号|地)/.test(q);
