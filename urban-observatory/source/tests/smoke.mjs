/* SPDX-FileCopyrightText: 2026 Mohamed Abdelrahman Ebrahim
   SPDX-License-Identifier: MIT */

// Browser smoke test: serves the app folder, opens it in headless Chrome and checks that the
// pages a visitor lands on come up without a script error. No dependencies: Chrome is driven
// over the DevTools protocol (node ≥ 22 has a global WebSocket).
//
//   node tests/smoke.mjs                 (CHROME=/path/to/chrome to pick the browser)
//   node tests/smoke.mjs --dir dist/observatory_site    (check the packaged site instead)
//
// Chrome: $CHROME, else Playwright's Chrome for Testing, else /Applications/Google Chrome.
// WebGL runs on the GPU (ANGLE Metal on a Mac), so the 3D checks are real renders.

import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dirArg = process.argv.indexOf("--dir");
const SITE = path.resolve(ROOT, dirArg > 0 ? process.argv[dirArg + 1] : "..");
const LIVE_TIMEOUT = 120_000;   // the simulation streams ~150k buildings before it reports live

/* ---------- static server (same rules as tools/serve.mjs) ---------- */
const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json", ".geojson": "application/geo+json", ".bin": "application/octet-stream",
  ".woff2": "font/woff2", ".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml", ".txt": "text/plain; charset=utf-8",
};
function serve() {
  const server = http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, "http://x").pathname);
    if (p.endsWith("/")) p += "index.html";
    const f = path.join(SITE, p);
    if (!f.startsWith(SITE)) { res.writeHead(404); res.end(); return; }
    if (!fs.existsSync(f) || !fs.statSync(f).isFile()) {
      // like the host's catch-all (/* /index.html 200): a page that does not exist is the app; a missing asset stays a 404
      if (/^\/(js|css|data|vendor|assets)\//.test(p)) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { "content-type": MIME[".html"] });
      fs.createReadStream(path.join(SITE, "index.html")).pipe(res);
      return;
    }
    res.writeHead(200, { "content-type": MIME[path.extname(f)] || "application/octet-stream" });
    fs.createReadStream(f).pipe(res);
  });
  return new Promise((ok) => server.listen(0, "127.0.0.1", () => ok(server)));
}

/* ---------- Chrome over CDP ---------- */
function findChrome() {
  if (process.env.CHROME) return process.env.CHROME;
  const pw = path.join(os.homedir(), "Library/Caches/ms-playwright");
  const builds = fs.existsSync(pw) ? fs.readdirSync(pw).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse() : [];
  for (const b of builds) {
    const app = path.join(pw, b, "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing");
    if (fs.existsSync(app)) return app;
  }
  const linux = ["/opt/pw-browsers/chromium", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((f) => fs.existsSync(f));
  if (linux) return linux;
  const stable = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  if (fs.existsSync(stable)) return stable;
  throw new Error("no Chrome found — set CHROME=/path/to/chrome");
}

async function launch() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "uo-smoke-"));
  const proc = spawn(findChrome(), [
    "--headless=new", ...(process.platform === "darwin" ? ["--use-angle=metal", "--enable-gpu"]
      : ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"]), "--no-first-run", "--no-default-browser-check",
    `--user-data-dir=${profile}`, "--remote-debugging-port=0", "--window-size=1440,900", "about:blank",
  ], { stdio: "ignore" });
  const portFile = path.join(profile, "DevToolsActivePort");
  for (let i = 0; i < 100 && !fs.existsSync(portFile); i += 1) await sleep(100);
  const [port, wsPath] = fs.readFileSync(portFile, "utf8").trim().split("\n");
  const ws = new WebSocket(`ws://127.0.0.1:${port}${wsPath}`);
  await new Promise((ok, fail) => { ws.onopen = ok; ws.onerror = fail; });
  let id = 0;
  const pending = new Map();
  const listeners = new Set();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) {
      const { ok, fail } = pending.get(m.id);
      pending.delete(m.id);
      m.error ? fail(new Error(m.error.message)) : ok(m.result);
    } else for (const fn of listeners) fn(m);
  };
  const send = (method, params = {}, sessionId) => new Promise((ok, fail) => {
    id += 1;
    pending.set(id, { ok, fail });
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });
  const close = () => { try { ws.close(); } catch { /* gone */ } proc.kill();
    // Chrome is still writing its profile while it quits: retry, and never fail the run over a temp folder
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 }); } catch { /* the system clears it */ }
  };
  return { send, listeners, close };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* one fresh page: navigate, evaluate, collect uncaught errors */
