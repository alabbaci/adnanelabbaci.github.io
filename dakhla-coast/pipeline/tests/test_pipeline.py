"""Offline tests of the Dakhla Coast Monitor pipeline (no network, no radar download)."""
from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone

import numpy as np
import pytest
import rasterio
from affine import Affine

from dcm import attribution, discovery, net, publish, settings, state as S, static_targets, vessels_cfar as V, wind_model
from dcm.cmod5n import cmod5n_forward, cmod5n_inverse

UTC = timezone.utc


# ------------------------------------------------------------------ settings / grid
def test_grid_matches_masks():
    for res in (20, 40):
        w, h, tr = settings.grid(res)
        with rasterio.open(settings.static_path("landmask_buffer", res)) as m:
            assert (m.width, m.height) == (w, h)
            assert m.transform.almost_equals(tr)
            assert m.crs.to_epsg() == settings.epsg()


def test_pass_id_roundtrip():
    pid = settings.make_pass_id(datetime(2026, 12, 4, 6, 54, tzinfo=UTC), "s1c", 23, "descending")
    assert pid == "20261204_S1C_R023_DES"
    info = settings.parse_pass_id(pid)
    assert info["mode"] == "IW" and info["orbit"] == 23 and info["direction"] == "DESCENDING"
    assert settings.resolution_m(pid) == 20.0
    assert settings.resolution_m("20261206_S1C_R060_ASC") == 40.0


# ------------------------------------------------------------------ discovery
def _feat(fid, mode, orbit, state, lon0=-16.5, pols=("VV", "VH")):
    ring = [[lon0, 22.5], [lon0 + 1.5, 22.5], [lon0 + 1.5, 24.9], [lon0, 24.9], [lon0, 22.5]]
    return {"id": fid, "geometry": {"type": "Polygon", "coordinates": [ring]}, "assets": {"vv": {}, "vh": {}},
            "properties": {"sar:instrument_mode": mode, "sat:relative_orbit": orbit, "sat:orbit_state": state,
                           "sar:polarizations": list(pols), "start_datetime": f"{fid[17:21]}-{fid[21:23]}-{fid[23:25]}T06:54:29Z"}}


def test_group_passes_keeps_target_orbits_only():
    a = "S1C_IW_GRDH_1SDV_20261204T065429_20261204T065454_010621_0153D3"
    b = "S1C_IW_GRDH_1SDV_20261204T065454_20261204T065519_010621_0153D3"
    other = "S1C_IW_GRDH_1SDV_20261203T065429_20261203T065454_010606_0153D3"
    far = "S1C_IW_GRDH_1SDV_20261205T065429_20261205T065454_010636_0153D3"
    feats = [_feat(a, "IW", 23, "descending"), _feat(b, "IW", 23, "descending"),
             _feat(other, "IW", 96, "descending"),                      # not a target orbit
             _feat(far, "IW", 23, "descending", lon0=-10.0),            # does not touch the box
             _feat(a.replace("010621", "010622"), "IW", 23, "descending", pols=("VV",))]   # single polarisation
    out = discovery.group_passes(feats)
    assert [g["pass_id"] for g in out] == ["20261204_S1C_R023_DES"]
    assert out[0]["slices"] == [a, b]
    assert out[0]["t_start_utc"] == "2026-12-04T06:54:29" and out[0]["t_end_utc"] == "2026-12-04T06:55:19"
    assert out[0]["t_mid_utc"] == "2026-12-04T06:54:54"


# ------------------------------------------------------------------ state machine
def test_state_wind_pending_then_published():
    st = {"version": 1, "passes": {}}
    now = datetime(2026, 12, 4, 12, tzinfo=UTC)
    rec = S.mark_done(st, "P", "2026-12-04T06:54:54Z", False, now=now)
    assert rec["status"] == "wind_pending"
    assert not S.is_due(rec, now + timedelta(hours=1))
    assert S.is_due(rec, now + timedelta(hours=7))
    rec = S.mark_done(st, "P", "2026-12-04T06:54:54Z", True, now=now + timedelta(hours=7))
    assert rec["status"] == "published" and "retry_after_utc" not in rec
    assert not S.is_due(rec, now + timedelta(days=30))


def test_state_gives_up_on_wind_after_max_retry_days():
    st = {"version": 1, "passes": {}}
    late = datetime(2026, 12, 4, 6, tzinfo=UTC) + timedelta(days=11)
    assert S.mark_done(st, "P", "2026-12-04T06:54:54Z", False, now=late)["status"] == "published"


