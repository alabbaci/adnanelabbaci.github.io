# SPDX-FileCopyrightText: 2026 Mohamed Abdelrahman Ebrahim
# SPDX-License-Identifier: MIT

"""Integrity tests for the Observatory app catalog (../data/).

Run tools/build_app_catalog.py first; these tests validate its output so the
SPA can trust the data contract.
"""

import json
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
APP_DIR = ROOT.parent
DATA = APP_DIR / "data"

ALLOWED_OPS = {"value", "add", "subtract", "multiply", "divide", "round", "completeness_pct"}
ALLOWED_STATUS = {"operational", "ready", "indexed"}
REQUEST_STATUSES = {"not_started", "requested", "received", "validated", "approved"}
QUALITIES = {"validated", "estimated", "pending", "missing"}


def load(name):
    with open(DATA / name, encoding="utf-8") as fh:
        return json.load(fh)


def walk_expr(node, refs):
    if isinstance(node, str):
        refs.add(node)
    elif isinstance(node, (int, float)):
        return
    elif isinstance(node, dict):
        assert node.get("op") in ALLOWED_OPS, f"illegal op {node.get('op')}"
        for a in node.get("args", []):
            walk_expr(a, refs)
    else:
        raise AssertionError(f"bad expression node {node!r}")


class TestCatalog(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.catalog = load("catalog.json")
        cls.seed = load("seed_workspace.json")
        assert cls.seed["version"] == 2, "seed must use workspace v2 (period/area keyed)"
        cls.var_ids = {v["id"] for v in cls.catalog["variables"]}
        cls.owner_ids = {o["id"] for o in cls.catalog["owners"]}
        cls.domain_ids = {d["id"] for d in cls.catalog["domains"]}
        cls.fw_ids = {f["id"] for f in cls.catalog["frameworks"]}
        cls.ind_by_id = {i["id"]: i for i in cls.catalog["indicators"]}

    def test_stats_match_contents(self):
        stats = self.catalog["stats"]
        inds = self.catalog["indicators"]
        self.assertEqual(stats["total"], len(inds))
        for status in ALLOWED_STATUS:
            self.assertEqual(
                stats.get(status if status != "operational" else "operational"),
                sum(1 for i in inds if i["status"] == status),
            )
        self.assertEqual(stats["variables"], len(self.catalog["variables"]))

    def test_indicators_are_bilingual_and_classified(self):
        for ind in self.catalog["indicators"]:
            self.assertTrue(ind["name_ar"], ind["id"])
            self.assertTrue(ind["name_en"], ind["id"])
            self.assertIn(ind["status"], ALLOWED_STATUS, ind["id"])
            self.assertIn(ind["domain"], self.domain_ids, ind["id"])
            self.assertIn(ind["framework"], self.fw_ids, ind["id"])
            self.assertIn(ind["owner_id"], self.owner_ids, ind["id"])

    def test_variables_are_bilingual_with_unit_labels(self):
        units = self.catalog["units"]
        for v in self.catalog["variables"]:
            self.assertTrue(v["name_ar"], v["id"])
            self.assertTrue(v["name_en"], v["id"])
            self.assertIn(v["unit"], units, f"{v['id']}: unit {v['unit']} has no bilingual label")
            self.assertIn(v["owner_id"], self.owner_ids, v["id"])

    def test_computable_indicators_have_valid_formulas(self):
        for ind in self.catalog["indicators"]:
            if ind["status"] in ("operational", "ready"):
                self.assertIsNotNone(ind["formula"], ind["id"])
                refs = set()
                walk_expr(ind["formula"]["expression"], refs)
                for ref in refs:
                    self.assertIn(ref, self.var_ids, f"{ind['id']}: unknown variable {ref}")
                    self.assertIn(ref, set(ind["variables"]), f"{ind['id']}: {ref} not listed in required variables")
            for ref in ind["variables"]:
                self.assertIn(ref, self.var_ids, f"{ind['id']}: unknown required variable {ref}")

    def test_the_observatorys_own_formulas_never_pass_as_official(self):
        own = [i for i in self.catalog["indicators"] if i["framework"] == "LOCAL"]
        self.assertEqual(len(own), 10)
        for ind in self.catalog["indicators"]:
            self.assertEqual(ind["evidence"] == "observatory", ind["framework"] == "LOCAL", ind["id"])
        self.assertEqual({i["code"] for i in own if "near_un" in i},
                         {"OBS-POP-002", "OBS-TRN-001", "OBS-GRN-001", "OBS-WST-001", "OBS-WAT-001", "OBS-MOB-001", "OBS-AIR-001"})
        for ind in own:
            self.assertTrue(ind["code"].startswith("OBS-"), ind["id"])   # the license names them by this prefix
            u = ind.get("near_un")
            if u:
                if "indicator" in u:
                    self.assertEqual("SDG " + self.ind_by_id[u["indicator"]]["code"], u["name"], ind["id"])
                self.assertRegex(u["document"], r"^https://(unstats\.un\.org|unhabitat\.org|www\.itu\.int)/", ind["id"])
                self.assertTrue(u["differs_en"] and u["differs_ar"], ind["id"])

    def test_a_proxy_or_a_model_never_passes_as_the_official_method(self):
        proxies = {i["code"] for i in self.catalog["indicators"] if i["evidence"] == "proxy"}
        self.assertEqual(proxies, {"UMF-WATER-QUALITY-LOCAL", "UMF-RENEWABLE-ENERGY-LOCAL",
                                   "1.5.2", "1.5.3", "3.2.1", "3.3.4", "3.4.2", "3.9.1", "3.9.3", "3.a.1", "11.5.2", "11.b.2"})
        for ind in self.catalog["indicators"]:
            notes = ind.get("completion_notes", "")
            if ind["classification"] == "proxy" or "operational proxy" in notes or "official series is age-standardized" in notes.lower():
                self.assertNotEqual(ind["evidence"], "official_metadata", ind["id"])   # 2.1.1 stays "derived, pending review"
        # Dakhla ran no city bus network at the end of 2026: the access share stays blank, never zero or modelled
        dakhla = next(c for c in self.seed["cities"] if c["id"] == "dakhla")
        for areas in dakhla["values"].values():
            for vals in areas.values():
                self.assertIsNone(vals.get("VAR_POP_PT_ACCESS", {}).get("value"))

    def test_no_duplicate_indicator_ids(self):
        ids = [i["id"] for i in self.catalog["indicators"]]
        self.assertEqual(len(ids), len(set(ids)))

    def test_seed_cities_reference_catalog(self):
        for c in self.seed["cities"]:
            agency_ids = {a["id"] for a in c["agencies"]}
            for pid in c["program"]:
                self.assertIn(pid, self.ind_by_id, f"{c['id']}: unknown program indicator {pid}")
            self.assertEqual(sorted(c["values"]), c["periods"], f"{c['id']}: values not keyed by its periods")
            self.assertEqual(sorted(c["assignments"]), c["periods"])
            area_ids = {"city"} | {a["id"] for a in c["areas"]}
            for period in c["periods"]:
                for vid, asg in c["assignments"][period].items():
                    self.assertIn(vid, self.var_ids, f"{c['id']}: assignment for unknown variable {vid}")
                    self.assertIn(asg["status"], REQUEST_STATUSES)
                    if asg["agency_id"]:
                        self.assertIn(asg["agency_id"], agency_ids)
                for area, area_values in c["values"][period].items():
                    self.assertIn(area, area_ids, f"{c['id']}: values for unknown area {area}")
                    for vid, rec in area_values.items():
                        self.assertIn(vid, self.var_ids, f"{c['id']}: value for unknown variable {vid}")
                        self.assertIn(rec["quality"], QUALITIES)
                        if rec["quality"] == "missing":
                            self.assertIsNone(rec["value"], f"{c['id']}/{vid}: missing quality must have null value")

    def test_seed_district_boundaries_match_areas(self):
        """Cities with a 3D map ship a boundaries file whose feature ids are exactly the areas."""
        for c in self.seed["cities"]:
            geo = c.get("geo")
            if not geo:
                continue
            path = APP_DIR / geo["areas_url"]
            self.assertTrue(path.is_file(), f"{c['id']}: missing {geo['areas_url']}")
            fc = json.loads(path.read_text(encoding="utf-8"))
            ids = {f["properties"]["id"] for f in fc["features"]}
            self.assertEqual(ids, {a["id"] for a in c["areas"]}, f"{c['id']}: boundary ids differ from areas")

    def test_seed_demo_city_computes(self):
        """Re-implement the engine's core rule: demo city density must compute."""
        demo = next(c for c in self.seed["cities"] if c["id"] == "demo_city")
        latest = demo["values"][demo["periods"][-1]]["city"]
        pop = latest["VAR_POP_TOTAL"]["value"]
        area = latest["VAR_URBAN_AREA_SQKM"]["value"]
        self.assertIsNotNone(pop)
        self.assertIsNotNone(area)
        self.assertAlmostEqual(round(pop / area, 2), 3963.22, places=1)


if __name__ == "__main__":
    unittest.main()
