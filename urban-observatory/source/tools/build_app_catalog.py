# SPDX-FileCopyrightText: 2026 Mohamed Abdelrahman Ebrahim
# SPDX-License-Identifier: MIT

"""Build the unified catalog + seed workspace for the Observatory app (the folder above source/).

Merges:
  - indicator_knowledge_base/official_indicators.json   (253 official indicators, official Arabic names)
  - indicator_knowledge_base/official_indicator_variables.json (34 KB variables)
  - indicator_knowledge_base/expected_data_owners.json
  - indicator_knowledge_base/frameworks.json
  - data/indicators.json + data/variables.json + formulas/formula_registry.json (10 operational starters)
  - data/values.csv, data/targets.csv, city workspace Dakhla submissions (seed data)

Outputs:
  ../data/catalog.json         immutable bilingual indicator catalog (source/tests only)
  ../data/catalog.bin          gzip of catalog.json — the file the SPA loads (ship this, not the .json)
  ../data/seed_workspace.json  default demo workspace (2 cities, programs, agencies, values)
  ../data/sources.json         where every Dakhla value comes from, for the app's Sources page
  ../data/SOURCES.txt          the same, as readable text that travels with the data files
                                           (both from city_workspaces/dakhla/sources.json)

File-first rule: pure stdlib, no network, no database.
"""

from __future__ import annotations

import csv
import gzip
import hashlib
import shutil
import io
import json
import textwrap
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT_DIR = ROOT.parent / "data"      # the app lives in the folder above source/

# ---------------------------------------------------------------- bilingual maps

DOMAIN_LABELS = {
    "society": ("المجتمع والسكان", "Society & Population"),
    "environment": ("البيئة", "Environment"),
    "governance": ("الحوكمة", "Governance"),
    "housing": ("الإسكان", "Housing"),
    "mobility": ("التنقل والنقل", "Mobility & Transport"),
    "utilities": ("المرافق", "Utilities"),
    "poverty": ("الفقر", "Poverty"),
    "basic_services": ("الخدمات الأساسية", "Basic Services"),
    "food_security": ("الأمن الغذائي", "Food Security"),
    "health": ("الصحة", "Health"),
    "education": ("التعليم", "Education"),
    "gender": ("المساواة بين الجنسين", "Gender Equality"),
    "water": ("المياه والصرف", "Water & Sanitation"),
    "energy": ("الطاقة", "Energy"),
    "economy": ("الاقتصاد والعمل", "Economy & Work"),
    "infrastructure": ("البنية التحتية", "Infrastructure"),
    "inequality": ("الحد من اللامساواة", "Reduced Inequality"),
    "land_use": ("استخدامات الأراضي", "Land Use"),
    "culture": ("الثقافة والتراث", "Culture & Heritage"),
    "public_space": ("الفضاء العام", "Public Space"),
    "resilience": ("المرونة الحضرية", "Urban Resilience"),
    "safety": ("السلامة العامة", "Public Safety"),
    "waste": ("إدارة النفايات", "Waste Management"),
    "urban": ("التنمية الحضرية", "Urban Development"),
    "climate": ("المناخ", "Climate"),
    "biodiversity": ("التنوع الحيوي", "Biodiversity"),
    "partnerships": ("الشراكات", "Partnerships"),
    "consumption": ("الاستهلاك والإنتاج", "Consumption & Production"),
    "consumption_production": ("الاستهلاك والإنتاج", "Consumption & Production"),
    "technology": ("التقنية والابتكار", "Technology & Innovation"),
    "ecosystems": ("النظم البيئية", "Ecosystems"),
    "marine": ("البيئة البحرية", "Marine Environment"),
}

UNIT_LABELS = {
    "people": ("نسمة", "people"),
    "percent": ("٪", "%"),
    "sqkm": ("كم²", "km²"),
    "sqm": ("م²", "m²"),
    "sqm_per_person": ("م² لكل فرد", "m² per person"),
    "people_per_sqkm": ("نسمة/كم²", "people per km²"),
    "households": ("أسرة معيشية", "households"),
    "ug_per_m3": ("ميكروغرام/م³", "µg/m³"),
    "ug/m3": ("ميكروغرام/م³", "µg/m³"),
    "deaths_per_100k_population": ("وفاة لكل 100 ألف نسمة", "deaths per 100k"),
    "per_100000_population": ("لكل 100 ألف نسمة", "per 100,000 people"),
    "index": ("مؤشر مركب", "index"),
    "ratio": ("نسبة", "ratio"),
    "score": ("درجة", "score"),
    "number": ("عدد", "count"),
    "count": ("عدد", "count"),
    "see_metadata": ("حسب المنهجية الرسمية", "per official metadata"),
    "tonnes": ("طن", "tonnes"),
    "kwh": ("كيلوواط ساعة", "kWh"),
    "usd": ("دولار أمريكي", "USD"),
    "years": ("سنة", "years"),
    "hours": ("ساعة", "hours"),
    "km": ("كم", "km"),
    "per_1000_population": ("لكل 1000 نسمة", "per 1,000 people"),
    "per_1000_live_births": ("لكل 1000 مولود حي", "per 1,000 live births"),
    "kg_per_capita": ("كجم لكل فرد", "kg per capita"),
    "kwh_per_capita": ("كيلوواط ساعة لكل فرد", "kWh per capita"),
    "usd_per_capita": ("دولار لكل فرد", "USD per capita"),
    "litres_per_capita_per_day": ("لتر للفرد يوميًا", "litres per capita per day"),
    "mortality_rate": ("معدل وفيات", "mortality rate"),
    "tonnes_per_capita": ("طن لكل فرد", "tonnes per capita"),
    "co2_tonnes_per_capita": ("طن CO₂ لكل فرد", "tonnes CO₂ per capita"),
    "mbps": ("ميجابت/ثانية", "Mbps"),
    "hectares": ("هكتار", "hectares"),
    "local_currency": ("بالعملة المحلية", "local currency"),
    "boolean_or_score": ("درجة تقييم", "assessment score"),
    "scale_0_1": ("مقياس 0–1", "scale 0–1"),
    "boolean": ("نعم/لا", "yes/no"),
    "cities": ("مدينة", "cities"),
    "currency_per_capita": ("عملة لكل فرد", "currency per capita"),
    "disruptions": ("انقطاع", "disruptions"),
    "incidents": ("واقعة", "incidents"),
    "per_100k_people": ("لكل 100 ألف نسمة", "per 100,000 people"),
    "rate": ("معدل", "rate"),
    "samples": ("عينة", "samples"),
    "ug_m3": ("ميكروغرام/م³", "µg/m³"),
}

