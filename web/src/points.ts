/** 出発地・目的地の持ち方（2026-12-12）。画面に依存しない。★端末に保存しない（ルール6） */
export type Slot = "from" | "to";

export interface Point {
  lon: number;
  lat: number;
  /** 欄に出す名前（例「藤沢駅（神奈川県 藤沢市）」「現在地」） */
  label: string;
}

export type Points = Record<Slot, Point | null>;

/**
 * 地図のタップをどの欄に入れるか。「地図で選ぶ」の間（pick）はその欄だけ。ふだんは空いている欄から埋める。
 * ★両方決まっていれば null（何も変えない）。地図を動かすときの押し間違いで、ルートが消えていた（2026-12-12 利用者の指摘）
 */
export function slotForTap(p: Points, pick: Slot | null): Slot | null {
  if (pick) return pick;
  if (!p.from) return "from";
  return p.to ? null : "to";
}

export const setPoint = (p: Points, slot: Slot, v: Point): Points => ({ ...p, [slot]: v });

export const swapPoints = (p: Points): Points => ({ from: p.to, to: p.from });
