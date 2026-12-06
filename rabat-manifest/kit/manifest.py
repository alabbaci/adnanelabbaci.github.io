"""The manifest: one file that says what a build is.

It holds the five acts with their seconds, every group of parts, the landing second of every counted
part, the moment the build is switched on, what runs after it, the events a viewer can notice and
every number the film prints. The picture, the HUD and the score all read this one file, so they
cannot disagree, and check() can grade a film before a single frame is rendered.

    from manifest import make, write, load, check, report, stats, counter

Plain Python, no Blender needed.
"""
import json
import re

import numpy as np

ACTS = ("input", "build", "switch", "dive", "proof")

# Thresholds of the checks. Every one of them came from a film that looked fine and was not.
RULES = dict(
    input_max=1.5,          # the input holds the opening for at most this many seconds
    first_move=0.6,         # after the input act something must start within this many seconds
    act_gap=0.6,            # acts follow each other with at most this gap
    landed_in_build=0.95,   # share of the counted parts that land inside the build act
    quiet_build=1.0,        # longest pause between two landings, from the first to the last one of the build act
    quiet_film=3.0,         # longest stretch of the whole film with nothing new
    landed_before_switch=0.9,
)


def make(name, title, input, unit, scale, fps, frames, acts, groups, lands, switch, works, events, facts, proof, credit=None):
    """Assemble a manifest dict. lands: one landing second per counted part. groups: dicts with key, label,
    count, t0, t1. acts: dicts with key, t0, t1, what. events: dicts with t, what."""
    lands = sorted(round(float(x), 3) for x in lands)
    m = dict(manifest=1, name=name, title=title, input=input, unit=unit, scale=scale,
             film=dict(fps=int(fps), frames=int(frames), seconds=round(frames / fps, 3)),
             acts=[dict(key=a["key"], t0=round(float(a["t0"]), 3), t1=round(float(a["t1"]), 3), what=a["what"]) for a in acts],
             groups=[dict(key=g["key"], label=g["label"], count=int(g["count"]), t0=round(float(g["t0"]), 3), t1=round(float(g["t1"]), 3)) for g in groups],
             parts=len(lands), lands=lands, switch=switch, works=list(works),
             events=sorted((dict({"t": round(float(e["t"]), 3), "what": e["what"]}, **({"say": e["say"]} if e.get("say") else {}))
                            for e in events), key=lambda e: e["t"]),
             facts=facts, proof=list(proof))
    if credit:
        m["credit"] = credit
    return m


def write(path, m):
    with open(path, "w", encoding="utf-8") as f:
        json.dump(m, f, ensure_ascii=False, separators=(",", ":"))
        f.write("\n")


