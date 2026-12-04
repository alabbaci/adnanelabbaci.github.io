// Turns a field read back from the card into polygon outlines (marching squares).
//
// px: RGBA bytes, W x H, the field near its edge packed in the first two bytes:
// 0..65535 for -2..+2 cells, at most zero inside. Returns polygons in metres:
// [[outer, hole, ...], ...], each ring closed, outer rings counter-clockwise.

export function traceField(px, W, H, cell) {
  // values on a grid padded by one cell of "outside" all round
  const PW = W + 2, PH = H + 2;
  const val = new Float32Array(PW * PH).fill(2);
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const k = (j * W + i) * 4;
      val[(j + 1) * PW + i + 1] = (px[k] * 256 + px[k + 1]) / 65535 * 4 - 2;
    }
  }
  const inside = k => val[k] <= 0;

  // Edges of the padded grid: 2*k is the edge from point k to its right neighbour,
  // 2*k+1 the edge from point k to the one above. A contour piece runs from one
  // edge of a square to another, with the area on its left.
  const next = new Int32Array(2 * PW * PH).fill(-1);
  for (let j = 0; j < PH - 1; j++) {
    for (let i = 0; i < PW - 1; i++) {
      const k = j * PW + i;
      const c = (inside(k) ? 1 : 0) | (inside(k + 1) ? 2 : 0) | (inside(k + PW + 1) ? 4 : 0) | (inside(k + PW) ? 8 : 0);
      if (c === 0 || c === 15) continue;
      const Bt = 2 * k, Lf = 2 * k + 1, Rt = 2 * (k + 1) + 1, Tp = 2 * (k + PW);
      switch (c) {
        case 1: next[Bt] = Lf; break;
        case 2: next[Rt] = Bt; break;
        case 3: next[Rt] = Lf; break;
        case 4: next[Tp] = Rt; break;
        case 5: next[Bt] = Lf; next[Tp] = Rt; break;
        case 6: next[Tp] = Bt; break;
        case 7: next[Tp] = Lf; break;
        case 8: next[Lf] = Tp; break;
        case 9: next[Bt] = Tp; break;
        case 10: next[Rt] = Bt; next[Lf] = Tp; break;
        case 11: next[Rt] = Tp; break;
        case 12: next[Lf] = Rt; break;
        case 13: next[Bt] = Rt; break;
        case 14: next[Lf] = Bt; break;
      }
    }
  }

  // where the contour crosses an edge, in metres
  const point = e => {
    const k = e >> 1, i = k % PW, j = (k - i) / PW, up = e & 1;
    const a = val[k], b = val[up ? k + PW : k + 1];
    const t = a === b ? 0.5 : Math.min(1, Math.max(0, a / (a - b)));
    // grid point (i, j) of the padded grid is the centre of cell (i-1, j-1)
    return [(i - 0.5 + (up ? 0 : t)) * cell, (j - 0.5 + (up ? t : 0)) * cell];
  };

  // Raw outlines never touch or cross: each piece stays in its own grid square.
  const raw = [];
  for (let e0 = 0; e0 < next.length; e0++) {
    if (next[e0] < 0) continue;
    const ring = [];
    let e = e0;
    while (e >= 0 && next[e] >= 0) {
      ring.push(point(e));
      const n = next[e];
      next[e] = -1;
      e = n;
      if (e === e0) break;
    }
    if (ring.length >= 3 && Math.abs(signedArea([...ring, ring[0]])) >= cell * cell * 0.5) raw.push(ring);   // drop specks
  }

  // Thinning the points can push two outlines across each other where the area is narrow.
  // Where that happens, thin those outlines less, and in the end not at all.
  const tols = [cell * 0.2, cell * 0.05, 0], level = new Uint8Array(raw.length);
  const thin = i => (tols[level[i]] ? simplify(raw[i], tols[level[i]]) : raw[i]);
  const cur = raw.map((_, i) => thin(i));
  for (let round = 0; round < tols.length; round++) {
    const bad = crossing(cur, cell * 16);
    if (!bad.size) break;
    for (const i of bad) { level[i] = Math.min(tols.length - 1, level[i] + 1); cur[i] = thin(i); }
  }
  const rings = cur.filter(r => r.length >= 3).map(r => { const pts = [...r, r[0]]; return { pts, area: signedArea(pts) }; });

  const shells = rings.filter(r => r.area > 0).map(r => ({ ...r, box: bbox(r.pts), holes: [] }));
  for (const hole of rings.filter(r => r.area < 0)) {
    const [x, y] = hole.pts[0];
    let best = null;
    for (const s of shells) {
      if (x < s.box[0] || x > s.box[2] || y < s.box[1] || y > s.box[3]) continue;
      if ((!best || s.area < best.area) && contains(s.pts, x, y)) best = s;
    }
    if (best) best.holes.push(hole.pts);
  }
  return shells.map(s => [s.pts, ...s.holes]);
}

