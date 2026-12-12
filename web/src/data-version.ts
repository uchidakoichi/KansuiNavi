/**
 * 区画ファイルの URL。★データの版（index.json の builtAt）を付ける（2026-12-13）。
 * データだけを自動で差し替えるので、端末に保存済みの古い区画と新しい index.json を混ぜないため。
 * 版が変われば URL が変わり、古い保存分は使われなくなる（件数の上限で古い順に消える）。
 */
export const meshUrl = (base: string, code: string, version?: string): string =>
  `${base}/mesh/${code}.bin.gz${version ? `?v=${encodeURIComponent(version)}` : ""}`;

/** 配布データの元の時点（index.json の sources）。画面の「この地図について」に出す */
export type DataSources = { label: string; date: string }[];
