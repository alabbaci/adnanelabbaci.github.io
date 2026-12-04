// Small WebGL2 helpers shared by the two pages. No dependencies.

export function initGL(canvas, attrs = {}) {
  const gl = canvas.getContext("webgl2", {
    antialias: true, alpha: false, depth: true, stencil: false,
    premultipliedAlpha: false, powerPreference: "high-performance", ...attrs,
  });
  if (!gl) return null;
  const ext = {
    colorFloat: gl.getExtension("EXT_color_buffer_float"),
    colorHalf: gl.getExtension("EXT_color_buffer_half_float"),
    floatBlend: gl.getExtension("EXT_float_blend"),
  };
  const dbg = gl.getExtension("WEBGL_debug_renderer_info");
  const renderer = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
  return { gl, ext, renderer: String(renderer || ""), maxTex: gl.getParameter(gl.MAX_TEXTURE_SIZE) };
}

// Short name for the graphics card, for the status line.
export function gpuName(renderer) {
  let s = renderer.replace(/^ANGLE \(/, "").replace(/\)$/, "");
  const parts = s.split(",").map(p => p.trim());
  if (parts.length > 1) s = parts[1];
  s = s.replace(/\s*\(0x[0-9a-f]+\)/gi, "").replace(/Direct3D.*|OpenGL.*|Metal.*|vs_\d.*/i, "").trim();
  return s.length > 44 ? s.slice(0, 43) + "…" : s || "unknown";
}

function compile(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh);
    const lines = src.split("\n").map((l, i) => `${i + 1}: ${l}`).join("\n");
    throw new Error(`Shader did not compile:\n${log}\n${lines}`);
  }
  return sh;
}

export function program(gl, vsrc, fsrc) {
  const prog = gl.createProgram();
  gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, "#version 300 es\n" + vsrc));
  gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, "#version 300 es\nprecision highp float;\nprecision highp int;\n" + fsrc));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error("Program did not link: " + gl.getProgramInfoLog(prog));
  const u = {};
  const n = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) {
    const info = gl.getActiveUniform(prog, i);
    const name = info.name.replace(/\[0\]$/, "");
    u[name] = gl.getUniformLocation(prog, name);
  }
  return { prog, u };
}

const FORMATS = {
  R8: ["RED", "UNSIGNED_BYTE"], RGBA8: ["RGBA", "UNSIGNED_BYTE"],
  R16F: ["RED", "FLOAT"], RG16F: ["RG", "FLOAT"], RGBA16F: ["RGBA", "FLOAT"],
  R32F: ["RED", "FLOAT"], RG32F: ["RG", "FLOAT"], RGBA32F: ["RGBA", "FLOAT"],
};

export function texture(gl, w, h, internal, { filter = gl.NEAREST, wrap = gl.CLAMP_TO_EDGE, data = null } = {}) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl[internal], w, h);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
  const t = { tex, w, h, internal };
  if (data) upload(gl, t, data);
  return t;
}

export function upload(gl, t, data) {
  const [format, type] = FORMATS[t.internal];
  gl.bindTexture(gl.TEXTURE_2D, t.tex);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, t.w, t.h, gl[format], gl[type], data);
}

// A texture you can draw into.
export function target(gl, w, h, internal, opts = {}) {
  const t = texture(gl, w, h, internal, opts);
  t.fb = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t.tex, 0);
  const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  if (status !== gl.FRAMEBUFFER_COMPLETE) {
    gl.deleteFramebuffer(t.fb);
    gl.deleteTexture(t.tex);
    throw new Error(`This graphics card cannot draw into ${internal} textures.`);
  }
  return t;
}

export function freeTarget(gl, t) {
  if (!t) return;
  if (t.fb) gl.deleteFramebuffer(t.fb);
  gl.deleteTexture(t.tex);
}

export function bindTarget(gl, t) {
  gl.bindFramebuffer(gl.FRAMEBUFFER, t ? t.fb : null);
  if (t) gl.viewport(0, 0, t.w, t.h);
}

// Vertex array from one interleaved Float32Array. layout: [[location, size], ...]
export function mesh(gl, data, layout, usage) {
  const vao = gl.createVertexArray();
  const buf = gl.createBuffer();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, data, usage || gl.STATIC_DRAW);
  const stride = layout.reduce((s, l) => s + l[1], 0);
  let off = 0;
  for (const [loc, size] of layout) {
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride * 4, off * 4);
    off += size;
  }
  gl.bindVertexArray(null);
  return { vao, buf, count: data.length / stride, stride };
}

export function updateMesh(gl, m, data) {
  gl.bindBuffer(gl.ARRAY_BUFFER, m.buf);
  gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
  m.count = data.length / m.stride;
}

// Full-target pass: one triangle, no buffers. vUv runs 0..1 over the target.
export const FULL_VS = `
out vec2 vUv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

let emptyVao = null;
// For shaders that work from gl_VertexID alone.
export function bindEmpty(gl) {
  if (!emptyVao) emptyVao = gl.createVertexArray();
  gl.bindVertexArray(emptyVao);
}
export function drawFull(gl) {
  bindEmpty(gl);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
}

export function bindTex(gl, unit, tex, loc) {
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(gl.TEXTURE_2D, tex.tex || tex);
  if (loc) gl.uniform1i(loc, unit);
}

// Keep the canvas backing store in step with its CSS size.
export function fitCanvas(canvas, maxDpr = 2) {
  const dpr = Math.min(window.devicePixelRatio || 1, maxDpr);
  const w = Math.max(2, Math.round(canvas.clientWidth * dpr));
  const h = Math.max(2, Math.round(canvas.clientHeight * dpr));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
    return true;
  }
  return false;
}