# starter owner_hint / values.csv owner strings -> canonical owner ids
OWNER_STRING_MAP = {
    "statistics authority": "OWNER_NATIONAL_STATISTICS",
    "national/statistical office": "OWNER_NATIONAL_STATISTICS",
    "planning authority": "OWNER_MUNICIPAL_PLANNING",
    "municipality/planning authority": "OWNER_MUNICIPAL_PLANNING",
    "transport authority": "OWNER_TRANSPORT_AUTHORITY",
    "transport/planning authority": "OWNER_TRANSPORT_AUTHORITY",
    "traffic authority": "OWNER_TRANSPORT_AUTHORITY",
    "environment authority": "OWNER_ENVIRONMENT_AUTHORITY",
    "water authority": "OWNER_WATER_UTILITY",
    "waste/municipality authority": "OWNER_WASTE_AUTHORITY",
    "waste authority": "OWNER_WASTE_AUTHORITY",
    "utilities/municipality": "OWNER_SERVICE_DELIVERY_UNIT",
    "utilities authority": "OWNER_SERVICE_DELIVERY_UNIT",
    "municipality": "OWNER_MUNICIPAL_PLANNING",
}

STATUS_FROM_QUALITY = {
    "validated": "validated",
    "estimated": "received",
    "pending": "received",
    "missing": "requested",
}


def load_json(rel: str):
    with open(ROOT / rel, encoding="utf-8") as fh:
        return json.load(fh)


def load_csv(rel: str):
    with open(ROOT / rel, encoding="utf-8", newline="") as fh:
        return list(csv.DictReader(fh))


def map_owner(owner_string: str, fallback: str = "OWNER_MUNICIPAL_PLANNING") -> str:
    return OWNER_STRING_MAP.get((owner_string or "").strip().lower(), fallback)


def norm_unit(unit: str) -> str:
    return (unit or "").strip() or "see_metadata"


# ---------------------------------------------------------------- catalog build


def build_owners():
    kb = load_json("indicator_knowledge_base/expected_data_owners.json")["owners"]
    owners = {
        o["owner_id"]: {
            "id": o["owner_id"],
            "name_ar": o["name_ar"],
            "name_en": o["name_en"],
            "type": o.get("owner_type", "sector_authority"),
        }
        for o in kb
    }
    owners.setdefault(
        "OWNER_SERVICE_DELIVERY_UNIT",
        {
            "id": "OWNER_SERVICE_DELIVERY_UNIT",
            "name_ar": "وحدة تقديم الخدمات",
            "name_en": "Service delivery unit",
            "type": "municipal_department",
        },
    )
    return owners


def build_frameworks():
    kb = load_json("indicator_knowledge_base/frameworks.json")["frameworks"]
    frameworks = {
        f["framework_id"]: {
            "id": f["framework_id"],
            "name_ar": f["name_ar"],
            "name_en": f["name_en"],
            "type": f.get("framework_type", ""),
            "url": f.get("primary_url", ""),
        }
        for f in kb
    }
    frameworks["LOCAL"] = {
        "id": "LOCAL",
        "name_ar": "مؤشرات المرصد المحلية",
        "name_en": "Local Observatory Indicators",
        "type": "local",
        "url": "",
    }
    return frameworks


def load_extensions():
    """Load optional formulas and variable definitions for indexed indicators."""
    path = ROOT / "indicator_knowledge_base" / "completed_formula_extensions.json"
    if not path.exists():
        return {}, []
    with open(path, encoding="utf-8") as fh:
        data = json.load(fh)
    return {r["indicator_id"]: r for r in data.get("indicators", [])}, data.get("variables", [])


