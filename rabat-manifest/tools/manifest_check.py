"""Grade a build's manifest. It costs nothing, so run it before the first frame is rendered.

python tools/manifest_check.py <build folder> [<build folder> ...]

Reads <build>/render_data/manifest.json and, if it is there, <build>/render_data/plan.json, prints the
measured numbers and every check, and exits with 1 if a check fails. The thresholds are RULES in
kit/manifest.py; docs/MANIFEST.md says where each one came from.
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "kit"))
import manifest as MF  # noqa: E402


def one(build):
    rd = Path(build) / "render_data"
    m = MF.load(rd / "manifest.json")
    plan = MF.load(rd / "plan.json") if (rd / "plan.json").exists() else None
    st = MF.stats(m)
    print(f"{m['name']}: {m['title']}")
    print(f"  {st['seconds']:g} s, {st['parts']:,} {m['unit']} in {len(m['groups'])} groups, {st['events']} events")
    print("  acts: " + "  ".join(f"{a['key']} {a['t0']:g} to {a['t1']:g}" for a in m["acts"]))
    print(f"  landings {st['first_land']:.2f} to {st['last_land']:.2f} s, busiest second {st['peak_per_s']:,} from {st['peak_at']:.2f} s, "
          f"longest pause in the build {st['quiet_build']:.2f} s")
    print(f"  longest stretch with nothing new: {st['quiet_film']:.2f} s from {st['quiet_film_at']:.2f} s ({st['quiet_before_proof']:.2f} s before the proof)")
    return MF.report(MF.check(m, plan))


def main():
    builds = [a for a in sys.argv[1:] if not a.startswith("--")]
    if not builds:
        raise SystemExit(__doc__)
    fails = sum(one(b) for b in builds)
    raise SystemExit(1 if fails else 0)


if __name__ == "__main__":
    main()
