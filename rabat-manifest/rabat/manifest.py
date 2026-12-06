"""RABAT manifest: the build in the common five-act language, exported from the scene's schedule.

python rabat/manifest.py -> render_data/manifest.json   (run the scene with --write-sched first)

Adapted from the HOMETOWN adapter of MANIFEST. Every time and every count comes from sched.json and
meta_a.json; the flight captions are placed where the flight line passes the named place in the map data.
The counter counts buildings. Map data (c) OpenStreetMap contributors, Overture Maps Foundation, Microsoft.
"""
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
RD = HERE / "render_data"
sys.path.insert(0, str(HERE.parent / "kit"))
import manifest as MF  # noqa: E402

S = json.loads((RD / "sched.json").read_text(encoding="utf-8"))
META = json.loads((RD / "meta_a.json").read_text(encoding="utf-8"))
PLAN = json.loads((RD / "plan.json").read_text(encoding="utf-8")) if (RD / "plan.json").exists() else None
TALL_M = int(S["tall_m"])
hand, ml = S["land_hand"], S["land_ml"]
assert len(hand) + len(ml) == S["buildings"] == len(S["land"])
tall = sorted(t for t, h in S["tall"])
groups = [dict(key="hand", label="MAPPED BY HAND", count=len(hand), t0=min(hand), t1=max(hand)),
          dict(key="machine", label="MACHINE-DETECTED", count=len(ml), t0=min(ml), t1=max(ml))]
B0, B1 = S["tb"]
W0 = S["tw"][0]
F0, F1, S0, S1 = S["fly"]
T_END = S["frames"] / S["fps"]
km = round(META["streets_km"])


def at(s):
    """The second at which the flight passes s metres along the line."""
    return F0 + (F1 - F0) * (s - S0) / (S1 - S0)


# metres along the flight line, measured against the named ways and buildings of the map data
SOUIKA, WALL, CINEMA, PARLEMENT, PLACE = 540.0, 775.0, 1065.0, 1340.0, 1480.0
acts = [dict(key="input", t0=0.0, t1=1.1, what="a phone with the map and one pin on the Hassan Tower, on a cutting mat"),
        dict(key="build", t0=S["burn"][0], t1=B1,
             what=f"{km} km of streets burn in from the pin, the ocean and the Bouregreg fill with resin, {S['buildings']:,} buildings land"),
        dict(key="switch", t0=B1, t1=15.15, what="a wave from the pin: wood turns into a living miniature, dusk falls, the windows light up"),
        dict(key="dive", t0=15.15, t1=F1, what=f"in from the ocean over the medina, then down {META['avenue']}"),
        dict(key="proof", t0=F1, t1=T_END, what="the camera climbs: a beam of light stands over the Hassan Tower, the Mohammed VI Tower behind it")]
events = [dict(t=S["burn"][0], what="the laser starts burning the streets from the pin"),
          dict(t=S["resin"][0], what="resin fills the ocean and the Bouregreg"),
          dict(t=min(S["land"]), what="the first buildings land"),
          dict(t=min(tall), what=f"the first building over {TALL_M} m is set down"),
          dict(t=B1 - 2.1, what="the trees pour in"),
          dict(t=S["last"], what=f"the tallest tower, {META['tallest']:g} m, lands last"),
          dict(t=S["night"][0], what="dusk begins"), dict(t=W0, what="the wave leaves the pin"),
          dict(t=15.15, what="the camera drops in from the ocean"),
          dict(t=F0, what="the flight starts over the medina", say="Médina de Rabat"),
          dict(t=at(SOUIKA), what="the flight crosses Rue Souika"),
          dict(t=at(WALL), what="across Avenue Hassan II, out of the medina", say=META["avenue"]),
          dict(t=at(CINEMA), what="past the Cinéma Renaissance"),
          dict(t=at(PARLEMENT), what="past the Parliament", say="Parlement"),
          dict(t=at(PLACE), what="over Place Mohamed V"),
          dict(t=F1, what="the camera climbs to the Hassan Tower and the beam")]
facts = dict(buildings=S["buildings"], building_parts=META["parts"], mapped_by_hand=len(hand), machine_detected=len(ml),
             heights_measured_pct=round(100 * META["heights_measured"], 1), streets_km=km, trees=META["trees"],
             trees_mapped=META["trees_osm"], buildings_over_40_m=len(tall), tallest_m=META["tallest"], tallest=META["tallest_name"],
             scale=META["scale"], slab_km=[2 * META["hx"] / 1000, 2 * META["hy"] / 1000], flight_m=S1 - S0, data_release=META["release"])
m = MF.make("RABAT", "a pin on a map into a city you fly through",
            dict(kind="pin on a map", detail="one pin on the Hassan Tower and a box: Rabat and Salé on both banks of the Bouregreg, "
                                             "read from Overture Maps (OpenStreetMap and machine-detected footprints)"),
            "buildings", f"1:{META['scale']:,}", S["fps"], S["frames"], acts, groups, S["land"],
            switch=dict(t=W0, at="the pin", what="wood turns into a living miniature, dusk falls, the windows light up"),
            works=[dict(what="cars on the streets"), dict(what="lit windows"), dict(what="floodlit ramparts"), dict(what="a beam of light over the pin")],
            events=events, facts=facts,
            proof=[f"{S['buildings']:,} buildings", f"{km} km of streets", f"{META['trees']:,} trees"],
            credit="Map data © OpenStreetMap contributors · Overture Maps")
m["verdict"] = "RABAT"
MF.write(RD / "manifest.json", m)
raise SystemExit(1 if MF.report(MF.check(m, PLAN), "RABAT") else 0)