def load_translations():
    """Arabic translations of definitions/formula descriptions (optional overlay)."""
    path = ROOT / "indicator_knowledge_base" / "catalog_arabic_translations.json"
    if not path.exists():
        return {}
    with open(path, encoding="utf-8") as fh:
        data = json.load(fh)
    return {r["indicator_id"]: r for r in data.get("translations", [])}


def apply_translations(indicators, translations):
    for ind in indicators:
        tr = translations.get(ind["id"])
        if not tr:
            continue
        if tr.get("definition_ar") and ind.get("definition_en"):
            ind["definition_ar"] = tr["definition_ar"]
        if ind.get("formula"):
            if tr.get("formula_description_ar"):
                ind["formula"]["description_ar"] = tr["formula_description_ar"]
            if tr.get("assumptions_ar") and len(tr["assumptions_ar"]) == len(ind["formula"].get("assumptions", [])):
                ind["formula"]["assumptions_ar"] = tr["assumptions_ar"]
        disagg = ind.get("disaggregation") or []
        if tr.get("disaggregation_ar") and len(tr["disaggregation_ar"]) == len(disagg) and disagg:
            ind["disaggregation_ar"] = tr["disaggregation_ar"]


def build_variables(owners, ext_variables=()):
    variables = {}
    for v in ext_variables:
        variables[v["id"]] = {
            "id": v["id"],
            "name_ar": v["name_ar"],
            "name_en": v["name_en"],
            "unit": norm_unit(v.get("unit")),
            "data_type": v.get("data_type", "number"),
            "var_type": v.get("var_type", "measure"),
            "owner_id": v.get("owner_id") or "OWNER_NATIONAL_STATISTICS",
        }
    for v in load_json("indicator_knowledge_base/official_indicator_variables.json")["variables"]:
        variables[v["variable_id"]] = {
            "id": v["variable_id"],
            "name_ar": v["name_ar"],
            "name_en": v["name_en"],
            "unit": norm_unit(v.get("unit")),
            "data_type": v.get("data_type", "number"),
            "var_type": v.get("variable_type", "measure"),
            "owner_id": v.get("expected_owner_id") or "OWNER_NATIONAL_STATISTICS",
        }
    for v in load_json("data/variables.json")["variables"]:
        variables[v["variable_id"]] = {
            "id": v["variable_id"],
            "name_ar": v["name_ar"],
            "name_en": v["name_en"],
            "unit": norm_unit(v.get("unit")),
            "data_type": v.get("data_type", "number"),
            "var_type": "measure",
            "owner_id": map_owner(v.get("owner", "")),
            "description_en": v.get("description", ""),
        }
    missing_owner = [v["id"] for v in variables.values() if v["owner_id"] not in owners]
    if missing_owner:
        raise SystemExit(f"variables with unknown owner ids: {missing_owner}")
    return variables


