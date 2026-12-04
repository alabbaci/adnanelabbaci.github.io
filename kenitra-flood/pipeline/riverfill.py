"""
riverfill.py

Fills the rivers that GEM-15 leaves empty, using only GEM-15's own banks.

GEM-15 (Google Research, 15 m, stereo optical) has no data under water, so
every river, canal and pond is a hole in the terrain model.  The rule used
here is the one described for MRRpy's 15 m flood maps:

  1. fit the largest circle at each place in the river
     (centred on the water cell, growing until it touches land);
  2. water cannot stand above the lowest bank that circle touches;
  3. ... and it must run downhill.

Step 3 is applied on river "slabs": the water cells of one branch that lie
at the same distance, measured through the water, from the outlet.  A slab
takes the lowest of its cells' caps, and no slab may stand above any slab
upstream of it.  Nothing is ever raised, so no filled cell stands above its
banks.

Only numpy and scipy are needed.
"""

import heapq

import numpy as np
from scipy import ndimage
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components

NEIGH = [(-1, -1), (-1, 0), (-1, 1), (0, -1), (0, 1), (1, -1), (1, 0), (1, 1)]


def split_sea(water, edge_seed, radius_cells):
    """Open water (wider than 2 x radius) connected to the seed edge."""
    edt = ndimage.distance_transform_edt(water)
    core = edt > radius_cells
    lab, _ = ndimage.label(core, structure=np.ones((3, 3)))
    ids = np.unique(lab[edge_seed & core])
    ids = ids[ids > 0]
    core = np.isin(lab, ids)
    # grow the core back by the radius, inside the water
    back = ndimage.distance_transform_edt(~core) <= radius_cells + 0.5
    return water & back


def bridge_gaps(water, gap_cells=3):
    """Land cells that close a narrow gap between two separate water bodies.

    Bridges survive in the terrain model as thin strips of "land" across the
    river.  A strip is opened only when it joins two different water bodies.
    """
    r = int(gap_cells)
    yy, xx = np.mgrid[-r:r + 1, -r:r + 1]
    disk = yy * yy + xx * xx <= r * r
    closed = ndimage.binary_closing(water, structure=disk, border_value=1)
    cand = closed & ~water
    eight = np.ones((3, 3))
    wlab, _ = ndimage.label(water, structure=eight)
    clab, n = ndimage.label(cand, structure=eight)
    keep = np.zeros(n + 1, dtype=bool)
    grown = ndimage.grey_dilation(wlab, footprint=eight.astype(bool))   # a neighbouring water id
    lo = np.where(wlab > 0, wlab, np.iinfo(wlab.dtype).max)
    shrunk = ndimage.grey_erosion(lo, footprint=eight.astype(bool))    # the lowest neighbouring id
    hi_id = ndimage.maximum(grown, clab, index=np.arange(n + 1))
    lo_id = ndimage.minimum(shrunk, clab, index=np.arange(n + 1))
    keep[1:] = (hi_id[1:] > 0) & (lo_id[1:] < hi_id[1:])
    return cand & keep[clab]


def bank_caps(z, water, radius_cells, touch=1.5):
    """Lowest land cell touched by the largest circle centred on each water cell.

    radius_cells: distance from each water cell to the nearest land cell.
    A land cell is "touched" when it lies within radius + `touch` cells.
    Returns (cap, n_touched) for the water cells, in np.nonzero(water) order.
    """
    ny, nx = z.shape
    land_z = np.where(water | ~np.isfinite(z), np.inf, z)
    rr, cc = np.nonzero(water)
    rad = radius_cells[rr, cc]
    cap = np.full(rr.size, np.inf)
    count = np.zeros(rr.size, dtype=np.int32)
    kmax = int(np.ceil(rad.max() + touch)) if rr.size else 0
    for k in range(1, kmax + 1):                 # cells whose reach rounds up to k
        sel = np.flatnonzero((np.ceil(rad + touch) == k))
        if not sel.size:
            continue
        r0, c0, reach2 = rr[sel], cc[sel], (rad[sel] + touch) ** 2
        best = np.full(sel.size, np.inf)
        n = np.zeros(sel.size, dtype=np.int32)
        for dy in range(-k, k + 1):
            for dx in range(-k, k + 1):
                d2 = dy * dy + dx * dx
                if d2 > k * k or d2 == 0:
                    continue
                r, c = r0 + dy, c0 + dx
                ok = (d2 <= reach2) & (r >= 0) & (r < ny) & (c >= 0) & (c < nx)
                v = np.full(sel.size, np.inf)
                v[ok] = land_z[r[ok], c[ok]]
                n += np.isfinite(v)
                np.minimum(best, v, out=best)
        cap[sel], count[sel] = best, n
    return cap, count


