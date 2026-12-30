# SPDX-License-Identifier: MIT
"""How far apart the open PM2.5 estimates for Dakhla are. No monitor publishes PM2.5 here, so this
is a check of spread, not of accuracy. Not shown as values in the app; quoted in the source notes.

Writes spatial/air_check.json: annual means at the city (23.70, -15.94), µg/m³.
"""
import os
import re
from concurrent.futures import ThreadPoolExecutor

import h5py
import requests
import s3fs
from geo import PERIODS, SPATIAL, dump

LAT, LON = 23.70, -15.94
PRODUCTS = {"SatPM2.5 V6.GL.03 (used here)": "V6GL03/CNNPM25", "SatPM2.5 V5.GL.07.02 (same group, other method)": "V5GL0702/GWRPM25",
            "SatPM2.5 V6.GL.02.04 (retired)": "archive/V6GL0204/CNNPM25"}


def main():
    proxy = os.environ.get("HTTPS_PROXY")
    fs = s3fs.S3FileSystem(anon=True, client_kwargs={"region_name": "us-east-1"},
                           config_kwargs={"proxies": {"https": proxy, "http": proxy}} if proxy else {})
    jobs = []
    for name, pre in PRODUCTS.items():
        base = f"satpmdata/{pre}/Annual"
        sub = fs.ls(base)
        base = next((s for end in ("/AF", "/GL", "/Global") for s in sub if s.endswith(end)), base)
        for f in fs.ls(base):
            m = re.search(r"\.(20\d\d)01-\1", f)
            if m and m[1] in PERIODS and f.endswith(".nc"):
                jobs.append((name, m[1], f))

    def read(job):
        with fs.open(job[2], "rb", block_size=1 << 20) as f, h5py.File(f) as h:
            key = lambda *names: next(k for k in h if any(k.lower().startswith(n) for n in names))
            la, lo = h[key("lat")][:], h[key("lon")][:]
            return job[0], job[1], round(float(h[key("pm25", "gwrpm25", "cnnpm25")][abs(la - LAT).argmin(), abs(lo - LON).argmin()]), 1)

    out = {}
    with ThreadPoolExecutor(6) as ex:
        for name, y, v in ex.map(read, jobs):
            out.setdefault(name, {})[y] = v
    h = requests.get("https://air-quality-api.open-meteo.com/v1/air-quality", timeout=90, params={
        "latitude": LAT, "longitude": LON, "hourly": "pm2_5", "domains": "cams_global",
        "start_date": "2023-01-01", "end_date": "2024-12-31"}).json()["hourly"]
    for y in ("2023", "2024"):
        v = [p for t, p in zip(h["time"], h["pm2_5"]) if t.startswith(y) and p is not None]
        out.setdefault("CAMS global forecasts, via Open-Meteo", {})[y] = round(sum(v) / len(v), 1)
    dump(SPATIAL / "air_check.json", out)
    print(out)


if __name__ == "__main__":
    main()