def build_indicators(owners, variables, extensions=None):
    extensions = extensions or {}
    indicators = []

    formula_registry = {
        f["formula_id"]: f for f in load_json("formulas/formula_registry.json")["formulas"]
    }
    targets = {
        (t["indicator_id"], t["city_id"]): t for t in load_csv("data/targets.csv")
    }

    for ind in load_json("data/indicators.json")["indicators"]:
        formula = formula_registry.get(ind["formula_id"])
        indicators.append(
            {
                "id": ind["indicator_id"],
                "code": ind["code"],
                "name_ar": ind["name_ar"],
                "name_en": ind["name_en"],
                "definition_en": ind.get("definition", ""),
                "framework": "LOCAL",
                "framework_hint": ind.get("framework_hint", ""),
                "domain": ind["domain"],
                "theme": ind.get("theme", ""),
                "unit": norm_unit(ind.get("unit")),
                "status": "operational",
                "classification": "local",
                "difficulty": "low",
                "availability": "high",
                "goal": "",
                "sdg_target": "",
                "variables": ind.get("required_variables", []),
                "owner_id": map_owner(ind.get("owner_hint", "")),
                "direction": ind.get("target_direction", "higher_is_better"),
                "methodology_url": "",
                "evidence": "observatory",   # the Observatory's own formula, never an official method
                # the UN indicator it follows closely, and how the two differ
                **({"near_un": ind["un_counterpart"]} if ind.get("un_counterpart") else {}),
                "confidence": "high",
                "formula": {
                    "expression": formula["expression"],
                    "description_en": formula.get("description", ""),
                    "output_unit": norm_unit(formula.get("output_unit")),
                    "assumptions": formula.get("assumptions", []),
                }
                if formula
                else None,
            }
        )

    for ind in load_json("indicator_knowledge_base/official_indicators.json")["indicators"]:
        ready = ind.get("implementation_status") == "implementation_ready"
        formula_expr = ind.get("formula_expression")
        definition = ind.get("definition") or ""
        if definition.strip() == (ind.get("name_en") or "").strip():
            definition = ""
        disagg = [
            d for d in ind.get("disaggregation_needs", []) if d != "see official metadata"
        ]
        ext = extensions.get(ind["indicator_id"])
        record = {
            "id": ind["indicator_id"],
            "code": ind.get("official_code", ""),
            "name_ar": ind["name_ar"],
            "name_en": ind["name_en"],
            "definition_en": definition,
            "framework": ind.get("framework_id", "UN_SDG_GLOBAL"),
            "framework_hint": "",
            "domain": ind.get("domain", "governance"),
            "theme": ind.get("theme", ""),
            "unit": norm_unit(ind.get("unit")),
            "status": "ready" if ready else "indexed",
            "classification": ind.get("classification", "official"),
            "difficulty": ind.get("implementation_difficulty", ""),
            "availability": ind.get("data_availability_expectation", ""),
            "goal": ind.get("goal", ""),
            "sdg_target": ind.get("target", ""),
            "variables": ind.get("required_variables", []),
            "owner_id": ind.get("expected_source_owner_id") or "OWNER_NATIONAL_STATISTICS",
            "direction": "",
            "methodology_url": ind.get("methodology_source_url", ""),
            "disaggregation": disagg,
            # a proxy is never the official method, whatever its formula was read from
            "evidence": ("proxy" if "proxy" in (ind.get("classification"), ind.get("evidence")) else "official_metadata") if ready else "",
            "confidence": "high" if ready else "",
            "formula": {
                "expression": formula_expr,
                "description_en": ind.get("formula_description", ""),
                "output_unit": norm_unit(ind.get("unit")),
                "assumptions": [],
            }
            if ready and formula_expr
            else None,
        }
        if ext and not ready:
            record.update(
                {
                    "unit": norm_unit(ext.get("unit")),
                    "status": "ready",
                    "difficulty": ext.get("difficulty", record["difficulty"]),
                    "availability": ext.get("availability", record["availability"]),
                    "variables": ext.get("required_variable_ids") or [v["id"] for v in ext.get("required_variables", [])],
                    "evidence": ext.get("evidence", "title_derived"),
                    "confidence": ext.get("confidence", "medium"),
                    "formula": {
                        "expression": ext["formula_expression"],
                        "description_en": ext.get("formula_description", ""),
                        "output_unit": norm_unit(ext.get("unit")),
                        "assumptions": [],
                    },
                }
            )
            if ext.get("notes"):
                record["completion_notes"] = ext["notes"]
        indicators.append(record)

    # integrity checks
    seen = set()
    un_names = {i["id"]: f"SDG {i['code']}" for i in indicators if i["framework"] == "UN_SDG_GLOBAL"}
    for ind in indicators:
        near = ind.get("near_un", {})
        if near and not all(near.get(k) for k in ("name", "document", "differs_en", "differs_ar")):
            raise SystemExit(f"{ind['id']}: un_counterpart needs its name, document and the differences in both languages")
        for note in near.get("cities", {}).values():
            if not (note.get("note_en") and note.get("note_ar")):
                raise SystemExit(f"{ind['id']}: a city's note needs both languages")
        if near.get("indicator") and un_names.get(near["indicator"]) != near["name"]:
            raise SystemExit(f"{ind['id']}: {near['indicator']} is not {near['name']} in the catalog")
        if (ind["framework"] == "LOCAL") != (ind["evidence"] == "observatory"):
            raise SystemExit(f"{ind['id']}: only the Observatory's own indicators carry its own method")
        if ind["classification"] == "proxy" and ind["evidence"] != "proxy":
            raise SystemExit(f"{ind['id']}: a proxy cannot carry the official method")
        if ind["id"] in seen:
            raise SystemExit(f"duplicate indicator id {ind['id']}")
        seen.add(ind["id"])
        if ind["owner_id"] not in owners:
            raise SystemExit(f"{ind['id']}: unknown owner {ind['owner_id']}")
        for var in ind["variables"]:
            if var not in variables:
                raise SystemExit(f"{ind['id']}: unknown variable {var}")
        if ind["status"] in ("operational", "ready") and not ind["formula"]:
            raise SystemExit(f"{ind['id']}: computable status but no formula")
        if ind["domain"] not in DOMAIN_LABELS:
            raise SystemExit(f"{ind['id']}: domain {ind['domain']} missing bilingual label")

    return indicators, targets


# ---------------------------------------------------------------- seed workspace


def seed_agencies_from_owners(owner_ids, owners):
    agencies = []
    for oid in owner_ids:
        o = owners[oid]
        agencies.append(
            {
                "id": "agency_" + oid.lower().removeprefix("owner_"),
                "owner_id": oid,
                "name_ar": o["name_ar"],
                "name_en": o["name_en"],
                "type": o["type"],
                "contact_name": "",
                "contact_email": "",
            }
        )
    return agencies


def is_meta(ind):
    """a meta indicator measures the data process (input completeness), not the city"""
    return "completeness_pct" in json.dumps(ind.get("formula", {}).get("expression", ""))


def program_variables(program_ids, indicators_by_id):
    """the variables a program asks for: the inputs of its indicators, a meta indicator's
    only when the program has nothing else (same rule as programVariables in js/core/store.js)"""
    inds = [indicators_by_id[pid] for pid in program_ids]
    real = [i for i in inds if not is_meta(i)] or inds
    return sorted({v for i in real for v in i["variables"]})