def test_state_failure_backoff_and_skip():
    st = {"version": 1, "passes": {}}
    now = datetime(2026, 12, 4, 12, tzinfo=UTC)
    rec = S.mark_failed(st, "P", "2026-12-04T06:54:54Z", "boom", now=now)
    assert rec["status"] == "failed" and not S.is_due(rec, now + timedelta(hours=1)) and S.is_due(rec, now + timedelta(hours=3))
    for _ in range(4):
        rec = S.mark_failed(st, "P", "2026-12-04T06:54:54Z", "boom", now=now)
    assert rec["status"] == "failed_skipped" and not S.is_due(rec, now + timedelta(days=5))


def test_failed_redo_keeps_pass_on_site():
    st = {"version": 1, "passes": {}}
    now = datetime(2026, 12, 4, 12, tzinfo=UTC)
    S.mark_done(st, "P", "2026-12-04T06:54:54Z", False, now=now)
    rec = S.mark_failed(st, "P", "2026-12-04T06:54:54Z", "boom", now=now)
    assert rec["status"] == "wind_pending"


def test_todo_new_first_then_redo():
    now = datetime(2026, 12, 7, tzinfo=UTC)
    st = {"version": 1, "passes": {"A": {"status": "published", "t_mid_utc": "2026-12-01T06:00:00Z"},
                                   "B": {"status": "wind_pending", "t_mid_utc": "2026-12-02T06:00:00Z", "retry_after_utc": "2026-12-03T00:00:00Z"},
                                   "OLD": {"status": "wind_pending", "t_mid_utc": "2026-11-01T06:00:00Z", "retry_after_utc": "2026-11-02T00:00:00Z"}}}
    found = [{"pass_id": k, "t_mid_utc": t} for k, t in (("A", "2026-12-01T06:00:00"), ("B", "2026-12-02T06:00:00"),
                                                         ("C", "2026-12-04T06:00:00"), ("D", "2026-12-06T06:00:00"))]
    assert [d["pass_id"] for d in S.todo(found, st, now)] == ["D", "C", "B", "OLD"]


# ------------------------------------------------------------------ fixed objects
def _det(pid, lon, lat):
    return {"pass_id": pid, "lon": lon, "lat": lat}


def test_static_targets_need_passes_and_span():
    buoy = (-16.0, 23.6)
    dets = [_det("20261101_S1C_R023_DES", *buoy), _det("20261113_S1C_R023_DES", buoy[0] + 0.0003, buoy[1]),
            _det("20261125_S1C_R023_DES", buoy[0], buoy[1] + 0.0002),
            # three passes but all within a week: not fixed
            _det("20261101_S1C_R023_DES", -16.3, 23.9), _det("20261103_S1D_R162_ASC", -16.3, 23.9), _det("20261105_S1C_R060_ASC", -16.3, 23.9),
            # two passes only
            _det("20261101_S1C_R023_DES", -16.5, 23.2), _det("20261125_S1C_R023_DES", -16.5, 23.2)]
    fc = static_targets.build(dets)
    assert len(fc["features"]) == 1
    p = fc["features"][0]["properties"]
    assert p["n_passes"] == 3 and p["span_days"] == 24 and abs(p["lon"] - buoy[0]) < 1e-3
    ves = {"type": "FeatureCollection", "features": [
        {"type": "Feature", "geometry": {"type": "Point", "coordinates": list(buoy)}, "properties": {"id": "a", "lon": buoy[0], "lat": buoy[1]}},
        {"type": "Feature", "geometry": {"type": "Point", "coordinates": [-16.2, 23.6]}, "properties": {"id": "b", "lon": -16.2, "lat": 23.6}}]}
    c = static_targets.flag(ves, fc)
    assert c == {"n": 2, "n_static": 1, "n_moving": 1}
    assert ves["features"][0]["properties"]["static_id"] == "F0001" and ves["features"][1]["properties"]["static"] is False
    assert static_targets.flag(ves, None)["n_static"] == 0 and "static_id" not in ves["features"][0]["properties"]


# ------------------------------------------------------------------ recurring dark areas
def _sq(lon, lat, d=0.02):
    return {"type": "Feature", "properties": {}, "geometry": {"type": "Polygon", "coordinates": [[[lon, lat], [lon + d, lat], [lon + d, lat + d], [lon, lat + d], [lon, lat]]]}}


