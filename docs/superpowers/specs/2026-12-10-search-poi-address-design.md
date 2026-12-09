# 検索に駅・バス停・施設・住所（番地）を加える（2026-12-10 利用者承認）

## 目的
地名・交差点名だけでは探しにくい。SafeRoute（`~/Developer/SafeRoute`）と同じ検索方式にする。
NK-12（OSM 同梱・番地不可）と NK-15（入力を送らない）を見直す（利用者判断 2026-12-10: ポリシーを変える）。

## 方式（B: 作り方を移植。A: SafeRoute の出力をそのまま使う、は不採用）
- A 不採用の理由: SafeRoute は離島を含まない。市区町村名が OSM の名前で都道府県が付かず、
  `hazard-coverage.ts` の「都道府県 市区町村」と合わない。
- 地名: `preprocess/tools/build_places.py` に SafeRoute と同じ種別（駅・バス停・施設25種、
  `SafeRoute/tools/build/kinds.py`・`config.POI_KINDS`）を足す。範囲（cover3）と N03 の付け方は今のまま。
  出力は `places.json.gz`（圧縮前 約34MB で 25MiB を超えるため）。クライアントが DecompressionStream で戻す。
- 住所: `SafeRoute/tools/build/addresses.py` を移植。入力は国土交通省 位置参照情報 R7
  （`/Volumes/4TB/SafeRoute/raw/isj/R7`）。出力 `addr.json`・`addr/R7/towns.json.gz`・`addr/R7/b/<市区町村>.json.gz`。
- クライアント: `places.js`・`address.js` を TS に移植（漢数字・ケ・ノ・番地の表記ゆれ）。数字を含む入力は住所も引く。
- 配信: `sw.js` の DATA_VERSION を上げ、addr/ もキャッシュ。ファイル数 約6,050 / 上限20,000。
- ポリシー・出典・画面の説明を更新（街区を引くとき市区町村が配信元に届く。位置参照情報の出典。よみがなは不可のまま）。