def seed_city_from_values(profile, program_ids, value_rows, indicators_by_id, variables, owners,
                          agencies=None, agency_by_owner=None):
    var_ids = program_variables(program_ids, indicators_by_id)
    owner_ids = sorted({variables[v]["owner_id"] for v in var_ids})
    if agencies is None:
        agencies = seed_agencies_from_owners(owner_ids, owners)
        agency_by_owner = {a["owner_id"]: a["id"] for a in agencies}

    values = {}
    assignments = {}
    for row in value_rows:
        vid = row["variable_id"]
        if vid not in variables:
            continue
        quality = (row.get("quality_status") or "pending").strip()
        raw = (row.get("value") or "").strip()
        values[vid] = {
            "value": float(raw) if raw else None,
            "quality": quality,
            "source": row.get("source", ""),
            "updated": row.get("last_updated", ""),
        }
        owner_id = variables[vid]["owner_id"]
        assignments[vid] = {
            "agency_id": agency_by_owner.get(owner_id, agencies[0]["id"]),
            "status": STATUS_FROM_QUALITY.get(quality, "requested"),
            "due": "",
            "note": "",
        }
    for vid in var_ids:
        if vid not in assignments:
            owner_id = variables[vid]["owner_id"]
            assignments[vid] = {
                "agency_id": agency_by_owner.get(owner_id, agencies[0]["id"]),
                "status": "not_started",
                "due": "",
                "note": "",
            }
            values.setdefault(vid, {"value": None, "quality": "missing", "source": "", "updated": ""})

    profile["program"] = program_ids
    profile["agencies"] = agencies
    profile["assignments"] = assignments
    profile["values"] = values
    return profile


def to_workspace_v2(profile, extra_periods=None):
    """Reshape a single-period city into the app's workspace v2 layout:
    values/assignments keyed by period, values further keyed by area
    ("city" = city-wide; district ids are added once spatial areas exist).
    extra_periods: {period: (values, assignments)} for additional cycles."""
    period = profile.pop("period")
    values = profile.pop("values")
    assignments = profile.pop("assignments")
    by_period = {period: (values, assignments), **(extra_periods or {})}
    periods = sorted(by_period)
    profile["periods"] = periods
    profile["areas"] = []
    profile["assignments"] = {p: by_period[p][1] for p in periods}
    profile["values"] = {p: {"city": by_period[p][0]} for p in periods}
    return profile


def period_slice(profile_args, period, rows, *args, **kwargs):
    """Values + assignments for one extra period, using the same rules as the main cycle."""
    tmp = seed_city_from_values({**profile_args, "period": period}, *args[:1], rows, *args[1:], **kwargs)
    return tmp["values"], tmp["assignments"]


def load_dakhla_districts():
    """Districts (areas) + per-district values written by tools/dakhla/*.py.
    Also copies the boundaries and map layers next to the seed so the app can load them on demand."""
    spatial = ROOT / "city_workspaces" / "dakhla" / "spatial"
    geo = json.loads((spatial / "boundaries" / "districts.geojson").read_text(encoding="utf-8"))
    geo.pop("name", None)
    areas = [{"id": p["id"], "level": "district", "parent": "city",
              **{k: p[k] for k in ("name_ar", "name_en", "borough_ar", "borough_en")}}
             for p in (f["properties"] for f in geo["features"])]
    out = OUT_DIR / "cities" / "dakhla"
    out.mkdir(parents=True, exist_ok=True)
    packed = json.dumps(geo, ensure_ascii=False, separators=(",", ":"))
    (out / "areas.geojson").write_text(packed, encoding="utf-8")
    (out / "land.geojson").write_text(packed, encoding="utf-8")   # the districts are land only already
    if (out / "layers").exists():
        shutil.rmtree(out / "layers")
    shutil.copytree(spatial / "layers", out / "layers")
    return areas, load_csv("city_workspaces/dakhla/spatial/district_values.csv")


def aggregate_city_rows(district_rows):
    """City-wide value rows (submission-CSV shape) from district rows: additive
    variables are summed; PM2.5 is the population-weighted mean of the districts (the
    SDG 11.6.2 convention: the air people breathe); quality is the worst of the inputs."""
    rank = {"validated": 0, "estimated": 1, "pending": 2}
    by_var = {}
    for r in district_rows:
        by_var.setdefault(r["variable_id"], []).append(r)
    pop = {r["area_id"]: float(r["value"]) for r in by_var.get("VAR_POP_TOTAL", [])}
    rows = []
    for vid, rs in by_var.items():
        vals = [float(r["value"]) for r in rs]
        if vid == "VAR_PM25_ANNUAL":
            weights = [pop.get(r["area_id"], 0.0) for r in rs]
            value = sum(v * w for v, w in zip(vals, weights)) / sum(weights) if sum(weights) else sum(vals) / len(vals)
        else:
            value = sum(vals)
        quality = max((r["quality_status"] for r in rs), key=lambda q: rank.get(q, 3))
        rows.append({
            "variable_id": vid,
            "value": str(round(value, 4)),
            "quality_status": quality,
            "source": {
                "VAR_PM25_ANNUAL": f"Population-weighted mean of {len(rs)} districts: SatPM2.5 V6.GL.03 (ACAG)",
            }.get(vid, f"Sum of {len(rs)} districts"),
            "last_updated": f"{rs[0]['period']}-12-31",
        })
    return rows


