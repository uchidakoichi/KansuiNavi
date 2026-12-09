"""地名検索に入れる駅・バス停・主な施設の種別（2026-12-10、SafeRoute の tools/build/kinds.py・config.POI_KINDS と同じ決め方）。

★町丁目・大字・地区と信号交差点は build_places.py の place / signals のまま。ここは足す分だけ。
"""

from __future__ import annotations

STATION_KIND = "駅"
BUS_STOP_KIND = "バス停"

#: (キー, 値, 呼び名)。並び = 検索結果の施設の並び
POI_KINDS: list[tuple[str, str, str]] = [
    ("amenity", "townhall", "役所"),
    ("amenity", "university", "大学"),
    ("amenity", "college", "学校"),
    ("amenity", "school", "学校"),
    ("amenity", "kindergarten", "幼稚園・保育園"),
    ("amenity", "childcare", "幼稚園・保育園"),
    ("amenity", "hospital", "病院"),
    ("amenity", "clinic", "診療所"),
    ("amenity", "library", "図書館"),
    ("amenity", "community_centre", "公民館・集会所"),
    ("amenity", "police", "警察"),
    ("amenity", "fire_station", "消防署"),
    ("amenity", "post_office", "郵便局"),
    ("tourism", "museum", "博物館・美術館"),
    ("tourism", "attraction", "名所"),
    ("leisure", "park", "公園"),
    ("leisure", "sports_centre", "運動施設"),
    ("leisure", "stadium", "運動施設"),
    ("amenity", "place_of_worship", "寺社・教会"),
    ("shop", "department_store", "商業施設"),
    ("shop", "mall", "商業施設"),
    ("shop", "supermarket", "スーパー"),
    ("shop", "convenience", "コンビニ"),
    ("tourism", "hotel", "ホテル"),
    ("aeroway", "aerodrome", "空港"),
]
#: 駅・バス停・施設を見分けるのに使うキー（PBF から取り出す範囲）
POI_KEYS = ("railway", "public_transport", "highway", "amenity", "tourism", "leisure", "shop", "aeroway")
#: 施設の呼び名（重複なし・POI_KINDS の順）
POI_LABELS = list(dict.fromkeys(label for _, _, label in POI_KINDS))
_POI = {(k, v): label for k, v, label in POI_KINDS}
_RAIL = ("train", "subway", "light_rail", "monorail", "tram")


def poi_kind(tags: dict) -> str | None:
    """駅・バス停・施設なら呼び名、そうでなければ None（名前の有無は見ない）。"""
    g = tags.get
    if g("railway") in ("station", "halt"):
        return STATION_KIND
    if g("public_transport") == "station":
        # ★railway の無い public_transport=station は、鉄道の印があれば駅、バスの印があればバス停
        #   （駅前のバスターミナル「藤沢駅北口」を駅にしない）
        if any(g(k) == "yes" for k in _RAIL):
            return STATION_KIND
        if g("bus") == "yes" or g("amenity") == "bus_station":
            return BUS_STOP_KIND
    if g("highway") == "bus_stop" or (g("public_transport") == "platform" and g("bus") == "yes"):
        return BUS_STOP_KIND
    for k, v in tags.items():
        label = _POI.get((k, v))
        if label:
            return label
    return None


def display_name(name: str, kind: str) -> str:
    """駅は「藤沢」→「藤沢駅」（OSM の駅の名前には「駅」が付かないことが多い）。"""
    if kind == STATION_KIND and "駅" not in name:
        return name + "駅"
    return name
