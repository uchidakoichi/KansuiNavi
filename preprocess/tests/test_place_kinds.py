"""地名検索に入れる駅・バス停・施設の種別（SafeRoute と同じ決め方）。"""

from kansui.place_kinds import BUS_STOP_KIND, STATION_KIND, display_name, poi_kind


def test_station():
    assert poi_kind({"railway": "station"}) == STATION_KIND
    assert poi_kind({"railway": "halt"}) == STATION_KIND
    assert poi_kind({"public_transport": "station", "train": "yes"}) == STATION_KIND


def test_bus_terminal_not_station():
    assert poi_kind({"public_transport": "station", "bus": "yes"}) == BUS_STOP_KIND
    assert poi_kind({"public_transport": "station", "amenity": "bus_station"}) == BUS_STOP_KIND


def test_bus_stop():
    assert poi_kind({"highway": "bus_stop"}) == BUS_STOP_KIND
    assert poi_kind({"public_transport": "platform", "bus": "yes"}) == BUS_STOP_KIND


def test_poi_label():
    assert poi_kind({"amenity": "hospital"}) == "病院"
    assert poi_kind({"amenity": "college"}) == "学校"
    assert poi_kind({"shop": "convenience"}) == "コンビニ"
    assert poi_kind({"amenity": "bench"}) is None
    assert poi_kind({}) is None


def test_display_name():
    assert display_name("藤沢", STATION_KIND) == "藤沢駅"
    assert display_name("藤沢駅", STATION_KIND) == "藤沢駅"
    assert display_name("藤沢", "病院") == "藤沢"