def build_seed(indicators, targets, variables, owners):
    indicators_by_id = {i["id"]: i for i in indicators}
    starter_ids = [i["id"] for i in indicators if i["status"] == "operational"]

    demo_targets = {
        ind_id: {
            "baseline_period": t["baseline_period"],
            "baseline_value": float(t["baseline_value"]) if t["baseline_value"] else None,
            "target_period": t["target_period"],
            "target_value": float(t["target_value"]) if t["target_value"] else None,
            "target_min": float(t["target_min"]) if t["target_min"] else None,
            "target_max": float(t["target_max"]) if t["target_max"] else None,
            "direction": t["direction"],
        }
        for (ind_id, city_id), t in targets.items()
        if city_id == "demo_city"
    }

    demo_profile = {
            "id": "demo_city",
            "name_ar": "مدينة المرصد التجريبية",
            "name_en": "Demo Observatory City",
            "country_ar": "دولة افتراضية",
            "country_en": "Fictional Country",
            "period": "2026",
            "population": 1250000,
            "targets": demo_targets,
            "seeded": True,
    }
    multi = load_csv("data/values_multi_period.csv")
    demo_2025 = period_slice(
        demo_profile, "2025",
        [r for r in multi if r["city_id"] == "demo_city" and r["period"] == "2025"],
        starter_ids, indicators_by_id, variables, owners,
    )
    demo = to_workspace_v2(
        seed_city_from_values(
            dict(demo_profile), starter_ids, load_csv("data/values.csv"),
            indicators_by_id, variables, owners,
        ),
        extra_periods={"2025": demo_2025},
    )

    agencies = [
        {"id": a["agency_id"], "owner_id": "", "name_ar": a["name_ar"], "name_en": a["name_en"],
         "type": a["agency_type"], "contact_name": "", "contact_email": ""}
        for a in load_json("city_workspaces/dakhla/organizations/agency_registry.json")["agencies"]
    ]
    # data owner in the catalog -> the closest agency in Dakhla
    owner_map = {
        "OWNER_NATIONAL_STATISTICS": "hcp_dakhla",
        "OWNER_MUNICIPAL_PLANNING": "agence_urbaine_dakhla",
        "OWNER_TRANSPORT_AUTHORITY": "narsa",
        "OWNER_ENVIRONMENT_AUTHORITY": "environnement_dakhla",
        "OWNER_WATER_UTILITY": "srm_dakhla",
        "OWNER_WASTE_AUTHORITY": "commune_dakhla",
        "OWNER_SERVICE_DELIVERY_UNIT": "commune_dakhla",
    }
    missing = set(owner_map.values()) - {a["id"] for a in agencies}
    if missing:
        raise SystemExit(f"agency_registry.json: no {', '.join(sorted(missing))}")

    layer = "data/cities/dakhla/layers/"
    profile = {
        "id": "dakhla",
        "name_ar": "الداخلة",
        "name_en": "Dakhla",
        "country_ar": "المغرب",
        "country_en": "Morocco",
        "period": "2024",       # the census year: the one with the most published figures
        "population": None,     # set below from the latest city total
        "targets": {},
        "seeded": True,
        # map setup for the spatial views (areas file is copied next to the seed).
        # No stops, transit or stations: no city bus network was running at the end of 2026
        "geo": {
            "areas_url": "data/cities/dakhla/areas.geojson",
            "land_url": "data/cities/dakhla/land.geojson",
            "layers": {
                "parks": layer + "parks.geojson",
                "buildings": layer + "buildings/{id}.json",
                # the "simulation" view's ground (tools/dakhla/layers.py)
                "roads": layer + "twin/roads.json",
                "water": layer + "twin/water.json",
                "green": layer + "twin/green.json",
                "basemap": layer + "twin/basemap.json",
            },
            "center": [-15.935, 23.715], "zoom": 11.2,
            "focus": [-15.9385, 23.7015],   # the simulation view opens over the town
        },
        "events": [],
    }
    kwargs = dict(agencies=agencies, agency_by_owner=owner_map)
    areas, district_rows = load_dakhla_districts()

    # City-wide values: the published or census-based city figure where there is one
    # (city_values.csv); the rest (land area, PM2.5) is worked out from the districts.
    # Basic services and transport access have no source and stay missing.
    city_file = load_csv("city_workspaces/dakhla/city_values.csv")
    city_rows = {}
    for period in sorted({r["period"] for r in district_rows}):
        own = [{**r, "last_updated": f"{period}-12-31"} for r in city_file if r["period"] == period]
        known = {r["variable_id"] for r in own}
        city_rows[period] = own + [r for r in aggregate_city_rows([r for r in district_rows if r["period"] == period])
                                   if r["variable_id"] not in known]
    profile["population"] = next(
        round(float(r["value"])) for r in city_rows[max(city_rows)] if r["variable_id"] == "VAR_POP_TOTAL")

    extra = {
        period: period_slice(profile, period, rows, starter_ids, indicators_by_id, variables, owners, **kwargs)
        for period, rows in city_rows.items() if period != profile["period"]
    }
    dakhla = to_workspace_v2(seed_city_from_values(
        dict(profile), starter_ids, city_rows[profile["period"]], indicators_by_id, variables, owners, **kwargs,
    ), extra_periods=extra)
    for asg in dakhla["assignments"].values():      # the catalog names a generic owner for these two
        for vid in ("VAR_POP_PT_ACCESS", "VAR_WASTE_COLLECTED_HH"):
            if vid in asg:
                asg[vid]["agency_id"] = "commune_dakhla"

    # districts: values per period × area (same record shape as city-wide values)
    dakhla["areas"] = areas
    for r in district_rows:
        slot = dakhla["values"].setdefault(r["period"], {}).setdefault(r["area_id"], {})
        slot[r["variable_id"]] = {
            "value": float(r["value"]),
            "quality": r["quality_status"],
            "source": r["source"],
            "updated": f"{r['period']}-12-31",
        }

    return {"version": 2, "cities": [demo, dakhla]}