async function openPage(cdp, url) {
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const errors = [];
  const onEvent = (m) => {
    if (m.sessionId !== sessionId) return;
    if (m.method === "Runtime.exceptionThrown") {
      const d = m.params.exceptionDetails;
      errors.push(d.exception?.description?.split("\n")[0] || d.text);
    }
    if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") {
      errors.push(m.params.args.map((a) => a.value ?? a.description ?? "").join(" "));
    }
  };
  cdp.listeners.add(onEvent);
  await cdp.send("Runtime.enable", {}, sessionId);
  await cdp.send("Page.enable", {}, sessionId);
  await cdp.send("Page.navigate", { url }, sessionId);
  const evaluate = async (expr) => {
    const r = await cdp.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }, sessionId);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  const waitFor = async (expr, timeout = 15_000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      try { if (await evaluate(expr)) return true; } catch { /* page still loading */ }
      await sleep(250);
    }
    return false;
  };
  const close = async () => { cdp.listeners.delete(onEvent); await cdp.send("Target.closeTarget", { targetId }); };
  return { evaluate, waitFor, errors, close };
}

/* the city stage goes live — or says why not (its error state ends the wait at once) */
async function liveStage(p) {
  const done = await p.waitFor(`document.querySelector(".map-stage.is-live canvas.model-canvas, .map-stage.is-error")`, LIVE_TIMEOUT);
  if (!done) return "the stage never went live";
  if (await p.evaluate(`Boolean(document.querySelector(".map-stage.is-error"))`)) {
    return `the stage failed to load${p.errors.length ? `: ${p.errors[0]}` : ""}`;
  }
}

/* the visible words of the other script, wherever they are on the page (the language button is not a word of the page) */
const OTHER_LANGUAGE = (re) => `(() => {
  const out = [], walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n; (n = walk.nextNode());) {
    const e = n.parentElement;
    if (e.closest("script, style, .lang-toggle") || !e.checkVisibility()) continue;
    if (${re}.test(n.data)) out.push(n.data.trim());
  }
  return out;
})()`;

async function checkScene(p, selector, attribution) {
  return p.evaluate(`(() => {
    const scene = document.querySelector("${selector}");
    const credit = document.querySelector("${attribution}");
    const name = "Mohamed Abdelrahman Ebrahim";
    if (document.querySelector('meta[name="author"]')?.content !== name) return "incorrect author metadata";
    if (scene.textContent.includes(name) || scene.querySelector('.stage-credit, #maker, a[href*="linkedin.com"]')) return "author on the scene";
    if (document.body.innerText.toLowerCase().includes("linkedin.com")) return "visible LinkedIn address";
    if (!credit?.checkVisibility() || !credit.textContent.includes("OpenStreetMap") || !/Copernicus|كوبرنيكوس/.test(credit.textContent)) return "missing map attribution";
    if (credit.id === "credit" && !credit.textContent.includes("SatPM2.5")) return "missing air data attribution";
  })()`);
}

/* ---------- the checks ----------
   The pages share one browser profile, so a language choice carries over: every check that
   reads Arabic text pins ?lang=ar (the first runs before any choice exists). */