function signedArea(p) {
  let a = 0;
  for (let i = 0; i < p.length - 1; i++) a += p[i][0] * p[i + 1][1] - p[i + 1][0] * p[i][1];
  return a / 2;
}
function bbox(p) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of p) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return [x0, y0, x1, y1];
}
function contains(p, x, y) {
  let c = false;
  for (let i = 0; i < p.length - 1; i++) {
    const [ax, ay] = p[i], [bx, by] = p[i + 1];
    if ((ay > y) !== (by > y) && x < ax + (y - ay) / (by - ay) * (bx - ax)) c = !c;
  }
  return c;
}

// Douglas-Peucker on an open run of points, without recursion.
function simplify(pts, tol) {
  const n = pts.length;
  if (n < 5) return pts;
  // split a closed ring at its farthest point from the start so both halves have ends to hold on to
  let far = 1, fd = 0;
  for (let i = 1; i < n; i++) {
    const d = (pts[i][0] - pts[0][0]) ** 2 + (pts[i][1] - pts[0][1]) ** 2;
    if (d > fd) { fd = d; far = i; }
  }
  const keep = new Uint8Array(n);
  keep[0] = keep[far] = 1;
  const stack = [[0, far], [far, n]];             // n stands for the start again
  const at = i => pts[i === n ? 0 : i];
  while (stack.length) {
    const [a, b] = stack.pop();
    if (b - a < 2) continue;
    const [ax, ay] = at(a), [bx, by] = at(b), dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy) || 1e-9;
    let worst = -1, wd = tol;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((pts[i][0] - ax) * dy - (pts[i][1] - ay) * dx) / len;
      if (d > wd) { wd = d; worst = i; }
    }
    if (worst > 0) { keep[worst] = 1; stack.push([a, worst], [worst, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

// Which rings have an edge that touches or crosses another edge, of the same ring or not.
// Edges are binned on a coarse grid so only neighbours are compared.
function crossing(rings, bin) {
  const bins = new Map(), bad = new Set(), segs = [];
  rings.forEach((r, ri) => {
    for (let i = 0; i < r.length; i++) {
      const a = r[i], b = r[(i + 1) % r.length], id = segs.length;
      segs.push([a[0], a[1], b[0], b[1], ri, i, r.length]);
      const x0 = Math.floor(Math.min(a[0], b[0]) / bin), x1 = Math.floor(Math.max(a[0], b[0]) / bin);
      const y0 = Math.floor(Math.min(a[1], b[1]) / bin), y1 = Math.floor(Math.max(a[1], b[1]) / bin);
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const k = y * 100003 + x, list = bins.get(k);
        if (list) list.push(id); else bins.set(k, [id]);
      }
    }
  });
  const side = (ax, ay, bx, by, px, py) => Math.sign((bx - ax) * (py - ay) - (by - ay) * (px - ax));
  for (const list of bins.values()) {
    for (let p = 0; p < list.length; p++) {
      const s = segs[list[p]];
      for (let q = p + 1; q < list.length; q++) {
        const t = segs[list[q]];
        if (s[4] === t[4]) {                                   // neighbours on a ring share a corner, which is fine
          const d = Math.abs(s[5] - t[5]);
          if (d <= 1 || d === s[6] - 1) continue;
        }
        if (Math.max(s[0], s[2]) < Math.min(t[0], t[2]) || Math.max(t[0], t[2]) < Math.min(s[0], s[2]) ||
            Math.max(s[1], s[3]) < Math.min(t[1], t[3]) || Math.max(t[1], t[3]) < Math.min(s[1], s[3])) continue;
        const a = side(s[0], s[1], s[2], s[3], t[0], t[1]), b = side(s[0], s[1], s[2], s[3], t[2], t[3]);
        const c = side(t[0], t[1], t[2], t[3], s[0], s[1]), d = side(t[0], t[1], t[2], t[3], s[2], s[3]);
        if (a !== b && c !== d || (a === 0 && b === 0 && c === 0 && d === 0)) { bad.add(s[4]); bad.add(t[4]); }
      }
    }
  }
  return bad;
}