def test_recurring_dark_areas():
    fcs = {f"202611{d:02d}_S1C_R023_DES": {"type": "FeatureCollection", "features": [_sq(-15.8, 23.9)]} for d in (1, 13, 25)}
    fcs["20261101_S1C_R023_DES"]["features"].append(_sq(-16.4, 23.3))                 # seen once
    fcs["20261101_S1D_R162_ASC"] = {"type": "FeatureCollection", "features": [_sq(-16.4, 23.3)]}   # same day: not independent
    assert publish.flag_recurring(fcs) == 3
    a, b = fcs["20261101_S1C_R023_DES"]["features"]
    assert a["properties"]["recurring"] and a["properties"]["recurring_passes"] == 3
    assert not b["properties"]["recurring"] and b["properties"]["recurring_passes"] == 1


# ------------------------------------------------------------------ possible source
def _vessel(vid, lon, lat, **kw):
    p = {"id": vid, "lon": lon, "lat": lat, "length_m": 120, "width_m": 40, "cfar_margin_db": 15, "pixel_count": 12, "static": False}
    p.update(kw)
    return {"type": "Feature", "geometry": {"type": "Point", "coordinates": [lon, lat]}, "properties": p}


def test_attribution_levels_and_upwind_cone():
    slick = _sq(-16.30, 23.50)
    slick["properties"] = {"lon": -16.29, "lat": 23.51, "wind_from_deg": 90.0, "wind_ms": 6.0}
    ves = {"type": "FeatureCollection", "features": [
        _vessel("upwind", -16.22, 23.51),                    # about 6 km east = upwind for an easterly wind
        _vessel("downwind", -16.36, 23.51),                  # about 6 km west: not a source
        _vessel("weak", -16.275, 23.51, cfar_margin_db=7)]}  # close but below the ship-size screen
    fc, s = attribution.attribute_pass({"type": "FeatureCollection", "features": [slick]}, ves, None)
    src = fc["features"][0]["properties"]["likely_source"]
    assert src["id"] == "upwind" and src["level"] == "medium" and "upwind" in src["label"]
    assert fc["features"][0]["properties"]["alternate_source"] is None
    assert s["n_with_source"] == 1 and s["vessel_filter"]["dropped"] == {"low_contrast": 1}
    ves["features"].append(_vessel("buoy", -16.283, 23.525, static=True, static_id="F0007", length_m=20))
    fc, _ = attribution.attribute_pass({"type": "FeatureCollection", "features": [slick]}, ves, None)
    src = fc["features"][0]["properties"]["likely_source"]
    assert src["kind"] == "fixed_object" and src["id"] == "F0007" and src["level"] == "high"
    assert fc["features"][0]["properties"]["alternate_source"]["id"] == "upwind"


def test_calm_patch_rule_and_patch_sampling():
    assert attribution.is_calm_patch({"radar_wind_ms": 2.5, "wind_ms": 6.0}, 4.0)        # radar says light wind around it
    assert attribution.is_calm_patch({"radar_wind_ms": 7.0, "wind_ms": 2.0}, 4.0)        # model wind under 3 m/s
    assert attribution.is_calm_patch({"radar_wind_ms": 7.0, "wind_ms": 5.0, "wind_mean6h_ms": 2.5}, 4.0)
    assert not attribution.is_calm_patch({"radar_wind_ms": 6.5, "wind_ms": 6.0, "wind_mean6h_ms": 5.0}, 4.0)
    assert not attribution.is_calm_patch({}, 4.0)                                        # nothing known: stays a candidate
    n = 20
    radar = [[None if c < 4 else (2.0 if r >= 10 else 8.0) for c in range(n)] for r in range(n)]   # west columns are land
    wind = {"grid": {"west": -17.0, "south": 23.0, "east": -16.0, "north": 24.0, "nx": n, "ny": n, "radar_speed": radar, "mean6h": None}}
    south = _sq(-16.95, 23.1, 0.3); south["properties"] = {}          # its centroid cell is valid, part of it lies on "land"
    north = _sq(-16.6, 23.7, 0.2); north["properties"] = {}
    fc = {"type": "FeatureCollection", "features": [south, north]}
    attribution.enrich_wind(fc, wind)
    assert south["properties"]["radar_wind_ms"] == 2.0 and north["properties"]["radar_wind_ms"] == 8.0


# ------------------------------------------------------------------ wind
def test_parse_open_meteo_and_interpolation():
    lats, lons = np.array([23.0, 23.25]), np.array([-16.25, -16.0])
    times = [f"2026-12-04T{h:02d}:00" for h in range(0, 9)]
    data = [{"hourly": {"time": times, "wind_speed_10m": [5.0 + h for h in range(9)], "wind_direction_10m": [90.0] * 9}} for _ in range(4)]
    E = wind_model.parse_open_meteo(data, lats, lons)
    assert E["u10"].shape == (9, 2, 2)
    assert np.allclose(E["u10"][0], -5.0, atol=1e-5) and np.allclose(E["v10"][0], 0.0, atol=1e-5)   # from the east: blows west
    th = datetime(2026, 12, 4, 6, 30, tzinfo=UTC).timestamp() / 3600.0
    assert np.isclose(float(wind_model.era5_at(E, "u10", th, -16.1, 23.1)), -11.5, atol=1e-4)
    assert wind_model.covers(E, th, history_h=6) and not wind_model.covers(E, th, history_h=12)
    assert wind_model.parse_open_meteo(data[:3], lats, lons) is None