def geodesic(mask, seeds, cell):
    """Distance through `mask` (8-connected) from the seed cells [same unit as cell]."""
    ny, nx = mask.shape
    dist = np.full(mask.shape, np.inf)
    heap = []
    for r, c in zip(*np.nonzero(seeds & mask)):
        dist[r, c] = 0.0
        heap.append((0.0, int(r), int(c)))
    heapq.heapify(heap)
    step = [cell * (2 ** 0.5 if dy and dx else 1.0) for dy, dx in NEIGH]
    while heap:
        d, r, c = heapq.heappop(heap)
        if d > dist[r, c]:
            continue
        for (dy, dx), w in zip(NEIGH, step):
            rn, cn = r + dy, c + dx
            if 0 <= rn < ny and 0 <= cn < nx and mask[rn, cn]:
                nd = d + w
                if nd < dist[rn, cn]:
                    dist[rn, cn] = nd
                    heapq.heappush(heap, (nd, rn, cn))
    return dist


def slabs_of(mask, bins):
    """Label groups of 8-connected mask cells sharing a distance bin.

    Returns (slab_id per mask cell or -1, n_slabs, pairs) where pairs is an
    (m, 2) array of touching slabs (upstream, downstream), bins one apart.
    """
    ny, nx = mask.shape
    idx = np.full(mask.shape, -1, dtype=np.int64)
    n = int(mask.sum())
    idx[mask] = np.arange(n)
    same_a, same_b, up, down = [], [], [], []
    for dy, dx in [(0, 1), (1, 0), (1, 1), (1, -1)]:
        a = idx[max(0, -dy):ny - max(0, dy), max(0, -dx):nx - max(0, dx)]
        b = idx[max(0, dy):ny - max(0, -dy), max(0, dx):nx - max(0, -dx)]
        ba = bins[max(0, -dy):ny - max(0, dy), max(0, -dx):nx - max(0, dx)]
        bb = bins[max(0, dy):ny - max(0, -dy), max(0, dx):nx - max(0, -dx)]
        both = (a >= 0) & (b >= 0)
        eq = both & (ba == bb)
        same_a.append(a[eq]); same_b.append(b[eq])
        hi = both & (ba == bb + 1)
        up.append(a[hi]); down.append(b[hi])
        lo = both & (bb == ba + 1)
        up.append(b[lo]); down.append(a[lo])
    sa, sb = np.concatenate(same_a), np.concatenate(same_b)
    graph = coo_matrix((np.ones(sa.size, dtype=np.int8), (sa, sb)), shape=(n, n))
    n_slabs, lab = connected_components(graph, directed=False)
    pairs = np.unique(np.stack([lab[np.concatenate(up)], lab[np.concatenate(down)]], 1), axis=0)
    out = np.full(mask.shape, -1, dtype=np.int64)
    out[mask] = lab
    return out, n_slabs, pairs


def run_downhill(slab_cap, slab_bin, pairs):
    """No slab may stand above a slab upstream of it (bins grow upstream)."""
    level = slab_cap.copy()
    if not len(pairs):
        return level
    order = np.argsort(-slab_bin[pairs[:, 0]], kind="stable")
    pairs = pairs[order]
    bins_up = slab_bin[pairs[:, 0]]
    starts = np.flatnonzero(np.r_[True, bins_up[1:] != bins_up[:-1]])
    ends = np.r_[starts[1:], len(pairs)]
    for s, e in zip(starts, ends):               # one distance bin at a time, upstream first
        np.minimum.at(level, pairs[s:e, 1], level[pairs[s:e, 0]])
    return level


