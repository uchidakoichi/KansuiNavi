/**
 * つまみの設定を端末に覚える（2026-12-12）。
 * ★覚えるのはつまみとアンダーパスのチェックだけ。出発地・目的地・地図の位置は保存しない（ルール6・プライバシーポリシー3）。
 */
export interface Settings {
  lambda: number;
  mu: number;
  depth: number;
  avoid: boolean;
}

export const SETTINGS_KEY = "kansui-national-settings";
/** つまみの範囲（index.html の min / max と同じ） */
const MU = [0, 4], DEPTH = [0.2, 2.0];

type Store = Pick<Storage, "getItem" | "setItem">;
/** プライベートウィンドウなどでは localStorage に触れただけで例外になることがある */
function defaultStore(): Store | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

const within = (v: unknown, [lo, hi]: number[]): v is number => typeof v === "number" && v >= lo && v <= hi;

/** 使えない値は1つずつ既定に戻す。λ は配布データの段（lambdaSteps）にある値だけ */
export function loadSettings(def: Settings, lambdaSteps: number[], store: Store | null = defaultStore()): Settings {
  let r: Partial<Record<keyof Settings, unknown>> = {};
  try {
    const raw: unknown = JSON.parse(store?.getItem(SETTINGS_KEY) ?? "null");
    if (raw && typeof raw === "object") r = raw;
  } catch {
    /* 壊れている・読めない → 既定 */
  }
  return {
    lambda: lambdaSteps.includes(r.lambda as number) ? (r.lambda as number) : def.lambda,
    mu: within(r.mu, MU) ? r.mu : def.mu,
    depth: within(r.depth, DEPTH) ? r.depth : def.depth,
    avoid: typeof r.avoid === "boolean" ? r.avoid : def.avoid,
  };
}

/** 保存できたら true。できなくても動作は続ける */
export function saveSettings(s: Settings, store: Store | null = defaultStore()): boolean {
  try {
    if (!store) return false;
    store.setItem(SETTINGS_KEY, JSON.stringify({ lambda: s.lambda, mu: s.mu, depth: s.depth, avoid: s.avoid }));
    return true;
  } catch {
    return false;
  }
}

export const isDefault = (s: Settings, def: Settings): boolean =>
  s.lambda === def.lambda && s.mu === def.mu && s.depth === def.depth && s.avoid === def.avoid;
