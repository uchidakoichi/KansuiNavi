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
 * 地図のタップをどちらの欄に入れるか。
 * 「地図で選ぶ」の間（pick）はその欄だけ。ふだんは空いている欄から埋め、両方決まっていれば出発地からやり直す。
 */
export function slotForTap(p: Points, pick: Slot | null): { slot: Slot; restart: boolean } {
  if (pick) return { slot: pick, restart: false };
  if (!p.from) return { slot: "from", restart: false };
  if (!p.to) return { slot: "to", restart: false };
  return { slot: "from", restart: true };
}

/** restart: もう片方を消してから入れる */
export function setPoint(p: Points, slot: Slot, v: Point, restart = false): Points {
  return { ...(restart ? { from: null, to: null } : p), [slot]: v };
}

export const clearPoint = (p: Points, slot: Slot): Points => ({ ...p, [slot]: null });

export const swapPoints = (p: Points): Points => ({ from: p.to, to: p.from });