def fill(z, cell, sea, sea_level=0.0, slab_m=None, pond_ratio=6.0):
    """Fill the no-data water cells of a GEM-15 window.

    z: (ny, nx) terrain [m], NaN under water.  sea: bool mask of open sea
    (part of the NaN area).  Returns a dict of full-size arrays:
      level   water surface of the filled cells (NaN elsewhere)
      radius  largest-circle radius [m]
      cap     lowest touched bank [m]
      dist    distance through the water to the component's outlet [m]
      half    largest radius found in the cell's slab [m] (half the local width)
      kind    0 land, 1 sea-connected river, 2 inland channel, 3 pond, 4 sea
    """
    slab_m = slab_m or cell
    water = ~np.isfinite(z)
    inland = water & ~sea
    edt = ndimage.distance_transform_edt(water)   # sea counts as water: no bank there
    radius = np.where(inland, edt, 0.0)
    cap_v, _ = bank_caps(z, inland, radius)
    cap = np.full(z.shape, np.nan)
    cap[inland] = cap_v
    # A cell so far inside wide water that its circle reaches no land has no cap of its own.
    cap[inland & ~np.isfinite(np.where(inland, cap, 0.0))] = np.inf

    level = np.full(z.shape, np.nan)
    dist = np.full(z.shape, np.nan)
    half = np.full(z.shape, np.nan)
    kind = np.zeros(z.shape, dtype=np.uint8)
    kind[sea] = 4

    lab, n_comp = ndimage.label(inland, structure=np.ones((3, 3)))
    touches_sea = ndimage.binary_dilation(sea, structure=np.ones((3, 3))) & inland
    sea_ids = set(np.unique(lab[touches_sea]).tolist()) - {0}
    objs = ndimage.find_objects(lab)
    for cid in range(1, n_comp + 1):
        sl = objs[cid - 1]
        sl = (slice(max(sl[0].start - 1, 0), sl[0].stop + 1), slice(max(sl[1].start - 1, 0), sl[1].stop + 1))
        m = lab[sl] == cid
        c = cap[sl]
        r = radius[sl] * cell
        finite = m & np.isfinite(c)
        if not finite.any():
            continue
        if cid in sea_ids:
            seeds = touches_sea[sl] & m
            floor, k = sea_level, 1
        else:
            lowest = np.where(finite, c, np.inf)
            seeds = np.zeros(m.shape, bool)
            seeds[np.unravel_index(np.argmin(lowest), m.shape)] = True
            floor, k = -np.inf, 2
        d = geodesic(m, seeds, cell)
        length, width = np.nanmax(np.where(m, d, np.nan)), 2.0 * r[m].max()
        if cid not in sea_ids and length < pond_ratio * max(width, cell):
            # compact still water: one level, the lowest bank it touches
            level[sl][m] = c[finite].min()
            dist[sl][m] = d[m]
            half[sl][m] = r[m].max()
            kind[sl][m] = 3
            continue
        bins = np.where(m, np.floor(d / slab_m), -1).astype(np.int64)
        slab, n_slabs, pairs = slabs_of(m, bins)
        ids = slab[m]
        slab_cap = np.full(n_slabs, np.inf)
        np.minimum.at(slab_cap, ids, c[m])
        slab_bin = np.zeros(n_slabs, dtype=np.int64)
        slab_bin[ids] = bins[m]
        slab_half = np.zeros(n_slabs)
        np.maximum.at(slab_half, ids, r[m])
        lev = run_downhill(slab_cap, slab_bin, pairs)
        # a slab with no bank in reach and nothing upstream takes the level below it
        if not np.isfinite(lev).all():
            lev[~np.isfinite(lev)] = np.nanmax(lev[np.isfinite(lev)]) if np.isfinite(lev).any() else floor
        lev = np.maximum(lev, floor)
        level[sl][m] = lev[ids]
        dist[sl][m] = d[m]
        half[sl][m] = slab_half[ids]
        kind[sl][m] = k
    return {"level": level, "radius": radius * cell, "cap": cap, "dist": dist, "half": half, "kind": kind}