const CHECKS = [
  ["first visit opens in English on the dark theme, a choice is kept, and the facts separate catalog from city", "/#/", async (p) => {
    if (!(await p.waitFor(`document.querySelector(".fact-rail .fr-item")`))) return "the overview's facts never appeared";
    const s = await p.evaluate(`({ lang: document.documentElement.lang, dir: document.documentElement.dir, theme: document.documentElement.dataset.theme,
      facts: [...document.querySelectorAll(".fact-rail .fr-item")].map((e) => e.textContent) })`);
    if (s.lang !== "en" || s.dir !== "ltr" || s.theme !== "dark") return `opened as ${s.lang}/${s.dir}/${s.theme}`;
    if (!s.facts.some((f) => f.includes("in the catalog"))) return `no catalog fact in ${JSON.stringify(s.facts)}`;
    // the visitor picks Arabic and the light theme: the next visit, without ?lang, keeps both
    await p.evaluate(`document.querySelector('.lang-toggle button[lang="ar"]').click()`);
    await p.evaluate(`document.querySelector('[data-focus="theme"]').click()`);
    await p.evaluate("location.reload()");
    await sleep(500);
    if (!(await p.waitFor(`document.querySelector(".fact-rail .fr-item")`))) return "the page did not come back";
    const kept = await p.evaluate(`[document.documentElement.lang, document.documentElement.dir, document.documentElement.dataset.theme].join("/")`);
    await p.evaluate(`localStorage.removeItem("uo_lang"); localStorage.removeItem("uo_theme")`);
    if (kept !== "ar/rtl/light") return `the choice was not kept: ${kept}`;
  }],
  ["a ?lang=en link opens in English", "/?lang=en#/catalog", async (p) => {
    if (!(await p.waitFor(`document.documentElement.lang === "en" && document.querySelector("#view *")`))) return "not English";
    // one language per view: Arabic script only on the language button
    if (!(await p.waitFor(`document.querySelector(".ind-row")`))) return "no catalog rows";
    const other = await p.evaluate(OTHER_LANGUAGE(/[\u0600-\u06ff]/));
    if (other.length) return `Arabic in the English catalog: ${other.slice(0, 3).join(" | ")}`;
    const title = await p.evaluate("document.title");
    if (title !== "Urban Observatory") return `tab title: ${title}`;
    // an indicator with a value, one waiting for its data, and the working screens
    for (const route of ["indicator/ind_obs_air_001", "indicator/ind_obs_hsg_001", "cities", "compare", "sources",
      ...["dashboard", "program", "assign", "data", "report"].map((tab) => `city/dakhla/${tab}`)]) {
      await p.evaluate(`location.hash = "#/${route}"`);
      await sleep(400);
      const left = await p.evaluate(OTHER_LANGUAGE(/[\u0600-\u06ff]/));
      if (left.length) return `Arabic in the English #/${route}: ${left.slice(0, 3).join(" | ")}`;
    }
  }],
  ["the Arabic catalog and indicator page keep the English indicator name", "/?lang=ar#/catalog", async (p) => {
    if (!(await p.waitFor(`document.querySelector(".ind-row")`))) return "no catalog rows";
    const bare = await p.evaluate(`[...document.querySelectorAll(".ind-row")].filter((r) => !/[A-Za-z]{3}/.test(r.querySelector(".ra")?.textContent || "")).length`);
    if (bare) return `${bare} rows without the English name`;
    await p.evaluate(`location.hash = "#/indicator/ind_obs_air_001"`);
    if (!(await p.waitFor(`document.querySelector(".det-alt")?.textContent === "Annual PM2.5 average"`))) return "no English name on the indicator page";
  }],
  ["the license opens as text at its public address, past the host's catch-all", "/?lang=en#/sources/VAR_PM25_ANNUAL", async (p) => {
    if (!(await p.waitFor(`document.querySelector("[data-src=VAR_PM25_ANNUAL].is-target")`))) return "the Sources page did not open at the value";
    const page = await p.evaluate(`document.querySelector(".src-screen").textContent`);
    for (const s of ["SatPM2.5", "CNNPM25", "HCP", "CC BY 4.0", "Not recorded", "Computed", "Published", "MIT"]) if (!page.includes(s)) return `the Sources page does not say ${s}`;
    for (const [file, line] of [["LICENSE.txt", "MIT License"], ["THIRD-PARTY-NOTICES.txt", "Third-party notices"], ["data/SOURCES.txt", "CNNPM25"]]) {
      const r = await p.evaluate(`fetch("${file}").then(async (r) => ({ type: r.headers.get("content-type"), text: await r.text() }))`);
      if (!/^text\/plain/.test(r.type) || !r.text.includes(line)) return `${file} is not readable text (${r.type})`;
    }
  }],
  ...["en", "ar"].flatMap((lang) => [
    [`the author link stays in the footer, off the home, map and presentation scenes (${lang})`, `/?lang=${lang}#/`, async (p) => {
      if (!(await p.waitFor('document.querySelector(".story-stage .map-stage")'))) return "no home scene";
      const footer = await p.evaluate(`(() => {
        const a = document.querySelector(".footer-base a.creator-link.ext");
        return a?.checkVisibility() && a.href === "https://www.linkedin.com/in/mohamedgis/" && a.textContent.trim();
      })()`);
      const expected = lang === "en" ? "Built by Mohamed Abdelrahman Ebrahim" : "صُمم وطُوّر بواسطة Mohamed Abdelrahman Ebrahim";
      if (footer !== expected) return `unexpected author link in footer: ${footer}`;
      for (const [hash, selector, attribution] of [
        ["#/", ".story-stage .map-stage", ".stage-osm"],
        ["#/city/dakhla/map", ".map-stage:not(.is-present)", ".map-foot"],
        ["#/present/dakhla", ".present .map-stage", ".stage-osm"],
      ]) {
        await p.evaluate(`location.hash = "${hash}"`);
        if (!(await p.waitFor(`document.querySelector("${selector}")`))) return `no scene on ${hash}`;
        const issue = await checkScene(p, selector, attribution);
        if (issue) return `${hash}: ${issue}`;
      }
    }],
    [`the air story keeps its data credit without an author overlay (${lang})`, `/stories/air/?lang=${lang}&t=5`, async (p) => {
      if (!(await p.waitFor('document.querySelector("#loading.done")', LIVE_TIMEOUT))) return "air story failed to load";
      return checkScene(p, "body", "#credit");
    }],
  ]),
  ...[
    ["en", "The Observatory's own formula, not an official method", "Official UN methodology", "Dakhla", "It also covers the Observatory's own indicators, the ones whose codes begin with OBS-, with their names, definitions and formulas", "A proxy measure, not the official method", "Official methodology", "An independent project · more experiments at GeoVya Lab"],
    ["ar", "معادلة المرصد، وليست منهجية رسمية", "منهجية رسمية (الأمم المتحدة)", "الداخلة", "بأسمائها وتعريفاتها ومعادلاتها", "قياس بديل، وليس المنهجية الرسمية", "المنهجية الرسمية", "مشروع مستقل · تجارب أخرى في GeoVya Lab"],
  ].map(([lang, own, un, cityWord, covers, proxy, link, lab]) => [`the Observatory's own formulas say so, on the indicator page, in the report and under the license (${lang})`, `/?lang=${lang}#/indicator/ind_obs_trn_001`, async (p) => {
    const read = async (route, sel) => {
      await p.evaluate(`location.hash = "#/${route}"`);
      return (await p.waitFor(`location.hash === "#/${route}" && document.querySelector("${sel}")`)) ? p.evaluate(`document.querySelector("${sel}").textContent`) : "";
    };
    const transit = await read("indicator/ind_obs_trn_001", ".det-screen");
    if (!transit.includes(own) || !transit.includes("SDG 11.2.1") || transit.includes(un)) return "the transit indicator does not say whose method it is";
    if (!(await read("indicator/OKB_SDG_11_02_01", ".det-profile")).includes(un)) return "a UN indicator lost its official method";
    for (const id of ["OKB_UMF_WATER_QUALITY_01", "OKB_UMF_RENEWABLE_ENERGY_01"]) {
      const card = await read(`indicator/${id}`, ".det-profile");
      if (!card.includes(proxy) || card.replace(proxy, "").includes(link) || card.includes(un)) return `${id} reads as the official method`;
    }
    for (const id of ["OKB_SDG_INDEX_3_4_2", "OKB_SDG_INDEX_1_5_2", "OKB_SDG_11_05_02"]) {
      const card = await read(`indicator/${id}`, ".det-profile");
      if (!card.includes(proxy) || card.includes(un)) return `${id} reads as the official method`;
    }
    const report = await read("city/dakhla/report", ".report-sheet .rp-list");
    if (!report.includes(own) || !report.includes("SDG 11.2.1") || report.includes(un)) return "the report does not say whose formulas it uses";
    if (await p.evaluate(`document.querySelectorAll(".rp-near").length`) !== 7) return "the report does not list the seven close UN indicators";
    if (!(await p.evaluate(`document.querySelector(".rp-near").textContent`)).includes(cityWord)) return "Dakhla's report does not say what its own figures count";
    const sandbox = await read("city/demo_city/report", ".report-sheet .rp-near");
    if (!sandbox || sandbox.includes(cityWord)) return "another city's report describes Dakhla's figures";
    const lic = await read("sources", "[data-src=license]");
    if ((lic.match(/OBS-[A-Z]{3}-00[12]/g) || []).length !== 10 || !lic.includes(covers)) return "the license does not name the ten own indicators";
    const line = await p.evaluate(`document.querySelector(".lab-line")?.textContent.replace(/\\s+/g, " ").trim()`);
    if (line !== lab) return `the GeoVya Lab line reads: ${line}`;
  }]),
  ...[
    ["en", "Some of the operational indicators already run on real city data", "10operational", "Sources"],
    ["ar", "بعض المؤشرات التشغيلية يعمل الآن على بيانات مدينة فعلية", "10تشغيلية", "المصادر"],
  ].map(([lang, sub, count, heading]) => [`the catalog does not promise data for every operational indicator, and the footer heading fits its links (${lang})`, `/?lang=${lang}#/catalog`, async (p) => {
    if (!(await p.waitFor(`document.querySelector(".cat-screen")`))) return "no catalog";
    const head = (await p.evaluate(`document.querySelector(".cat-screen").textContent`)).replace(/\s+/g, " ");
    if (!head.includes(sub) || !head.replace(/ /g, "").includes(count)) return `the catalog head reads: ${head.slice(0, 400)}`;
    await p.evaluate(`location.hash = "#/"`);
    if (!(await p.waitFor(`document.querySelectorAll(".footer-col h4").length === 2`))) return "no footer";
    const title = await p.evaluate(`document.querySelectorAll(".footer-col h4")[1].textContent`);
    if (title !== heading) return `the footer heading reads: ${title}`;
  }]),
  ["a value says whether it is published, and a PM2.5 change that it is smaller than the model error", "/?lang=ar#/city/dakhla/dashboard?sub=results", async (p) => {
    if (!(await p.waitFor(`document.querySelector(".res-card .origin")`))) return "no published/computed label";
    const air = await p.evaluate(`document.querySelector('.res-card[href="#/indicator/ind_obs_air_001"]')?.textContent || ""`);
    if (!air.includes("محسوبة")) return `PM2.5 is not marked as computed: ${air}`;
    if (!air.includes("فرق أصغر من خطأ النموذج")) return `no note beside the PM2.5 change: ${air}`;
  }],
  ["the report says what is computed, numbers its notes on comparing years, and lists its sources", "/?lang=en#/city/dakhla/report?period=2023", async (p) => {
    if (!(await p.waitFor(`document.querySelector(".report-sheet .rp-foot")`))) return "the report never appeared";
    const s = await p.evaluate(`({ notes: document.querySelectorAll(".rp-notes li").length, refs: document.querySelectorAll(".rp-ref").length,
      text: document.querySelector(".report-sheet").textContent })`);
    if (s.notes !== 3 || s.refs < 3) return `2023 needs the census, park and PM2.5 notes: ${s.notes} notes, ${s.refs} marks`;
    for (const x of ["Computed", "CNNPM25", "ODbL", "CC BY 4.0", "?lang=en#/sources"]) if (!s.text.includes(x)) return `the report does not say ${x}`;
  }],
  ["the simulation comes up live and its headline skips small-population districts", "/?lang=ar#/city/dakhla/map?view=twin&ind=ind_obs_grn_001", async (p) => {
    const live = await liveStage(p);
    if (live) return live;
    const line = await p.evaluate(`document.querySelector(".mh-line")?.textContent || ""`);
    if (!line) return "no headline";
    if (line.includes("المنتزه")) return `headline names a small-population district: ${line}`;
  }],
  ["a lost WebGL context shows the reload card", "/#/city/dakhla/map?view=twin", async (p) => {
    const live = await liveStage(p);
    if (live) return live;
    await p.evaluate(`[...document.querySelectorAll("canvas.model-canvas")].forEach((c) =>
      (c.getContext("webgl2") || c.getContext("webgl"))?.getExtension("WEBGL_lose_context")?.loseContext())`);
    if (!(await p.waitFor(`document.querySelector(".gl-lost button")`, 5_000))) return "no card after the context was lost";
    return { allow: /CONTEXT_LOST|context lost/i };   // three.js reports the loss itself
  }],
  ["an indicator page lists real cities only", "/?lang=ar#/indicator/ind_obs_grn_001", async (p) => {
    if (!(await p.waitFor(`document.querySelector(".det-cities")`))) return "no In cities section";
    const text = await p.evaluate(`document.querySelector(".det-cities").textContent`);
    if (!text.includes("الداخلة")) return "Dakhla missing";
    if (text.includes("التجريبية")) return "the sandbox city is listed";
  }],
  ["an unknown indicator says so", "/?lang=ar#/indicator/ind_does_not_exist", async (p) => {
    if (!(await p.waitFor(`document.querySelector(".det-screen")?.textContent.includes("المؤشر غير موجود")`))) return "no not-found message";
  }],
];

