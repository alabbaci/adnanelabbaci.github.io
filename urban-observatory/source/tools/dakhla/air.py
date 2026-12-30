# SPDX-License-Identifier: MIT
"""Step 2b. The cells round Dakhla of the SatPM2.5 V6.GL.03 annual grids (0.01°, ACAG).

Public bucket satpmdata, no key: https://www.satpm.org. Writes .cache/pm<year>.npz.
"""
import os
from concurrent.futures import ThreadPoolExecutor

import h5py
import numpy as np
import s3fs
from geo import CACHE, PERIODS


def fetch(y):
    out = CACHE / f"pm{y}.npz"
    if out.exists():
        return y, "cached"
    proxy = os.environ.get("HTTPS_PROXY")
    fs = s3fs.S3FileSystem(anon=True, client_kwargs={"region_name": "us-east-1"},
                           config_kwargs={"proxies": {"https": proxy, "http": proxy}} if proxy else {})
    path = f"satpmdata/V6GL03/CNNPM25/Annual/AF/V6GL03.CNNPM25.AF.{y}01-{y}12.nc"      # the Africa cut-out
    with fs.open(path, "rb", block_size=1 << 20, cache_type="readahead") as f, h5py.File(f) as h:
        lat, lon = h["lat"][:], h["lon"][:]
        i, j = np.where((lat > 23.55) & (lat < 24.0))[0], np.where((lon > -16.05) & (lon < -15.7))[0]
        a = h["PM25"][i[0]:i[-1] + 1, j[0]:j[-1] + 1]
        a = np.where(a < 0, np.nan, a)      # the files mark missing cells with -999.9
        np.savez(out, a=a, lat=lat[i], lon=lon[j], source=path)
    return y, path, float(np.nanmean(a)), int(np.isnan(a).sum())


if __name__ == "__main__":
    with ThreadPoolExecutor(3) as ex:
        print(*ex.map(fetch, PERIODS), sep="\n")