# ---------------------------------------------------------------- sources


def build_sources(seed):
    """The Dakhla source registry as the site ships it. Stops the build when a value in the
    seed has no source entry, or an entry is missing a part a reader needs."""
    src = load_json("city_workspaces/dakhla/sources.json")
    src["inputs"] = [i for i in src["inputs"] if i.get("on_site", True)]   # what the site does not show stays in the workspace file
    ids = {i["id"] for i in src["inputs"]}
    problems = []
    for i in src["inputs"]:
        for key in ("provider_ar", "provider_en", "dataset", "code", "name_ar", "name_en", "address", "page", "license_page"):
            if not i.get(key):
                problems.append(f"{i['id']}: no {key}")
        if "retrieved" not in i:
            problems.append(f"{i['id']}: say when it was retrieved, or null for 'not recorded'")
        if i.get("license") not in src["licenses"]:
            problems.append(f"{i['id']}: unknown license {i.get('license')}")
    for vid, v in src["values"].items():
        for level in ("area", "city"):
            o = v[level]
            if o["origin"] not in ("published", "computed", "none"):
                problems.append(f"{vid}/{level}: origin {o['origin']}")
            if o["origin"] in ("computed", "none") and not (o.get("how_ar") and o.get("how_en")):
                problems.append(f"{vid}/{level}: computed, but not from what and how")
            problems += [f"{vid}: unknown input {i}" for i in o.get("inputs", v["inputs"]) if i not in ids]
    for n in src["comparisons"]:
        named = [*(n["values"] if n["values"] != "*" else []), *(v for vs in n.get("except", {}).values() for v in vs)]
        problems += [f"{n['id']}: unknown variable {v}" for v in named if v not in src["values"]]
    city = next(c for c in seed["cities"] if c["id"] == src["city"])
    shown = {vid for areas in city["values"].values() for recs in areas.values() for vid, r in recs.items() if r["value"] is not None}
    problems += [f"{vid}: in the seed without a source" for vid in sorted(shown - set(src["values"]))]
    if problems:
        raise SystemExit("sources.json: " + "; ".join(problems))
    return src