def test_gates_rescue_radar_calm_cells():
    f = lambda v: np.array([[v]], np.float32)
    base = {"era5_mean6h": f(6.0), "era5_mean3h": f(6.0)}
    ok = np.array([[True]])
    g = wind_model.make_gates({**base, "era5_speed": f(6.0), "proxy45": f(2.0)}, ok, ok)
    assert not g["A"][0, 0] and g["C"][0, 0]                       # radar calm, model windy: rescued
    g = wind_model.make_gates({**base, "era5_speed": f(1.5), "proxy45": f(2.0)}, ok, ok)
    assert not g["C"][0, 0]                                        # calm in both: not assessable
    g = wind_model.make_gates({**base, "era5_speed": f(np.nan), "proxy45": f(6.0)}, ok, ok)
    assert g["A"][0, 0] and g["C"][0, 0]                           # no model wind: gate C equals gate A


def test_cmod5n_roundtrip():
    v = np.array([3.0, 7.0, 12.0]); phi = np.array([0.0, 45.0, 90.0]); inc = np.array([25.0, 35.0, 42.0])
    assert np.allclose(cmod5n_inverse(cmod5n_forward(v, phi, inc), phi, inc), v, atol=0.05)


# ------------------------------------------------------------------ http retries
class _Resp:
    def __init__(self, code, headers=None):
        self.status_code, self.headers = code, headers or {}

    def close(self):
        pass

    def raise_for_status(self):
        pass


class _Client:
    def __init__(self, replies):
        self.replies, self.calls = list(replies), 0

    def request(self, *a, **k):
        self.calls += 1
        return self.replies.pop(0)


def test_daily_quota_reply_fails_fast():
    slept = []
    c = _Client([_Resp(429, {"Retry-After": "50000"})] * 10)
    with pytest.raises(net.RetryError):
        net.request("GET", "https://example.org/x?secret=1", http=c, max_wait=120, sleeper=slept.append)
    assert c.calls == net.LONG_WAIT_TRIES + 1 and sum(slept) < 60


def test_retry_then_success_and_no_query_in_logs(capsys):
    c = _Client([_Resp(503), _Resp(200)])
    r = net.request("GET", "https://example.org/x?sig=SECRET", http=c, max_wait=60, sleeper=lambda s: None)
    assert r.status_code == 200 and c.calls == 2
    assert "SECRET" not in capsys.readouterr().out


# ------------------------------------------------------------------ vessel detector
@pytest.mark.parametrize("pix,min_px", [(20.0, 3), (40.0, 2)])
def test_cfar_finds_a_ship_in_speckle(tmp_path, pix, min_px):
    rng = np.random.default_rng(7)
    n = 400
    vv = rng.gamma(4.4, 0.01 / 4.4, (n, n)).astype(np.float32)          # about -20 dB sea, a few looks
    vh = rng.gamma(4.4, 0.001 / 4.4, (n, n)).astype(np.float32)
    r0, c0 = 200, 230
    vv[r0:r0 + 3, c0:c0 + 5] = 3.0; vh[r0:r0 + 3, c0:c0 + 5] = 0.3      # a hull, bright in both channels
    vv[:, :40] = np.nan; vh[:, :40] = np.nan                            # land strip
    excl = np.zeros((n, n), np.uint8); excl[:, :50] = 1
    tr = Affine(pix, 0, 400000.0, 0, -pix, 2650000.0)
    prof = dict(driver="GTiff", height=n, width=n, crs=settings.crs(), transform=tr)
    with rasterio.open(tmp_path / "s.tif", "w", count=2, dtype="float32", **prof) as d:
        d.write(np.stack([vv, vh]))
    with rasterio.open(tmp_path / "m.tif", "w", count=1, dtype="uint8", **prof) as d:
        d.write(excl, 1)
    from collections import Counter
    V.configure(pix, min_px)
    stats = Counter()
    objs, raw = V.process_tile(str(tmp_path / "s.tif"), str(tmp_path / "m.tif"), "t", stats)
    assert len(objs) == 1, stats
    o = objs[0]
    x, y = tr * (c0 + 2.5, r0 + 1.5)
    assert abs(o["E"] - x) < pix and abs(o["N"] - y) < pix
    assert o["det"] == "VV+VH" and o["margin"] > 6 and 3 * pix <= o["length"] <= 7 * pix
    final, ghosts = V.scene_filters(objs, raw, 192.4, (4000.0, 6300.0), stats)
    assert len(final) == 1 and not ghosts
    V.configure(20.0, 3)


