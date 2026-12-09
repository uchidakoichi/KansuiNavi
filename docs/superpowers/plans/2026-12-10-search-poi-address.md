# 検索に駅・バス停・施設・住所（番地）を加える 実装計画

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 全国版の検索欄で、駅・バス停・主な施設と、番（番地）までの住所を引けるようにする。

**Architecture:** 地名は `build_places.py` に SafeRoute と同じ種別を足して `places.json.gz` に。住所は SafeRoute の
`addresses.py` を移植して位置参照情報 R7 から `addr/` を作る。クライアントは `search.ts`（地名）と新しい
`address.ts`（住所）で端末内で引き、数字を含む入力では両方を並べる。

**Tech Stack:** Python 3（uv・pyrosm・geopandas）、TypeScript + Vite、Node 22 の `node --test`（型を剥がして実行）。

**Spec:** `docs/superpowers/specs/2026-12-10-search-poi-address-design.md`

## Global Constraints

- 外部の依存を足さない（Python・npm とも）。
- 1ファイル 25MiB 未満・配布 20,000 ファイルまで（Cloudflare Pages）。
- 市区町村の表記は今と同じ「都道府県 市区町村[区]」（`hazard-coverage.ts` がこの形に頼る）。
- 配布データを差し替えたら `web/public/sw.js` の `DATA_VERSION` を上げる（v25 → v26）。
- 出典: 「位置参照情報ダウンロードサービス」（国土交通省）（https://nlftp.mlit.go.jp/isj/）を加工して作成。
- 住所の街区ファイルを読むとき、どの市区町村かが配信元に届く。これをポリシーに書く。検索語そのものは送らない。

## Review Focus

- 「藤沢市羽鳥5丁目」と「藤沢市 羽鳥五丁目」（空白・漢数字）→ 同じ候補。Task 3 のテストで押さえる。
- 「羽鳥1-2-3」「羽鳥1丁目2番3号」「羽鳥1234番地」→ 番まで当たる。Task 3。
- 街区ファイルが無い市区町村・番が無い → 町字の点を出し、番は見つからなかったと示す。Task 3。
- 駅の名前「藤沢」→「藤沢駅」、バスターミナルを駅にしない。Task 1。
- gzip を配信側が外して返しても読める（先頭2バイトで判定）。Task 3。

---

### Task 1: 地名データに駅・バス停・施設を足す

**Files:**
- Create: `preprocess/src/kansui/place_kinds.py`（SafeRoute `kinds.py` の `poi_kind` と `POI_KINDS` を移植）
- Modify: `preprocess/tools/build_places.py`（取り出し・並び順・畳む半径・出力 `.json.gz`）、`preprocess/config.yaml`（`places.out`・`merge_m`）、`preprocess/tools/export_national.py:735-760`（引き継ぐ名前）
- Test: `preprocess/tests/test_place_kinds.py`

**Interfaces:**
- Produces: `poi_kind(tags: dict) -> str | None`、`display_name(name, kind) -> str`。
  出力 `web/public/data/places.json.gz`（形は今の places.json と同じ列＋ `version: 2`）。
  種別の並び: 駅 → 町丁目・大字・地区 → 施設（POI_KINDS の順）→ バス停 → 交差点。

- [ ] Step 1: テスト `test_station`（railway=station→駅）、`test_bus_terminal_not_station`（public_transport=station+bus=yes→バス停）、`test_bus_stop`、`test_poi_label`（amenity=hospital→病院）、`test_display_name`（「藤沢」駅→「藤沢駅」、「藤沢駅」は変えない）
- [ ] Step 2: 失敗を確かめる `uv run pytest tests/test_place_kinds.py`
- [ ] Step 3: 実装。取り出しは pyrosm の `get_data_by_custom_criteria`（キー railway/public_transport/highway/amenity/tourism/leisure/shop/aeroway、node と way）→ `poi_kind` で種別、面は代表点。`merge_m: {交差点: 150, 駅: 400, バス停: 150, _other: 200}`。取り出し済みの表（stamp）に種別の一覧を含める
- [ ] Step 4: テストが通る
- [ ] Step 5: 全国で作り直し（PBF 読み込みで数十分）。件数・大きさ（gz で 25MiB 未満）を記録
- [ ] Step 6: コミット

