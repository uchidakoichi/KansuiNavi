/**
 * 地図の上に重ねる結果の要点（2026-12-12）。
 * ★時間だけを出さない。注意地点の数を必ず添える（時間だけだと「問題なし」と読まれる。T-02）。
 */
import { fmtLen } from "./hazards.ts";

export interface SummaryRow {
  /** 地図のどの線か（null は線の無い行） */
  line: "route" | "baseline" | null;
  name: string;
  text: string;
  /** 押すとパネルの一覧へ送る行 */
  list?: true;
}

function minutes(s: number): string {
  const m = Math.max(1, Math.round(s / 60));
  return m < 60 ? `${m}分` : `${Math.floor(m / 60)}時間${m % 60}分`;
}

/**
 * ★注意地点は数だけでなく長さの合計も出す。リスクを避けると短い区間に分かれて数が増えることがあり、
 *   数だけだと「避けた方が悪い」と読まれる（2026-12-12、藤沢駅→羽鳥で 最速4か所・回避7か所）。
 */
export function summaryRows(
  r: { seconds?: number; baselineSeconds?: number; unavoidable?: number },
  hazards: { count: number; meters: number },
): SummaryRow[] {
  const sec = r.seconds ?? 0;
  const base = r.baselineSeconds ?? 0;
  const rows: SummaryRow[] = [];
  if (base > 0 && sec - base >= 1) {
    const d = Math.round((sec - base) / 60);
    rows.push({ line: "baseline", name: "最速", text: `約${minutes(base)}` });
    rows.push({ line: "route", name: "回避", text: `約${minutes(sec)}（${d ? `+${minutes(sec - base)}` : "+1分未満"}）` });
  } else {
    rows.push({ line: "route", name: "所要", text: `約${minutes(sec)}${base > 0 ? "（最速と同じ）" : ""}` });
  }
  rows.push(
    hazards.count
      ? { line: null, name: "注意地点", text: `${hazards.count}か所（計 ${fmtLen(hazards.meters)}）`, list: true }
      : { line: null, name: "注意地点", text: "該当なし（安全を意味しません）" },
  );
  if (r.unavoidable) rows.push({ line: null, name: "避けられない区間", text: `${r.unavoidable}か所` });
  return rows;
}
