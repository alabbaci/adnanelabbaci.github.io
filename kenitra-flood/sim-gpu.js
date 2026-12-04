/* Kenitra flood simulator: the flow solver on the GPU (WebGL2).
 *
 * The same scheme as FloodCPU in sim-core.js, one fragment per cell:
 *   pass 1  face fluxes                       -> qRaw  (qE, qS)
 *   pass 2  no cell gives more than it holds  -> q     (qE, qS)
 *   pass 3  depth, sources, sea level, records -> state (h, hMax, vMax, tWet)
 * Texture row 0 is the north row of the grid.
 */

import { G, KIND, FLAG_OUT, FLAG_IN, DEFAULTS, WET, DEEP } from './sim-core.js';

const VERT = `#version 300 es
in vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }`;

const HEAD = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D uState;    // h, hMax, vMax, tWet
uniform sampler2D uStatic;   // z, n, code, buildings
uniform ivec2 uSize;
uniform float uDt, uDx, uHDry, uRootSlope;
const float G = ${G};
int codeAt(ivec2 p) { return int(texelFetch(uStatic, p, 0).b + 0.5); }
float edgeOut(ivec2 p, float h, vec4 st) {      // normal-depth outflow of an open edge cell
  if ((int(st.b + 0.5) & ${FLAG_OUT}) == 0 || h <= uHDry) return 0.0;
  return pow(h, 5.0 / 3.0) * uRootSlope / st.g;
}
`;

const FLUX = HEAD + `
uniform sampler2D uQ;
uniform float uFrMax, uFrHmin;
out vec4 o;
float face(vec4 sa, vec4 sb, float ha, float hb, float q0) {
  if ((int(sa.b + 0.5) & 7) == ${KIND.SEA} && (int(sb.b + 0.5) & 7) == ${KIND.SEA}) return 0.0;
  float ea = sa.r + ha, eb = sb.r + hb;
  float hf = max(ea, eb) - max(sa.r, sb.r);
  if (hf <= uHDry) return 0.0;
  float nf = 0.5 * (sa.g + sb.g);
  float q = (q0 - G * hf * uDt * (eb - ea) / uDx) / (1.0 + G * uDt * nf * nf * abs(q0) / pow(hf, 7.0 / 3.0));
  if (hf >= uFrHmin) { float qm = uFrMax * hf * sqrt(G * hf); q = clamp(q, -qm, qm); }
  return q;
}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 s = texelFetch(uStatic, p, 0);
  float h = texelFetch(uState, p, 0).r;
  vec2 q0 = texelFetch(uQ, p, 0).rg;
  float qe = 0.0, qs = 0.0;
  if (p.x < uSize.x - 1) { ivec2 e = p + ivec2(1, 0); qe = face(s, texelFetch(uStatic, e, 0), h, texelFetch(uState, e, 0).r, q0.r); }
  if (p.y < uSize.y - 1) { ivec2 e = p + ivec2(0, 1); qs = face(s, texelFetch(uStatic, e, 0), h, texelFetch(uState, e, 0).r, q0.g); }
  o = vec4(qe, qs, 0.0, 0.0);
}`;

const SHARE = `
uniform sampler2D uQraw;
float share(ivec2 p) {       // fraction of its outgoing flux a cell can give
  vec2 q = texelFetch(uQraw, p, 0).rg;
  float qw = p.x > 0 ? texelFetch(uQraw, p - ivec2(1, 0), 0).r : 0.0;
  float qn = p.y > 0 ? texelFetch(uQraw, p - ivec2(0, 1), 0).g : 0.0;
  float h = texelFetch(uState, p, 0).r;
  float outv = (max(q.r, 0.0) + max(-qw, 0.0) + max(q.g, 0.0) + max(-qn, 0.0)
                + edgeOut(p, h, texelFetch(uStatic, p, 0))) * uDt * uDx;
  float vol = h * uDx * uDx;
  return outv > vol ? vol / outv : 1.0;
}`;

const LIMIT = HEAD + SHARE + `
out vec4 o;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec2 q = texelFetch(uQraw, p, 0).rg;
  if (q.r > 0.0) q.r *= share(p); else if (q.r < 0.0) q.r *= share(p + ivec2(1, 0));
  if (q.g > 0.0) q.g *= share(p); else if (q.g < 0.0) q.g *= share(p + ivec2(0, 1));
  o = vec4(q, 0.0, 0.0);
}`;

const UPDATE = HEAD + SHARE + `
uniform sampler2D uQ;
uniform float uInflow, uRain, uSea, uTime;
out vec4 o;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 s = texelFetch(uStatic, p, 0);
  vec4 st = texelFetch(uState, p, 0);
  int code = int(s.b + 0.5);
  vec2 q = texelFetch(uQ, p, 0).rg;
  float qw = p.x > 0 ? texelFetch(uQ, p - ivec2(1, 0), 0).r : 0.0;
  float qn = p.y > 0 ? texelFetch(uQ, p - ivec2(0, 1), 0).g : 0.0;
  float qo = 0.0;
  if ((code & ${FLAG_OUT}) != 0) qo = edgeOut(p, st.r, s) * share(p);
  float h = max(st.r + uDt / uDx * (qw - q.r + qn - q.g - qo), 0.0);
  float hMax = st.g, vMax = st.b, tWet = st.a;
  if ((code & 7) == ${KIND.SEA}) {
    h = max(0.0, uSea - s.r);
  } else {
    if (h >= ${WET.toFixed(2)}) {
      vec2 u = 0.5 * vec2(qw + q.r, qn + q.g);
      vMax = max(vMax, length(u) / h);
      if (tWet < 0.0) tWet = uTime;
    }
    if ((code & ${FLAG_IN}) != 0) h += uInflow;
    h += uRain;
    hMax = max(hMax, h);
  }
  o = vec4(h, hMax, vMax, tWet);
}`;

/* Block sums for the summary: each output texel covers uBlock x uBlock cells. */
const STATS = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D uState, uStatic;
uniform ivec2 uSize;
uniform int uBlock;
layout(location = 0) out vec4 o0;   // flooded cells, flooded depth sum, deepest (not sea), buildings reached
layout(location = 1) out vec4 o1;   // ever flooded cells, depth sum of all water outside the sea, deepest flood on land, high hazard cells
void main() {
  ivec2 b = ivec2(gl_FragCoord.xy) * uBlock;
  float wet = 0.0, vol = 0.0, top = 0.0, bld = 0.0, ever = 0.0, all = 0.0, deep = 0.0, high = 0.0;
  for (int j = 0; j < uBlock; j++) for (int i = 0; i < uBlock; i++) {
    ivec2 p = b + ivec2(i, j);
    if (p.x >= uSize.x || p.y >= uSize.y) continue;
    vec4 s = texelFetch(uStatic, p, 0);
    vec4 st = texelFetch(uState, p, 0);
    int kind = int(s.b + 0.5) & 7;
    if (kind == ${KIND.SEA}) continue;
    all += st.r;
    top = max(top, st.r);
    if (kind != ${KIND.LAND}) continue;
    if (st.r >= ${WET.toFixed(2)}) { wet += 1.0; vol += st.r; deep = max(deep, st.r); }
    if (st.r >= ${DEEP.toFixed(2)}) bld += s.a;
    if (st.g >= ${WET.toFixed(2)}) ever += 1.0;
    if (st.g >= 1.0 || st.b >= 1.0) high += 1.0;
  }
  o0 = vec4(wet, vol, top, bld);
  o1 = vec4(ever, all, deep, high);
}`;