### Task 2: 住所データ（位置参照情報）

**Files:**
- Create: `preprocess/src/kansui/isj_address.py`（SafeRoute `addresses.py` の `read_isj`・`build_addresses`・`write_addresses` を移植）、`preprocess/tools/build_addresses.py`（入口。既定 src `/Volumes/4TB/SafeRoute/raw/isj/R7`、out `../web/public/data`）
- Test: `preprocess/tests/test_isj_address.py`（小さな zip を作って読む）

**Interfaces:**
- Produces: `addr.json` `{formatVersion:1, version:"R7", source}`、`addr/R7/towns.json.gz`（pref, muni, code, blocks, town, m, lat, lon）、`addr/R7/b/<5桁>.json.gz`（code, towns, t, b, h, lat, lon）。座標は 1e5 倍の整数。

- [ ] Step 1: テスト `test_towns_and_blocks`（町丁目 CSV 2行・街区 CSV 2行（代表フラグ 1/0）→ towns 2、blocks 1）、`test_pref_digit_suffix`（「東京都1」が合う）
- [ ] Step 2: 失敗を確かめる
- [ ] Step 3: 移植
- [ ] Step 4: テストが通る
- [ ] Step 5: 全国で作る。最大ファイル < 25MiB、ファイル数を記録
- [ ] Step 6: コミット

### Task 3: クライアントの検索（地名・住所）

**Files:**
- Modify: `web/src/search.ts`（`norm` に漢数字、`fetchJson` で gzip を戻す、`PlaceData` の形）
- Create: `web/src/address.ts`（SafeRoute `address.js` の `anorm`・`parseTail`・`AddressIndex`・`createAddressLoader`・`looksLikeAddress` を TS に）
- Create: `web/tests/search.test.ts`、`web/tests/address.test.ts`。`web/package.json` に `"test": "node --test --experimental-strip-types tests/"`
- Test: 上の2つ

**Interfaces:**
- Produces: `loadPlaces(url): Promise<PlaceIndex>`（今と同じ名前）、`fetchJson(url): Promise<unknown>`、
  `createAddressLoader(base: string, fetchFn?): () => Promise<AddressIndex>`、`AddressIndex.search(q): Promise<{hits: Hit[]; more: boolean}>`、`Hit` に `blockMissing?: string`、`looksLikeAddress(q): boolean`。

- [ ] Step 1: テスト（norm「北二十四条」→「北24条」、空白・漢数字の同一視、parseTail の各書き方、番が見つかる・見つからない・街区ファイル無し、gzip とそうでない JSON の両方を読む）
- [ ] Step 2: 失敗を確かめる `cd web && npm test`
- [ ] Step 3: 実装（gzip は先頭 0x1f 0x8b を見て `DecompressionStream("gzip")`）
- [ ] Step 4: `npm test` と `npx tsc --noEmit` が通る
- [ ] Step 5: コミット

### Task 4: 画面・配信・ポリシー

**Files:**
- Modify: `web/src/main.ts`（`wireSearch`: 数字を含む入力で住所も引いて先頭に、`blockMissing` の表示、読み込み中の文言と大きさ、該当なしの文言。`dataUrl("places.json.gz")` に）
- Modify: `web/public/sw.js`（DATA_VERSION v26、`isIndex` を places.json.gz・addr/towns に、addr.json は staleWhileRevalidate）
- Modify: `web/index.html`（検索欄の例・説明、出典に位置参照情報、プライバシーポリシーの記述）、`web/public/guide.html`、`docs/プライバシーポリシー_草案.md`、`docs/全国版_要件定義書_草案.md`（NK-12・NK-15 の見直しを追記）、`CLAUDE.md`（F-01 の節）

- [ ] Step 1: `npm run build` が通る
- [ ] Step 2: 手元（`npm run dev`）で Brave から確かめる: 「藤沢駅」「湘南台 バス停名」「藤沢市役所」「藤沢市羽鳥5丁目2-3」「羽鳥五丁目」で候補が出て選べる。オフラインでも2回目は引ける
- [ ] Step 3: コミット・push・PR。★データ（places.json.gz・addr/）を先にデータ用 Pages へ出してからマージする（アプリが先だと検索が読めない）