def test_azimuth_ambiguity_is_removed():
    from collections import Counter
    V.configure(20.0, 3)
    hd = 192.4
    ua = (np.sin(np.radians(hd)), np.cos(np.radians(hd)))
    big = dict(E=400000.0, N=2600000.0, peak_db=18.0, peak_lin=63.0, tile="a", heading=None, length=200.0, width=60.0, lon=0, lat=0)
    ghost = dict(big, E=big["E"] + 5000 * ua[0], N=big["N"] + 5000 * ua[1], peak_db=-4.0, peak_lin=0.4, tile="a")
    lone = dict(big, E=big["E"] + 5000, N=big["N"], peak_db=-4.0, peak_lin=0.4, tile="a")       # same distance, across track
    raw = [dict(E=o["E"], N=o["N"], peak_db=o["peak_db"], lon=0, lat=0) for o in (big, ghost, lone)]
    stats = Counter()
    final, ghosts = V.scene_filters([big, ghost, lone], raw, hd, (4000.0, 6300.0), stats)
    assert len(final) == 2 and len(ghosts) == 1 and ghosts[0]["reason"] == "drop_azimuth_ambiguity"


# ------------------------------------------------------------------ site data
def test_refresh_builds_index(tmp_path, monkeypatch):
    data = tmp_path / "data"
    for day, n in (("20261101", 2), ("20261113", 2), ("20261125", 3)):
        pid = f"{day}_S1C_R023_DES"; d = data / pid; d.mkdir(parents=True)
        feats = [{"type": "Feature", "geometry": {"type": "Point", "coordinates": [-16.0, 23.6]},
                  "properties": {"id": f"{pid}_det_00001", "lon": -16.0, "lat": 23.6, "length_m": 60, "width_m": 40,
                                 "cfar_margin_db": 12, "pixel_count": 8}}]
        for k in range(1, n):
            lon = -16.2 - 0.05 * k - 0.01 * int(day[-2:])
            feats.append({"type": "Feature", "geometry": {"type": "Point", "coordinates": [lon, 23.8]},
                          "properties": {"id": f"{pid}_det_{k + 1:05d}", "lon": lon, "lat": 23.8, "length_m": 120, "width_m": 40,
                                         "cfar_margin_db": 15, "pixel_count": 12}})
        (d / "vessels.geojson").write_text(json.dumps({"type": "FeatureCollection", "features": feats}))
        sl = _sq(-15.8, 23.9); sl["properties"] = {"lon": -15.79, "lat": 23.91, "area_km2": 4.0, "wind_from_deg": 30.0}
        (d / "slicks.geojson").write_text(json.dumps({"type": "FeatureCollection", "features": [sl]}))
        (d / "pass.json").write_text(json.dumps({"pass_id": pid, "date_utc": f"{day[:4]}-{day[4:6]}-{day[6:]}T06:54:54Z",
                                                 "orbit_code": "R023_DES", "mode": "IW", "counts": {}}))
    r = publish.refresh(data)
    assert r == {"passes": 3, "pruned": [], "fixed_objects": 1, "recurring_slicks": 3}
    idx = json.loads((data / "index.json").read_text())
    assert idx["default_pass"] == "20261125_S1C_R023_DES"
    assert [p["counts"] for p in idx["passes"]] == [
        {"vessels": 1, "fixed": 1, "slicks": 0, "slicks_recurring": 1, "slicks_calm": 0, "slicks_with_source": 0},
        {"vessels": 1, "fixed": 1, "slicks": 0, "slicks_recurring": 1, "slicks_calm": 0, "slicks_with_source": 0},
        {"vessels": 2, "fixed": 1, "slicks": 0, "slicks_recurring": 1, "slicks_calm": 0, "slicks_with_source": 0}]
    orbit = next(o for o in idx["orbits"] if o["code"] == "R023_DES")
    assert orbit["last_utc"] == "2026-11-25T06:54:54Z" and orbit["n_passes"] == 3
    stamp = idx["generated_utc"]
    before = (data / "index.json").read_bytes()
    publish.refresh(data)                                   # idempotent: nothing to commit on an idle run
    assert (data / "index.json").read_bytes() == before and stamp in before.decode()