def sources_text(src, variables):
    """SOURCES.txt: the registry in plain text, next to the data files it describes"""
    bar = "-" * 78
    wrap = lambda label, text: textwrap.fill(text, 78, initial_indent=f"  {label:<14}", subsequent_indent=" " * 16,
                                             break_long_words=False, break_on_hyphens=False)
    lic_name = lambda k: src["licenses"][k].get("name") or src["licenses"][k]["name_en"]
    names = {i["id"]: i for i in src["inputs"]}
    out = [
        "Sources of the Dakhla data",
        "Urban Observatory for Dakhla, https://alabbaci.github.io/adnanelabbaci.github.io/urban-observatory/",
        "",
        textwrap.fill("Where the numbers and map layers in this folder come from, under which license, and which "
                      f"values the Urban Observatory computed. Licenses checked on the providers' pages on {src['checked']}. "
                      "The site's MIT license does not cover this data. The same list, in Arabic and English: "
                      "https://alabbaci.github.io/adnanelabbaci.github.io/urban-observatory/?lang=en#/sources", 78, break_long_words=False, break_on_hyphens=False),
        "", bar, "Inputs", bar,
    ]
    for i in src["inputs"]:
        lic = f"{lic_name(i['license'])}, {src['licenses'][i['license']]['url']}"
        if i.get("license_scope_en"):
            lic += f" ({i['license_scope_en'].rstrip('.')})"
        out += ["", i["name_en"] + (f", {i['years']}" if i["years"] else ""),
                wrap("Provider", i["provider_en"]), wrap("Dataset", i["dataset"]), wrap("Code", i["code"]),
                wrap("Address", i["address"])]
        if i.get("files"):
            out.append(wrap("Files", ", ".join(i["files"])))
        out += [wrap("Page", i["page"]), wrap("Retrieved", i["retrieved"] or "not recorded")]
        if i.get("compared_en"):
            out.append(wrap("Compared", f"with the provider on {src['checked']}: {i['compared_en']}"))
        out += [wrap("License", lic), wrap("Confirmed at", i["license_page"])]
        if i.get("note_en"):
            out.append(wrap("Note", i["note_en"]))
    out += ["", bar, "Published or computed", bar]
    for vid, v in src["values"].items():
        out += ["", f"{variables[vid]['name_en']} ({vid})"]
        for level, label in (("area", "Districts"), ("city", "Whole city")):
            o = v[level]
            if o["origin"] == "published":
                text = f"published by the provider. {o.get('how_en', '')}".strip()
            elif o["origin"] == "none":
                text = o["how_en"]
            else:
                text = f"computed by the Urban Observatory. {o['how_en']}"
            out.append(wrap(label, text))
        out.append(wrap("From", "; ".join(names[i]["name_en"] for i in dict.fromkeys(v["inputs"] + v["city"].get("inputs", [])))))
    out += ["", bar, "Comparing years", bar]
    for n in src["comparisons"]:
        out += ["", textwrap.fill(n["note_en"], 78, break_long_words=False, break_on_hyphens=False)]
        if n.get("page"):
            out.append(f"  {n['page']}")
    out += ["", bar, "Files made from OpenStreetMap", bar, "",
            textwrap.fill("Contains information from OpenStreetMap, which is made available under the Open Database License "
                          "(ODbL) 1.0. (c) OpenStreetMap contributors, https://www.openstreetmap.org/copyright. "
                          "The data files below are extracts of that database and are available under the same license: "
                          "https://opendatacommons.org/licenses/odbl/1-0/", 78, break_long_words=False, break_on_hyphens=False),
            "",
            "  cities/dakhla/areas.geojson", "  cities/dakhla/land.geojson", "  cities/dakhla/layers/parks.geojson",
            "  cities/dakhla/layers/buildings/", "  cities/dakhla/layers/twin/roads.json", "  cities/dakhla/layers/twin/water.json",
            "  cities/dakhla/layers/twin/green.json",
            "",
            "Map credit: OpenFreeMap (c) OpenMapTiles Data from OpenStreetMap",
            "  https://openfreemap.org  https://openmaptiles.org",
            "  https://www.openstreetmap.org/copyright",
            "", bar, "Files made from Sentinel-2", bar, "",
            "Contains modified Copernicus Sentinel data 2026.", "", "  cities/dakhla/layers/twin/basemap.jpg", ""]
    return "\n".join(out)


def main():
    owners = build_owners()
    frameworks = build_frameworks()
    extensions, ext_variables = load_extensions()
    variables = build_variables(owners, ext_variables)
    indicators, targets = build_indicators(owners, variables, extensions)
    apply_translations(indicators, load_translations())

    used_units = {i["unit"] for i in indicators} | {v["unit"] for v in variables.values()}
    units = {}
    for u in sorted(used_units):
        ar, en = UNIT_LABELS.get(u, (u, u))
        units[u] = {"ar": ar, "en": en}

    domains_used = sorted({i["domain"] for i in indicators})
    catalog = {
        "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "stats": {
            "total": len(indicators),
            "operational": sum(1 for i in indicators if i["status"] == "operational"),
            "ready": sum(1 for i in indicators if i["status"] == "ready"),
            "indexed": sum(1 for i in indicators if i["status"] == "indexed"),
            "variables": len(variables),
            "frameworks": len(frameworks),
            "domains": len(domains_used),
        },
        "frameworks": list(frameworks.values()),
        "owners": list(owners.values()),
        "domains": [
            {"id": d, "name_ar": DOMAIN_LABELS[d][0], "name_en": DOMAIN_LABELS[d][1]}
            for d in domains_used
        ],
        "units": units,
        "variables": list(variables.values()),
        "indicators": indicators,
    }

    seed = build_seed(indicators, targets, variables, owners)
    sources = build_sources(seed)

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    with open(OUT_DIR / "catalog.json", "w", encoding="utf-8") as fh:
        json.dump(catalog, fh, ensure_ascii=False, separators=(",", ":"))
    # Compressed runtime artifact the SPA actually loads (data/catalog.bin). The plain
    # catalog.json is kept for tests/inspection but is NOT shipped to the public site;
    # only the .bin is, so the raw knowledge base isn't a directly-readable URL.
    packed = json.dumps(catalog, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    buf = io.BytesIO()
    with gzip.GzipFile(fileobj=buf, mode="wb", compresslevel=9, mtime=0) as gz:
        gz.write(packed)
    (OUT_DIR / "catalog.bin").write_bytes(buf.getvalue())
    # content hash: the app refreshes unedited demo cities when this changes
    seed["revision"] = hashlib.sha256(json.dumps(seed, sort_keys=True).encode("utf-8")).hexdigest()[:12]
    with open(OUT_DIR / "seed_workspace.json", "w", encoding="utf-8") as fh:
        json.dump(seed, fh, ensure_ascii=False, separators=(",", ":"))

    with open(OUT_DIR / "sources.json", "w", encoding="utf-8") as fh:
        json.dump(sources, fh, ensure_ascii=False, separators=(",", ":"))
    (OUT_DIR / "SOURCES.txt").write_text(sources_text(sources, variables), encoding="utf-8")

    print("catalog:", catalog["stats"])
    print("seed cities:", [c["id"] for c in seed["cities"]])
    print("written to", OUT_DIR)


if __name__ == "__main__":
    main()