// --part 2/4 runs every fourth check from the second: the parts can run side by side
const partArg = process.argv.indexOf("--part");
const [part, parts] = partArg > 0 ? process.argv[partArg + 1].split("/").map(Number) : [1, 1];
const RUN = CHECKS.filter((_, i) => i % parts === part - 1);

const server = await serve();
const base = `http://127.0.0.1:${server.address().port}`;
const cdp = await launch();
let failed = 0;
console.log(`smoke: ${path.relative(ROOT, SITE) || "."} at ${base}`);
try {
  for (const [name, route, check] of RUN) {
    const t0 = Date.now();
    const page = await openPage(cdp, base + route);
    let problem;
    try {
      problem = await check(page);
    } catch (e) {
      problem = e.message;
    }
    const allow = problem?.allow;
    if (allow) problem = undefined;
    const errors = page.errors.filter((e) => !(allow && allow.test(e)));
    if (!problem && errors.length) problem = `script errors: ${errors.slice(0, 3).join(" | ")}`;
    await page.close();
    const secs = ((Date.now() - t0) / 1000).toFixed(1);
    if (problem) { failed += 1; console.log(`  ✗ ${name} (${secs}s) — ${problem}`); }
    else console.log(`  ✓ ${name} (${secs}s)`);
  }
} finally {
  cdp.close();
  server.close();
}
console.log(failed ? `${failed} of ${RUN.length} failed` : `all ${RUN.length} passed`);
process.exit(failed ? 1 : 0);