def load(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def act(m, key):
    return next(a for a in m["acts"] if a["key"] == key)


def act_at(m, t):
    cur = m["acts"][0]
    for a in m["acts"]:
        if t >= a["t0"]:
            cur = a
    return cur


def counter(m, t):
    """How many counted parts have landed by second t. This is the number on the HUD."""
    return int(np.searchsorted(np.asarray(m["lands"]), t, side="right"))


def moments(m):
    """Every second at which something new starts: act starts, events, and landings (thinned to 0.25 s)."""
    ts = [a["t0"] for a in m["acts"]] + [e["t"] for e in m["events"]]
    lands = np.asarray(m["lands"])
    if len(lands):
        ts += [float(lands.min())] + sorted(set(np.ceil(lands * 4) / 4))
    return np.array(sorted(set(round(float(t), 3) for t in ts)))


def stats(m):
    """Measured numbers of a manifest: what the checks and the cards print."""
    dur = m["film"]["seconds"]
    lands = np.asarray(m["lands"], float)
    b = act(m, "build")
    sw = m["switch"]["t"]
    inb = lands[(lands >= b["t0"] - 1e-6) & (lands <= b["t1"] + 1e-6)]
    srt = np.sort(lands)
    in_1s = np.searchsorted(srt, srt + 1.0, side="left") - np.arange(len(srt)) if len(srt) else np.zeros(1, int)  # landings in [t, t + 1 s)
    mo = moments(m)
    edges = np.concatenate([mo, [dur]])
    gaps = np.diff(edges)
    k = int(np.argmax(gaps)) if len(gaps) else 0
    quiet_build = float(np.diff(inb).max()) if len(inb) > 1 else 0.0
    pr = act(m, "proof")["t0"]
    before = np.diff(np.concatenate([mo[mo < pr], [pr]]))  # the same measure without the final hold
    return dict(seconds=dur, parts=len(lands), first_land=float(lands.min()) if len(lands) else None,
                last_land=float(lands.max()) if len(lands) else None,
                landed_in_build=float(len(inb) / max(len(lands), 1)),
                landed_before_switch=float((lands <= sw).mean()) if len(lands) else 0.0,
                peak_per_s=int(in_1s.max()), peak_at=float(srt[int(np.argmax(in_1s))]) if len(srt) else 0.0,
                quiet_build=quiet_build, quiet_film=float(gaps.max()) if len(gaps) else dur,
                quiet_film_at=float(edges[k]) if len(gaps) else 0.0,
                quiet_before_proof=float(before.max()) if len(before) else 0.0, events=len(m["events"]))


def _numbers(text):
    out = []
    for tok in re.findall(r"\d[\d,]*(?:\.\d+)?", text):
        try:
            out.append(float(tok.replace(",", "")))
        except ValueError:
            pass
    return out


def check(m, plan=None):
    """Grade a manifest. Returns rows of (ok, rule, detail). With a plan, the build is also held to it."""
    R = RULES
    rows = []

    def row(ok, rule, detail):
        rows.append((bool(ok), rule, detail))

    dur = m["film"]["seconds"]
    keys = [a["key"] for a in m["acts"]]
    row(tuple(keys) == ACTS, "five acts in order", " > ".join(keys))
    if tuple(keys) != ACTS:
        return rows
    a_in, a_b, a_sw, a_dv, a_pr = m["acts"]
    row(abs(a_in["t0"]) < 1e-6 and abs(a_pr["t1"] - dur) < 0.05, "the acts cover the film", f"0 to {a_pr['t1']:g} s of {dur:g} s")
    worst = max(abs(m["acts"][i + 1]["t0"] - m["acts"][i]["t1"]) for i in range(4))
    row(worst <= R["act_gap"], "no hole between acts", f"largest {worst:.2f} s, limit {R['act_gap']} s")
    d_in = a_in["t1"] - a_in["t0"]
    row(d_in <= R["input_max"], "the input holds the opening, then gives way", f"{d_in:.2f} s, limit {R['input_max']} s")
    st = stats(m)
    mo = moments(m)
    after = mo[mo > a_in["t0"] + 1e-6]
    first = float(after.min()) if len(after) else dur
    row(first - a_in["t1"] <= R["first_move"], "something starts right after the input", f"first at {first:.2f} s, input ends {a_in['t1']:.2f} s")
    gsum = sum(g["count"] for g in m["groups"])
    row(m["parts"] == len(m["lands"]) == gsum, "one count everywhere", f"parts {m['parts']:,}, landings {len(m['lands']):,}, groups add up to {gsum:,}")
    row(st["landed_in_build"] >= R["landed_in_build"], "the parts land in the build act", f"{st['landed_in_build'] * 100:.1f}%, at least {R['landed_in_build'] * 100:.0f}%")
    row(st["quiet_build"] <= R["quiet_build"], "the counter never stalls in the build", f"longest pause {st['quiet_build']:.2f} s, limit {R['quiet_build']} s")
    row(st["quiet_film"] <= R["quiet_film"], "something new all the way through",
        f"longest stretch {st['quiet_film']:.2f} s from {st['quiet_film_at']:.2f} s, limit {R['quiet_film']} s")
    sw = m["switch"]
    row(a_sw["t0"] - 0.05 <= sw["t"] <= a_sw["t1"] + 0.05, "the switch is inside its act", f"{sw['t']:g} s, act {a_sw['t0']:g} to {a_sw['t1']:g} s")
    row(st["landed_before_switch"] >= R["landed_before_switch"], "the build is there before the switch",
        f"{st['landed_before_switch'] * 100:.1f}% landed, at least {R['landed_before_switch'] * 100:.0f}%")
    row(len(m["works"]) >= 1, "something runs after the switch", f"{len(m['works'])}: " + ", ".join(w["what"] for w in m["works"])[:90])
    known = {float(m["parts"])}
    for v in m["facts"].values():
        if isinstance(v, (int, float)) and not isinstance(v, bool):
            known.add(float(v))
    bad = []
    for line in m["proof"]:
        bad += [x for x in _numbers(line) if not any(abs(x - k) < 1e-6 for k in known)]
    row(not bad, "every number in the proof is a fact of the model", "all found in facts" if not bad else f"not in facts: {bad}")
    for g in m["groups"]:
        if g["t1"] < g["t0"] or g["count"] < 1:
            row(False, "groups are well formed", f"{g['key']}: count {g['count']}, {g['t0']} to {g['t1']}")
            break
    else:
        row(True, "groups are well formed", f"{len(m['groups'])} groups")
    if plan is not None:
        pk = {a["key"]: a for a in plan.get("acts", [])}
        off = max((max(abs(a["t0"] - pk[a["key"]]["t0"]), abs(a["t1"] - pk[a["key"]]["t1"])) for a in m["acts"] if a["key"] in pk), default=0.0)
        row(off <= 0.25, "the acts are where the plan put them", f"largest shift {off:.2f} s")
        got = {g["key"]: g for g in m["groups"]}
        late = []
        for pg in plan.get("groups", []):
            g = got.get(pg["key"])
            if g is None:
                late.append(f"{pg['key']} missing")
            elif g["t0"] < pg["t0"] - 0.15 or g["t1"] > pg["t1"] + 0.15:
                late.append(f"{pg['key']} {g['t0']:.2f} to {g['t1']:.2f} (plan {pg['t0']} to {pg['t1']})")
            elif "count" in pg and pg["count"] != g["count"]:
                late.append(f"{pg['key']} count {g['count']} (plan {pg['count']})")
        row(not late, "every group lands in its planned window", "all inside" if not late else "; ".join(late)[:160])
    return rows


def report(rows, name=""):
    """Print the rows, return the number of failed checks."""
    fails = sum(1 for ok, _, _ in rows if not ok)
    if name:
        print(name)
    for ok, rule, detail in rows:
        print(f"  {'ok  ' if ok else 'FAIL'}  {rule}: {detail}")
    print(f"  {len(rows) - fails} of {len(rows)} checks pass")
    return fails