/* The picture: canvas row 0 (top) is the north row. */
const RENDER = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D uState, uStatic, uQ;
uniform ivec2 uSize;
uniform vec2 uCanvas;
uniform int uMode;            // 0 depth, 1 deepest so far, 2 hazard, 3 speed, 4 time of arrival
uniform float uTerrain;       // opacity of the terrain picture under the water
uniform float uDx, uTime, uWaterAlpha;
uniform vec3 uRamp[6];
out vec4 o;
vec3 ramp(float x) {
  x = clamp(x, 0.0, 1.0) * 5.0;
  int i = int(min(floor(x), 4.0));
  return mix(uRamp[i], uRamp[i + 1], x - float(i));
}
float surf(ivec2 p) {         // ground, or the water surface it starts with
  p = clamp(p, ivec2(0), uSize - 1);
  vec4 s = texelFetch(uStatic, p, 0);
  return (int(s.b + 0.5) & 7) == ${KIND.SEA} ? 0.0 : s.r;
}
vec3 terrain(ivec2 p, float z, int kind) {
  if (kind == ${KIND.SEA}) return vec3(0.050, 0.078, 0.125);
  float dzx = (surf(p + ivec2(1, 0)) - surf(p - ivec2(1, 0))) / (2.0 * uDx);
  float dzy = (surf(p - ivec2(0, 1)) - surf(p + ivec2(0, 1))) / (2.0 * uDx);   // north is -y
  vec3 nrm = normalize(vec3(-dzx * 6.0, -dzy * 6.0, 1.0));
  float sh = clamp(dot(nrm, normalize(vec3(-0.6, 0.6, 0.55))), 0.0, 1.0);
  float t = clamp(z / 60.0, 0.0, 1.0);
  vec3 low = vec3(0.105, 0.135, 0.130), mid = vec3(0.230, 0.245, 0.205), hi = vec3(0.420, 0.395, 0.330);
  vec3 c = t < 0.2 ? mix(low, mid, t / 0.2) : mix(mid, hi, (t - 0.2) / 0.8);
  return c * (0.45 + 0.95 * sh);
}
void main() {
  vec2 uv = gl_FragCoord.xy / uCanvas;
  ivec2 p = ivec2(uv.x * float(uSize.x), (1.0 - uv.y) * float(uSize.y));
  p = clamp(p, ivec2(0), uSize - 1);
  vec4 s = texelFetch(uStatic, p, 0);
  vec4 st = texelFetch(uState, p, 0);
  int kind = int(s.b + 0.5) & 7;
  vec4 base = vec4(terrain(p, s.r, kind), 1.0) * uTerrain;
  vec2 q = texelFetch(uQ, p, 0).rg;
  float qw = p.x > 0 ? texelFetch(uQ, p - ivec2(1, 0), 0).r : 0.0;
  float qn = p.y > 0 ? texelFetch(uQ, p - ivec2(0, 1), 0).g : 0.0;
  float speed = st.r > 0.02 ? length(0.5 * vec2(qw + q.r, qn + q.g)) / st.r : 0.0;
  vec4 w = vec4(0.0);
  if (kind == ${KIND.SEA}) {
    w = vec4(0.070, 0.110, 0.180, 1.0) * 0.55;
  } else if (kind != ${KIND.LAND} && uMode != 3) {
    // the river, canals and merjas as they stand before the flood
    float d = uMode == 1 ? st.g : st.r;
    w = vec4(mix(vec3(0.16, 0.30, 0.46), vec3(0.09, 0.19, 0.33), clamp(d / 8.0, 0.0, 1.0)), 1.0) * 0.92;
  } else {
    float d = st.r, a = 0.0; vec3 c = vec3(0.0);
    if (uMode == 0) { if (d >= 0.03) { c = ramp(sqrt(d / 4.0)); a = smoothstep(0.03, 0.12, d); } }
    else if (uMode == 1) { d = st.g; if (d >= 0.03) { c = ramp(sqrt(d / 4.0)); a = smoothstep(0.03, 0.12, d); } }
    else if (uMode == 2) {
      if (d >= ${WET.toFixed(2)}) {
        a = 1.0;
        c = (d >= 1.0 || speed >= 1.0) ? vec3(0.878, 0.243, 0.357)
          : (d >= 0.5 || speed >= 0.5) ? vec3(0.949, 0.722, 0.231) : vec3(0.290, 0.741, 0.612);
      }
    }
    else if (uMode == 3) { if (d >= 0.05) { c = ramp(speed / 2.5); a = 1.0; } }
    else { if (st.a >= 0.0 && st.g >= ${WET.toFixed(2)}) { c = ramp(1.0 - clamp(st.a / max(uTime, 1.0), 0.0, 1.0)); a = 1.0; } }
    w = vec4(c, 1.0) * a * uWaterAlpha;
  }
  o = w + base * (1.0 - w.a);
}`;

function compile(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh) + '\n' + src);
  return sh;
}

function program(gl, frag) {
  const pr = gl.createProgram();
  gl.attachShader(pr, compile(gl, gl.VERTEX_SHADER, VERT));
  gl.attachShader(pr, compile(gl, gl.FRAGMENT_SHADER, frag));
  gl.bindAttribLocation(pr, 0, 'aPos');
  gl.linkProgram(pr);
  if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(pr));
  const u = {};
  const n = gl.getProgramParameter(pr, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) {
    const name = gl.getActiveUniform(pr, i).name.replace(/\[0\]$/, '');
    u[name] = gl.getUniformLocation(pr, name);
  }
  return { pr, u };
}

export const STATS_DIM = 16;   // the summary is read back as blocks of (factor-dependent) cells

export class FloodGPU {
  /** True when this browser can run the solver (WebGL2 with float render targets). */
  static supported() {
    try {
      const gl = document.createElement('canvas').getContext('webgl2');
      return !!(gl && gl.getExtension('EXT_color_buffer_float'));
    } catch { return false; }
  }

  constructor(canvas, { nx, ny, dx, z, n, code, h0, bld, params = {} }) {
    Object.assign(this, DEFAULTS, params);
    this.kindName = 'gpu';
    this.nx = nx; this.ny = ny; this.dx = dx; this.N = nx * ny;
    this.canvas = canvas;
    canvas.width = nx; canvas.height = ny;
    const gl = (this.gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, preserveDrawingBuffer: true, depth: false, stencil: false }));
    if (!gl || !gl.getExtension('EXT_color_buffer_float')) throw new Error('WebGL2 float render targets are not available');
    if (Math.max(nx, ny) > gl.getParameter(gl.MAX_TEXTURE_SIZE)) throw new Error('grid larger than the largest texture');
    gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    this.P = { flux: program(gl, FLUX), limit: program(gl, LIMIT), update: program(gl, UPDATE), stats: program(gl, STATS), render: program(gl, RENDER) };

    const stat = new Float32Array(this.N * 4);
    this.inflowCells = 0;
    for (let i = 0; i < this.N; i++) {
      stat[4 * i] = z[i]; stat[4 * i + 1] = n[i]; stat[4 * i + 2] = code[i]; stat[4 * i + 3] = bld ? bld[i] : 0;
      if (code[i] & FLAG_IN) this.inflowCells++;
    }
    this.code = code;
    this.tStatic = this._tex(gl.RGBA32F, gl.RGBA, nx, ny, stat);
    this.tState = [this._tex(gl.RGBA32F, gl.RGBA, nx, ny, null), this._tex(gl.RGBA32F, gl.RGBA, nx, ny, null)];
    this.tQ = this._tex(gl.RG32F, gl.RG, nx, ny, null);
    this.tQraw = this._tex(gl.RG32F, gl.RG, nx, ny, null);
    this.fState = this.tState.map((t) => this._fbo([t]));
    this.fQ = this._fbo([this.tQ]);
    this.fQraw = this._fbo([this.tQraw]);

    this.block = Math.max(1, Math.round(STATS_DIM * 15 / dx));      // 16 cells at 15 m, 8 at 30 m, 4 at 60 m
    this.sx = Math.ceil(nx / this.block); this.sy = Math.ceil(ny / this.block);
    this.tStats = [this._tex(gl.RGBA32F, gl.RGBA, this.sx, this.sy, null), this._tex(gl.RGBA32F, gl.RGBA, this.sx, this.sy, null)];
    this.fStats = this._fbo(this.tStats);
    this.statBuf = [new Float32Array(this.sx * this.sy * 4), new Float32Array(this.sx * this.sy * 4)];
    this.px = new Float32Array(4);
    this.cur = 0;
    this.view = { mode: 0, terrain: 0, waterAlpha: 0.86, ramp: null };
    this.reset(h0);
  }

  _tex(internal, format, w, h, data) {
    const gl = this.gl, t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, gl.FLOAT, data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  _fbo(texs) {
    const gl = this.gl, f = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    texs.forEach((t, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0));
    gl.drawBuffers(texs.map((_, i) => gl.COLOR_ATTACHMENT0 + i));
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('float framebuffer incomplete');
    return f;
  }

  /** Start again from depth h0 (or dry). */
  reset(h0) {
    const gl = this.gl, s = new Float32Array(this.N * 4);
    let top = 0;
    for (let i = 0; i < this.N; i++) {
      const h = h0 ? h0[i] : 0;
      s[4 * i] = h; s[4 * i + 1] = h; s[4 * i + 3] = -1;
      if ((this.code[i] & 7) !== KIND.SEA && h > top) top = h;
    }
    gl.bindTexture(gl.TEXTURE_2D, this.tState[0]);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, this.nx, this.ny, gl.RGBA, gl.FLOAT, s);
    const zero = new Float32Array(this.N * 2);
    for (const t of [this.tQ, this.tQraw]) { gl.bindTexture(gl.TEXTURE_2D, t); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, this.nx, this.ny, gl.RG, gl.FLOAT, zero); }
    this.cur = 0; this.t = 0; this.steps = 0; this.vIn = 0; this.hTop = top; this.dtLast = 0;
  }

  /** Largest stable step for the deepest water last measured (with room for it to rise). */
  timeStep() {
    const h = this.hTop * 1.08 + 0.3;
    return Math.min(this.dtMax, (this.alpha * this.dx) / Math.sqrt(G * h));
  }

  _use(p, fbo, w, h) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.viewport(0, 0, w, h);
    gl.useProgram(p.pr);
    gl.bindVertexArray(this.vao);
    this._unit = 0;
    if (p.u.uSize) gl.uniform2i(p.u.uSize, this.nx, this.ny);
    if (p.u.uDx) gl.uniform1f(p.u.uDx, this.dx);
    if (p.u.uHDry) gl.uniform1f(p.u.uHDry, this.hDry);
    if (p.u.uRootSlope) gl.uniform1f(p.u.uRootSlope, Math.sqrt(this.outSlope));
  }

  _bind(p, name, tex) {
    const gl = this.gl;
    if (!p.u[name]) return;
    gl.activeTexture(gl.TEXTURE0 + this._unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(p.u[name], this._unit++);
  }

  /** One step.  force: {q: inflow [m³/s], sea: level [m], rain: [m/s]}. */
  step(dt, force) {
    const gl = this.gl, P = this.P, { nx, ny } = this;
    const state = this.tState[this.cur];

    this._use(P.flux, this.fQraw, nx, ny);
    this._bind(P.flux, 'uState', state); this._bind(P.flux, 'uStatic', this.tStatic); this._bind(P.flux, 'uQ', this.tQ);
    gl.uniform1f(P.flux.u.uDt, dt); gl.uniform1f(P.flux.u.uFrMax, this.frMax); gl.uniform1f(P.flux.u.uFrHmin, this.frHmin);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    this._use(P.limit, this.fQ, nx, ny);
    this._bind(P.limit, 'uState', state); this._bind(P.limit, 'uStatic', this.tStatic); this._bind(P.limit, 'uQraw', this.tQraw);
    gl.uniform1f(P.limit.u.uDt, dt);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    this._use(P.update, this.fState[1 - this.cur], nx, ny);
    this._bind(P.update, 'uState', state); this._bind(P.update, 'uStatic', this.tStatic);
    this._bind(P.update, 'uQ', this.tQ); this._bind(P.update, 'uQraw', this.tQraw);
    const add = force.q > 0 && this.inflowCells ? (force.q * dt) / (this.inflowCells * this.dx * this.dx) : 0;
    gl.uniform1f(P.update.u.uDt, dt);
    gl.uniform1f(P.update.u.uInflow, add);
    gl.uniform1f(P.update.u.uRain, force.rain > 0 ? force.rain * dt : 0);
    gl.uniform1f(P.update.u.uSea, force.sea);
    gl.uniform1f(P.update.u.uTime, this.t + dt);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    this.cur = 1 - this.cur;
    this.t += dt; this.steps++; this.dtLast = dt;
    if (force.q > 0) this.vIn += force.q * dt;
  }

  /** Take up to maxSteps steps toward tEnd with the current time step. */
  advance(tEnd, forceAt, maxSteps = Infinity) {
    let n = 0;
    const dt0 = this.timeStep();
    while (this.t < tEnd - 1e-6 && n < maxSteps) {
      const dt = Math.min(dt0, tEnd - this.t);
      this.step(dt, forceAt(this.t + 0.5 * dt));
      n++;
    }
    return n;
  }

  /** Read the summary back (one small read; this also waits for the GPU). */
  stats() {
    const gl = this.gl, P = this.P;
    this._use(P.stats, this.fStats, this.sx, this.sy);
    this._bind(P.stats, 'uState', this.tState[this.cur]); this._bind(P.stats, 'uStatic', this.tStatic);
    gl.uniform1i(P.stats.u.uBlock, this.block);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    for (let k = 0; k < 2; k++) {
      gl.readBuffer(gl.COLOR_ATTACHMENT0 + k);
      gl.readPixels(0, 0, this.sx, this.sy, gl.RGBA, gl.FLOAT, this.statBuf[k]);
    }
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    const a = this.statBuf[0], b = this.statBuf[1];
    let wet = 0, vol = 0, top = 0, bld = 0, ever = 0, all = 0, deep = 0, high = 0;
    for (let i = 0; i < a.length; i += 4) {
      wet += a[i]; vol += a[i + 1]; if (a[i + 2] > top) top = a[i + 2]; bld += a[i + 3];
      ever += b[i]; all += b[i + 1]; if (b[i + 2] > deep) deep = b[i + 2]; high += b[i + 3];
    }
    const cell = this.dx * this.dx;
    this.hTop = top;
    return { area: wet * cell, volume: vol * cell, buildings: Math.round(bld), everArea: ever * cell,
             stored: all * cell, deepest: deep, hTop: top, highArea: high * cell };
  }

  /** State of one cell: {h, hMax, vMax, tWet}. */
  probe(i) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fState[this.cur]);
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    gl.readPixels(i % this.nx, Math.floor(i / this.nx), 1, 1, gl.RGBA, gl.FLOAT, this.px);
    return { h: this.px[0], hMax: this.px[1], vMax: this.px[2], tWet: this.px[3] };
  }

  /** Flow [m³/s] crossing the south side of row r between columns c0 and c1 (positive toward the south). */
  flowSouth(r, c0, c1) {
    const gl = this.gl, n = c1 - c0 + 1, out = new Float32Array(n * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fQ);
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    gl.readPixels(c0, r, n, 1, gl.RGBA, gl.FLOAT, out);
    let q = 0;
    for (let k = 0; k < n; k++) q += out[4 * k + 1];
    return q * this.dx;
  }

  /** The whole state as Float32 (h, hMax, vMax, tWet per cell).  Slow: for tests and exports. */
  readState() {
    const gl = this.gl, out = new Float32Array(this.N * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fState[this.cur]);
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    gl.readPixels(0, 0, this.nx, this.ny, gl.RGBA, gl.FLOAT, out);
    return out;
  }

  /** Draw the current picture on the canvas. */
  render() {
    const gl = this.gl, P = this.P.render, v = this.view;
    this._use(P, null, this.canvas.width, this.canvas.height);
    this._bind(P, 'uState', this.tState[this.cur]); this._bind(P, 'uStatic', this.tStatic); this._bind(P, 'uQ', this.tQ);
    gl.uniform2f(P.u.uCanvas, this.canvas.width, this.canvas.height);
    gl.uniform1i(P.u.uMode, v.mode);
    gl.uniform1f(P.u.uTerrain, v.terrain);
    gl.uniform1f(P.u.uWaterAlpha, v.waterAlpha);
    gl.uniform1f(P.u.uTime, this.t);
    if (v.ramp) gl.uniform3fv(P.u.uRamp, v.ramp);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  dispose() {
    const gl = this.gl;
    [this.tStatic, ...this.tState, this.tQ, this.tQraw, ...this.tStats].forEach((t) => gl.deleteTexture(t));
    [...this.fState, this.fQ, this.fQraw, this.fStats].forEach((f) => gl.deleteFramebuffer(f));
    Object.values(this.P).forEach((p) => gl.deleteProgram(p.pr));
  }
}
