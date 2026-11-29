// DailyWildfireMAR page. Reads data/site.json (written by pipeline/06_export_site.py)
// and draws everything on canvas and SVG; no library and no external request.

const $ = (id) => document.getElementById(id);
const el = (tag, attrs = {}, text) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (text !== undefined) n.textContent = text;
  return n;
};
const svg = (tag, attrs = {}) => {
  const n = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  return n;
};
const nf = new Intl.NumberFormat("en-GB");
const ha = (v) => `${nf.format(Math.round(v))} ha`;
const pct = (v) => (v == null ? "none" : `${Math.round(v * 100)}%`);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const day = (iso, year = false) => {
  const [y, m, d] = iso.split("-").map(Number);
  return `${d} ${MONTHS[m - 1]}${year ? ` ${y}` : ""}`;
};
const addDays = (iso, n) => {
  const t = new Date(`${iso}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
};
const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

// ---- colour --------------------------------------------------------------
// Burn day: one ramp from pale yellow to near-black red, lighter = earlier.
const DAY_STOPS = [[250, 222, 120], [240, 160, 62], [214, 86, 34], [150, 36, 28], [70, 16, 24]];
const mix = (stops, t) => {
  const x = Math.max(0, Math.min(1, t)) * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(x));
  const f = x - i;
  return stops[i].map((c, k) => Math.round(c + f * (stops[i + 1][k] - c)));
};
const dayColour = (k, n) => mix(DAY_STOPS, n <= 1 ? 0.5 : k / (n - 1));
const rgb = (c, a = 1) => (a === 1 ? `rgb(${c[0]},${c[1]},${c[2]})` : `rgba(${c[0]},${c[1]},${c[2]},${a})`);
const MODEL = [43, 95, 179], TRUTH = [216, 67, 31], CHAR = [38, 38, 38];
const PROB_STOPS = [[190, 212, 245], [43, 95, 179], [16, 44, 110]];

const unrle = (pairs, n) => {
  const out = new Uint8Array(n);
  let p = 0;
  for (let i = 0; i < pairs.length; i += 2) { out.fill(pairs[i], p, p + pairs[i + 1]); p += pairs[i + 1]; }
  return out;
};

// ---- tooltip ---------------------------------------------------------------
const tip = $("tip");
function showTip(html, x, y) {
  tip.innerHTML = html;
  tip.style.display = "block";
  const w = tip.offsetWidth, h = tip.offsetHeight;
  tip.style.left = `${Math.min(window.innerWidth - w - 8, Math.max(8, x + 14))}px`;
  tip.style.top = `${y + 18 + h > window.innerHeight ? y - h - 10 : y + 18}px`;
}
const hideTip = () => { tip.style.display = "none"; };

// ---- a fire's day-of-burn grid ------------------------------------------------
function fireGrid(f) {
  if (!f._g) f._g = unrle(f.grid.rle, f.grid.w * f.grid.h);
  return f._g;
}

function drawFire(canvas, f, upTo, pixel) {
  const { w, h } = f.grid, g = fireGrid(f);
  const scale = Math.max(2, Math.round(1000 / Math.max(w, h)));   // whole pixels per cell, sharp at any width
  const pad = 28;
  canvas.width = w * scale + 2 * pad;
  canvas.height = h * scale + 2 * pad + 52;
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const cols = [];
  for (let k = 0; k < f.days; k++) cols.push(rgb(dayColour(k, f.days)));
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const v = g[y * w + x];
      if (!v) continue;
      if (v - 1 <= upTo) ctx.fillStyle = cols[v - 1];
      else ctx.fillStyle = "rgba(23,33,27,0.07)";       // not burned yet on this day
      ctx.fillRect(pad + x * scale, pad + y * scale, scale, scale);
    }
  }
  // scale bar: a round number of kilometres near a quarter of the width
  const km = [0.5, 1, 2, 5, 10].reduce((a, b) => (Math.abs(b * 1000 / pixel * scale - canvas.width / 4) < Math.abs(a * 1000 / pixel * scale - canvas.width / 4) ? b : a));
  const len = km * 1000 / pixel * scale, by = canvas.height - 22;
  ctx.fillStyle = "#17211b";
  ctx.fillRect(pad, by, len, 5);
  ctx.fillRect(pad, by - 9, 4, 14);
  ctx.fillRect(pad + len - 4, by - 9, 4, 14);
  ctx.font = `600 ${Math.round(canvas.width / 27)}px "Sofia Sans Condensed", Arial, sans-serif`;
  ctx.textBaseline = "middle";
  ctx.fillText(`${km} km`, pad + len + 14, by + 2);
  ctx.textAlign = "right";
  ctx.fillText("north is up", canvas.width - pad, by + 2);
  ctx.textAlign = "left";
}

function dayKey(list, f) {
  list.replaceChildren();
  for (let k = 0; k < f.days; k++) {
    const li = el("li");
    const sw = el("i");
    sw.style.background = rgb(dayColour(k, f.days));
    li.append(sw, `${day(addDays(f.start, k))}`);
    list.append(li);
  }
}

// ---- hero ------------------------------------------------------------------
function hero(site) {
  const f = site.fires[0];
  $("hero-caption").textContent = `The largest fire in the set burned ${ha(f.area_ha)} ${f.where} in ${f.days} days, from ${day(f.start, true)}.`;
  dayKey($("hero-key"), f);
  const canvas = $("hero-canvas");
  if (reduceMotion) { drawFire(canvas, f, f.days - 1, site.summary.pixel_m); return; }
  let k = 0;
  const step = () => {
    drawFire(canvas, f, k, site.summary.pixel_m);
    if (++k < f.days) setTimeout(step, 900);
  };
  step();
}

// ---- map -------------------------------------------------------------------
const CITIES = [["Tanger", -5.81, 35.77], ["Tétouan", -5.37, 35.57], ["Al Hoceïma", -3.93, 35.25], ["Nador", -2.93, 35.17],
  ["Oujda", -1.91, 34.68], ["Fès", -5.0, 34.03], ["Rabat", -6.84, 34.02], ["Casablanca", -7.62, 33.59],
  ["Béni Mellal", -6.35, 32.34], ["Marrakech", -7.99, 31.63], ["Agadir", -9.6, 30.43]];
const roleOf = (f) => (f.split === "train" || f.split === "val" ? "train" : f.split.startsWith("test") ? "test" : "aside");
const ROLE_TEXT = { train: "used to train the model", test: "held out to test it", aside: "set aside, too close to a test region" };

function drawMap(site, regions, onPick) {
  const box = { lon0: -10.6, lon1: -0.9, lat0: 29.3, lat1: 36.15 };
  const k = Math.cos((32.7 * Math.PI) / 180), S = 100;
  const X = (lon) => (lon - box.lon0) * k * S, Y = (lat) => (box.lat1 - lat) * S;
  const W = X(box.lon1), H = Y(box.lat0);
  const map = $("map");
  map.setAttribute("viewBox", `0 0 ${W.toFixed(0)} ${H.toFixed(0)}`);
  const ring = (r) => r.map(([lo, la], i) => `${i ? "L" : "M"}${X(lo).toFixed(1)} ${Y(la).toFixed(1)}`).join("") + "Z";
  for (const ft of regions.features) {
    const polys = ft.geometry.type === "Polygon" ? [ft.geometry.coordinates] : ft.geometry.coordinates;
    map.append(svg("path", { class: "region", d: polys.map((p) => p.map(ring).join("")).join("") }));
  }
  for (const [name, lo, la] of CITIES) {
    map.append(svg("circle", { class: "city-dot", cx: X(lo), cy: Y(la), r: 2.6 }));
    const t = svg("text", { class: "city", x: X(lo) + 7, y: Y(la) + 5 });
    t.textContent = name;
    map.append(t);
  }
  const big = Math.max(...site.fires.map((f) => f.area_ha));
  const dots = new Map();
  for (const f of [...site.fires].sort((a, b) => b.area_ha - a.area_ha)) {
    const c = svg("circle", {
      class: `fire ${roleOf(f)}`, cx: X(f.lon), cy: Y(f.lat), r: (3.5 + 16 * Math.sqrt(f.area_ha / big)).toFixed(1),
      tabindex: 0, role: "button", "aria-label": `${f.where}, ${day(f.start, true)}, ${ha(f.area_ha)}`,
    });
    const tell = (e) => showTip(`<b>${f.where}</b>${day(f.start, true)}, ${ha(f.area_ha)}<br>${ROLE_TEXT[roleOf(f)]}`, e.clientX, e.clientY);
    c.addEventListener("pointermove", tell);
    c.addEventListener("pointerleave", hideTip);
    c.addEventListener("click", () => onPick(f.id));
    c.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onPick(f.id); } });
    map.append(c);
    dots.set(f.id, c);
  }
  const n = (r) => site.fires.filter((f) => roleOf(f) === r).length;
  const leg = $("map-legend");
  for (const [cls, colour, role] of [["round", "var(--model)", "train"], ["round", "var(--truth)", "test"], ["ring", "", "aside"]]) {
    const li = el("li"), i = el("i", { class: cls });
    if (colour) i.style.background = colour;
    li.append(i, `${n(role)} fires ${ROLE_TEXT[role]}`);
    leg.append(li);
  }
  leg.append(el("li", {}, "Dot area follows hectares burned"));
  return (id) => {
    for (const [fid, c] of dots) c.classList.toggle("selected", fid === id);
    const c = dots.get(id);
    if (c) map.append(c);                      // selected dot on top
  };
}

// ---- fire panel --------------------------------------------------------------
function firePanel(site, markOnMap) {
  const sel = $("fire-select"), slider = $("fire-day"), label = $("fire-day-label"), play = $("fire-play");
  for (const f of site.fires) sel.append(el("option", { value: f.id }, `${day(f.start, true)}, ${f.where} (${ha(f.area_ha)})`));
  let fire = null, timer = null;
  const stop = () => { clearInterval(timer); timer = null; play.textContent = "Play"; };
  const show = (k) => {
    slider.value = k;
    label.textContent = `${day(addDays(fire.start, k))}, day ${k + 1}`;
    drawFire($("fire-canvas"), fire, k, site.summary.pixel_m);
    [...$("fire-bars").children].forEach((b, i) => b.classList.toggle("off", i > k));
  };
  const pick = (id) => {
    stop();
    fire = site.fires.find((f) => f.id === id);
    sel.value = id;
    markOnMap(id);
    $("fire-title").textContent = `${fire.where[0].toUpperCase()}${fire.where.slice(1)}`;
    const how = fire.perimeter === "sentinel2_dnbr" ? "outlined from Sentinel-2 burn scar" : "outlined from the satellite detections alone, no clear Sentinel-2 pair";
    $("fire-facts").textContent = `${fire.province ? `${fire.province} province. ` : ""}${ha(fire.area_ha)} over ${fire.days} days from ${day(fire.start, true)}, ${how}. This fire is ${ROLE_TEXT[roleOf(fire)]}.`;
    slider.max = fire.days - 1;
    const bars = $("fire-bars"), top = Math.max(...fire.daily_ha, 1);
    bars.replaceChildren();
    fire.daily_ha.forEach((v, k) => {
      const b = el("div", { class: "bar" });
      const i = el("i");
      i.style.height = `${Math.max(1, (v / top) * 72)}%`;
      i.style.background = rgb(dayColour(k, fire.days));
      b.append(el("b", {}, fire.days > 8 ? "" : nf.format(v)), i, el("span", {}, fire.days > 8 ? `${k + 1}` : day(addDays(fire.start, k))));
      b.addEventListener("pointermove", (e) => showTip(`<b>${day(addDays(fire.start, k), true)}</b>${ha(v)} burned`, e.clientX, e.clientY));
      b.addEventListener("pointerleave", hideTip);
      bars.append(b);
    });
    show(fire.days - 1);
  };
  sel.addEventListener("change", () => pick(sel.value));
  slider.addEventListener("input", () => { stop(); show(+slider.value); });
  play.addEventListener("click", () => {
    if (timer) { stop(); return; }
    let k = +slider.value >= fire.days - 1 ? 0 : +slider.value + 1;
    show(k);
    play.textContent = "Pause";
    timer = setInterval(() => { if (k >= fire.days - 1) { stop(); return; } show(++k); }, 800);
  });
  return pick;
}

function yearBars(site) {
  const box = $("year-bars");
  box.className = "bars";
  const top = Math.max(...site.summary.by_year.map((y) => y.area_ha));
  for (const y of site.summary.by_year) {
    const b = el("div", { class: "bar", tabindex: 0 });
    const i = el("i");
    i.style.height = `${Math.max(1, (y.area_ha / top) * 74)}%`;
    b.append(el("b", {}, nf.format(y.area_ha)), i, el("span", {}, `${y.year}`));
    const tell = (e) => showTip(`<b>${y.year}</b>${y.fires} fires, ${ha(y.area_ha)}`, e.clientX ?? b.getBoundingClientRect().left, e.clientY ?? b.getBoundingClientRect().top);
    b.addEventListener("pointermove", tell);
    b.addEventListener("focus", tell);
    b.addEventListener("pointerleave", hideTip);
    b.addEventListener("blur", hideTip);
    box.append(b);
  }
}

// ---- forecast triptych ---------------------------------------------------------
const SPLIT_NAME = { test_easy: "Test-Easy", test_medium: "Test-Medium", test_hard: "Test-Hard" };
const SPLIT_TEXT = {
  test_easy: "held-out years, regions seen in training",
  test_medium: "years seen in training, held-out regions",
  test_hard: "held-out years and held-out regions",
};

function forecast(site) {
  const sel = $("day-select"), models = site.bench.filter((b) => b.kind === "model");
  for (const sp of Object.keys(SPLIT_NAME)) {
    const group = el("optgroup", { label: `${SPLIT_NAME[sp]}: ${SPLIT_TEXT[sp]}` });
    site.days.filter((d) => d.split === sp).forEach((d) => group.append(el("option", { value: d.id }, `${day(d.date, true)}, ${d.where} (grew ${ha(d.growth_ha)})`)));
    if (group.children.length) sel.append(group);
  }
  const pick = $("model-pick");
  const short = { maghreb: "Morocco, Algeria and Tunisia", finetune: "the same, then fine-tuned on Morocco", morocco: "Morocco only" };
  models.forEach((m) => {
    const lab = el("label");
    const r = el("input", { type: "radio", name: "model", value: m.id });
    r.checked = m.id === site.main_model;
    r.addEventListener("change", draw);
    lab.append(r, short[m.id] ?? m.label);
    pick.append(lab);
  });
  const images = new Map();
  const image = (d) => {
    if (!images.has(d.img)) {
      images.set(d.img, new Promise((ok) => { const im = new Image(); im.onload = () => ok(im); im.onerror = () => ok(null); im.src = `data/img/${d.img}`; }));
    }
    return images.get(d.img);
  };
  const leg = $("forecast-legend");
  const item = (cls, style, text) => { const li = el("li"), i = el("i", { class: cls }); Object.assign(i.style, style); li.append(i, text); leg.append(li); };
  item("", { background: rgb(CHAR, 0.75) }, "Burned so far");
  item("ramp", { background: `linear-gradient(90deg, ${rgb(PROB_STOPS[0], 0.55)}, ${rgb(PROB_STOPS[1])}, ${rgb(PROB_STOPS[2])})` }, "Forecast chance of burning, 10% to 100%");
  item("outline", {}, "Forecast above 50%");
  item("", { background: rgb(TRUTH) }, "Burned the next day");
  leg.append(el("li", {}, "Background: Sentinel-2 true colour"));

  async function draw() {
    const d = site.days.find((x) => x.id === sel.value) ?? site.days[0];
    const model = document.querySelector("input[name=model]:checked")?.value ?? site.main_model;
    const n = d.side, N = n * n;
    const burned = unrle(d.burned, N), growth = unrle(d.growth, N), prob = unrle(d.prob[model], N);
    const im = await image(d);
    const px = Math.max(3, Math.round(540 / n)), size = n * px;
    const base = (canvas) => {
      canvas.width = canvas.height = size;
      const ctx = canvas.getContext("2d");
      if (im) { ctx.imageSmoothingEnabled = true; ctx.drawImage(im, 0, 0, size, size); } else { ctx.fillStyle = "#cfd5c8"; ctx.fillRect(0, 0, size, size); }
      ctx.fillStyle = "rgba(247,248,244,0.18)";       // lift the image slightly so overlays read
      ctx.fillRect(0, 0, size, size);
      return ctx;
    };
    const cells = (ctx, test, style) => {
      ctx.fillStyle = style;
      for (let i = 0; i < N; i++) if (test(i)) ctx.fillRect((i % n) * px, Math.floor(i / n) * px, px, px);
    };
    const outline = (ctx, test, colour, width) => {
      ctx.strokeStyle = colour; ctx.lineWidth = width; ctx.beginPath();
      for (let i = 0; i < N; i++) {
        if (!test(i)) continue;
        const x = i % n, y = Math.floor(i / n);
        if (y === 0 || !test(i - n)) { ctx.moveTo(x * px, y * px); ctx.lineTo((x + 1) * px, y * px); }
        if (y === n - 1 || !test(i + n)) { ctx.moveTo(x * px, (y + 1) * px); ctx.lineTo((x + 1) * px, (y + 1) * px); }
        if (x === 0 || !test(i - 1)) { ctx.moveTo(x * px, y * px); ctx.lineTo(x * px, (y + 1) * px); }
        if (x === n - 1 || !test(i + 1)) { ctx.moveTo((x + 1) * px, y * px); ctx.lineTo((x + 1) * px, (y + 1) * px); }
      }
      ctx.stroke();
    };
    const scaleBar = (ctx) => {
      const km = n * site.summary.pixel_m / 1000 > 12 ? 5 : n * site.summary.pixel_m / 1000 > 5 ? 2 : 1;
      const len = (km * 1000 / site.summary.pixel_m) * px;
      ctx.fillStyle = "rgba(247,248,244,0.9)"; ctx.fillRect(8, size - 30, len + 62, 22);
      ctx.fillStyle = "#17211b"; ctx.fillRect(14, size - 18, len, 3);
      ctx.font = '600 15px "Sofia Sans Condensed", Arial, sans-serif'; ctx.fillText(`${km} km`, len + 22, size - 13);
    };

    let ctx = base($("c-before"));
    cells(ctx, (i) => burned[i], rgb(CHAR, 0.72));
    scaleBar(ctx);
    ctx = base($("c-forecast"));
    cells(ctx, (i) => burned[i], rgb(CHAR, 0.72));
    for (let lvl = 1; lvl <= 9; lvl++) cells(ctx, (i) => prob[i] === lvl && !burned[i], rgb(mix(PROB_STOPS, (lvl - 1) / 8), 0.45 + 0.05 * lvl));
    outline(ctx, (i) => prob[i] >= 5 && !burned[i], "#f7f8f4", Math.max(2, px / 2.5));
    ctx = base($("c-truth"));
    cells(ctx, (i) => burned[i], rgb(CHAR, 0.72));
    cells(ctx, (i) => growth[i], rgb(TRUTH, 0.86));
    outline(ctx, (i) => prob[i] >= 5 && !burned[i], "#f7f8f4", Math.max(4, px / 1.6));
    outline(ctx, (i) => prob[i] >= 5 && !burned[i], rgb(MODEL), Math.max(2, px / 3));

    $("cap-before").textContent = `${day(d.date, true)}: ${ha(d.burned_ha)} burned so far`;
    $("cap-forecast").textContent = `Forecast for ${day(d.next)}`;
    $("cap-truth").textContent = `${day(d.next)}: ${ha(d.growth_ha)} more burned, forecast outlined`;
    $("c-before").setAttribute("aria-label", `Area burned by ${day(d.date, true)} over a satellite image`);
    $("c-forecast").setAttribute("aria-label", `Forecast chance of burning on ${day(d.next)}`);
    $("c-truth").setAttribute("aria-label", `Area that burned on ${day(d.next)} with the forecast outlined`);

    const w = d.weather, s = d.score[model];
    const towards = ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"][Math.round(w.wind_to_deg / 45) % 8];
    const arrow = `<svg class="wind" viewBox="0 0 24 24" aria-hidden="true"><g transform="rotate(${w.wind_to_deg} 12 12)"><path d="M12 3 L18 12 H14 V21 H10 V12 H6 Z" fill="#17211b"/></g></svg>`;
    const marked = s.precision == null
      ? "The model marked nothing above 50% on this day, so it caught none of the growth."
      : `Of the area the model marked above 50%, ${pct(s.precision)} burned; it caught ${pct(s.recall)} of what burned.`;
    $("day-read").innerHTML = `${SPLIT_NAME[d.split]} (${SPLIT_TEXT[d.split]}). At midday it was up to ${w.tmax} °C with ${w.rh}% humidity and a ${w.ws} km/h wind blowing ${arrow} ${towards}. ${marked} The satellite image is ${d.s2_age === 0 ? "from the same day" : d.s2_age < 0 ? "missing" : `${d.s2_age} day${d.s2_age === 1 ? "" : "s"} old`}.`;
  }
  sel.value = (site.days.find((d) => d.split === "test_medium") ?? site.days[0]).id;   // largest day of the largest test set
  sel.addEventListener("change", draw);
  const move = (k) => { const o = [...sel.options]; sel.selectedIndex = (sel.selectedIndex + k + o.length) % o.length; draw(); };
  $("day-prev").addEventListener("click", () => move(-1));
  $("day-next").addEventListener("click", () => move(1));
  draw();
}

// ---- benchmark table --------------------------------------------------------------
function bench(site) {
  const splits = Object.keys(SPLIT_NAME), t = $("bench");
  const cols = [["ap_day", "AP per day"], ["ap", "AP, all pixels"], ["precision", "Precision"], ["recall", "Recall"]];
  const head = el("thead"), r1 = el("tr"), r2 = el("tr");
  r1.append(el("th", {}, ""));
  r2.append(el("th", {}, "Method"));
  splits.forEach((sp, i) => {
    const th = el("th", { colspan: cols.length, class: i ? "gap" : "" }, SPLIT_NAME[sp]);
    th.append(el("small", {}, `${SPLIT_TEXT[sp]}, ${site.counts[sp].samples} days`));
    r1.append(th);
    cols.forEach(([, name], j) => r2.append(el("th", { class: i && !j ? "gap" : "" }, name)));
  });
  head.append(r1, r2);
  const body = el("tbody");
  const best = (sp, k) => Math.max(...site.bench.map((b) => b.scores[sp][k][0]));
  for (const b of site.bench) {
    const tr = el("tr", { class: b.kind });
    tr.append(el("td", {}, b.label));
    splits.forEach((sp, i) => {
      const s = b.scores[sp];
      cols.forEach(([k], j) => {
        const td = el("td", { class: `${i && !j ? "gap" : ""}` }, s[k][0].toFixed(3));
        if (j < 2) {
          const top = best(sp, k);
          if (s[k][0] === top) td.classList.add("best");
          if (b.kind === "model" && b.seeds > 1) td.append(el("small", {}, ` ±${s[k][1].toFixed(3)}`));
          const bar = el("span", { class: "cell-bar" }), fill = el("i");
          fill.style.width = `${Math.min(100, (s[k][0] / Math.max(top, 1e-9)) * 100)}%`;
          bar.append(fill);
          td.append(bar);
        }
        tr.append(td);
      });
    });
    body.append(tr);
  }
  t.append(head, body);
}

function prose(site) {
  const s = site.summary, c = site.counts;
  $("lede").textContent = `A dataset and a model for next-day wildfire spread in Morocco, built from public satellite data on the recipe of DailyWildfireCAN. It follows ${s.fires} fires and ${nf.format(s.area_ha)} hectares burned between ${s.years[0]} and ${s.years[1]}, day by day.`;
  const models = site.bench.filter((b) => b.kind === "model");
  const runs = models[0]?.seeds ?? 1;
  $("scores-intro").textContent = `Each method marks where a fire will grow the next day, and the marks are compared pixel by pixel with what burned on the held-out days. AP is average precision, the area under the precision-recall curve: once for each fire-day and then averaged over days, and once with all pixels of a test set pooled. Precision and recall are read at a 50% threshold. ${runs > 1 ? `The U-Net rows are the mean of ${runs} training runs, with the spread between runs after the ± sign.` : "The U-Net rows are a single training run each."}`;
  const notes = $("score-notes");
  const share = Object.entries(s.positive_share).map(([k, v]) => `${(v * 100).toFixed(2)}% in ${SPLIT_NAME[k]}`).join(", ");
  const main = models.find((b) => b.id === site.main_model) ?? models[0];
  const rules = site.bench.filter((b) => b.kind === "baseline");
  const ahead = Object.keys(SPLIT_NAME).filter((sp) => main.scores[sp].ap_day[0] > Math.max(...rules.map((b) => b.scores[sp].ap_day[0])));
  const behind = Object.keys(SPLIT_NAME).filter((sp) => !ahead.includes(sp));
  const list = (keys) => keys.map((k) => SPLIT_NAME[k]).join(" and ");
  const verdict = !behind.length ? `On the per-day average the U-Net trained on the pooled fires is ahead of the simple rules in every test set.`
    : !ahead.length ? `On the per-day average the U-Net stays behind the one-pixel ring in every test set.`
    : `On the per-day average the U-Net trained on the pooled fires is ahead of the simple rules in ${list(ahead)}, and behind the one-pixel ring in ${list(behind)}.`;
  [
    verdict,
    `Growth is rare: the pixels that burn the next day are ${share} of each test set. Marking pixels at random would score an average precision equal to that share.`,
    `The test sets are small. Morocco gives ${s.samples_morocco} usable fire-days in nine years, against tens of thousands in Canada. With all pixels pooled, one or two large fire-days decide the score, which is why the per-day average is shown first.`,
    `Training on Morocco alone uses ${c.train.samples} fire-days. The pooled model adds ${c.train_extra.samples} from ${c.train_extra.fires} large fires in northern Algeria and Tunisia, the nearest forests of the same kind. All validation and test days are Moroccan.`,
    `The held-out years, 2024 and 2025, had small fires. The U-Net, trained mostly on large ones, expects them not to grow. On Test-Easy it marks almost nothing above 50%, so its recall there is close to zero.`,
    site.finetune && !site.finetune.improved ? `A second pass over the Moroccan fire-days alone, starting from the pooled model, did not lower the validation loss in any of ${site.finetune.runs} runs. It gives the same model, so it has no row in the table.` : null,
  ].filter(Boolean).forEach((txt) => notes.append(el("p", {}, txt)));
  const limits = $("limits");
  [
    `Burn days come from satellite overpasses about twice a day per satellite. Smoke and cloud hide detections, so a day's growth can be dated a day late.`,
    `${s.fires - s.perimeter_s2} of the ${s.fires} fires had no usable pair of Sentinel-2 images and are outlined from the 375 m detections alone, which is coarser.`,
    `Mapped area includes scrub, grassland and farmland edges, so yearly totals run above the official forest-fire statistics.`,
    `The model sees the weather of the current day, as in the Canadian benchmark, and no forecast for the next one.`,
    `This is a research benchmark. It has not been checked against field perimeters and is no basis for operational decisions.`,
  ].forEach((txt) => limits.append(el("li", {}, txt)));
}

async function main() {
  const [site, regions] = await Promise.all(["data/site.json", "data/morocco.geojson"].map((u) => fetch(u).then((r) => {
    if (!r.ok) throw new Error(`${u}: ${r.status}`);
    return r.json();
  })));
  prose(site);
  hero(site);
  let pick = () => {};
  const mark = drawMap(site, regions, (id) => pick(id));
  pick = firePanel(site, mark);
  pick(site.fires[1]?.id ?? site.fires[0].id);
  yearBars(site);
  forecast(site);
  bench(site);
}

main().catch((e) => {
  $("hero-caption").textContent = `The data could not be loaded (${e.message}). Serve the folder over HTTP and reload.`;
});
