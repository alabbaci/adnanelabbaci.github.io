/* Runs tests/gpu_check.html in headless Chromium: the GPU solver and the
 * reference solver take the same steps on the MRRpy check case (written by
 * pipeline/03_check_against_mrrpy.py) and the depths are compared.
 *   node tests/gpu_check.js [steps]
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.css': 'text/css' };
const server = createServer(async (req, res) => {
  try {
    const p = normalize(decodeURIComponent(req.url.split('?')[0]));
    const body = await readFile(join(root, p));
    res.writeHead(200, { 'content-type': types[extname(p)] || 'application/octet-stream' });
    res.end(body);
  } catch { res.writeHead(404); res.end(); }
}).listen(0);
const steps = Number(process.argv[2] || 1500);
const browser = await chromium.launch();
const page = await browser.newPage();
page.on('console', (m) => console.log('[page]', m.text()));
page.on('pageerror', (e) => console.log('[error]', e.message));
await page.goto(`http://localhost:${server.address().port}/tests/gpu_check.html`);
const r = await page.evaluate((n) => window.run(n), steps);
console.log(JSON.stringify(r, null, 1));
if (process.argv[3]) await page.locator('#c').screenshot({ path: process.argv[3] });
await browser.close();
server.close();
if (!(r.max_diff_m < 0.02)) { console.error('GPU and reference solver disagree'); process.exit(1); }
