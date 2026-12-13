// Wallpaper specifics: frame.flip (drawing into a Pixi
// RenderTexture), frame.unityAlpha (a 动态立绘 RenderTexture keeps the client's own alpha: cleared to 1, every material's
// own alpha factors, blend op and colour mask — the target alpha is the transmittance the lobby composites with Blend
// One SrcAlpha).
// A shadow of the GL state (`gs`) — a call that would set what the context already has is
// skipped; fx/context.js fills in what Pixi changed before each run of FxGL calls (fxBegin) and tells Pixi what FxGL
// left (fxEnd), so draw() no longer restores Pixi's state itself (handBack: what Pixi assumes untouched) —; the sampler
// units set once per program; the uniforms kept per program and sent only when their value changes; frame.viewport
// instead of getParameter(VIEWPORT) (a synchronous round trip to the GPU process).
// vfx/gl.js — the WebGL2 side of the official battle effects: programs per (geometry kind × shader family
// variant), the instanced quad / mesh draws and the CPU-built triangle draws of vfx/geom.js, textures and
// meshes on the GPU, the material render states, and the board's depth heightfield for the ZTest materials.
// It draws into the Pixi canvas's own context (fx/context.js hands the GL state over around each run of its
// calls).
//
// Blending onto the effect canvas: the Pixi canvas is transparent over the three.js board and composited with
// premultiplied alpha (displayed = C + board × (1 − A)). A material's colour factors are used as they are; its alpha
// factors (meant for an opaque target) are replaced so that the board shows through as the client draws it:
// OneMinusSrcAlpha destinations accumulate coverage (One, OneMinusSrcAlpha), additive / screen-like destinations keep
// the target alpha (Zero, One), and the Multiply family darkens by the luminance it multiplies with.
// Culling: Unity treats clockwise screen triangles as front faces; the effects reach the screen with the same winding
// (the battle frame's flip is part of the camera equivalence), so frontFace(CW) + the material's cull mode.

import { vertexSource, vertexExt, fragmentSource, DEPTH_VS, DEPTH_FS, LOC } from './glsl.js';
import { QUAD_STRIDE, MESH_STRIDE, STRIP_STRIDE } from './geom.js';
import { BLEND, UNIFORM_DEFAULTS } from './materials.js';

const DEFAULT_TEX = { white: [255, 255, 255, 255], black: [0, 0, 0, 255], gray: [128, 128, 128, 255], grey: [128, 128, 128, 255], bump: [128, 128, 255, 255], clear: [0, 0, 0, 0] };

export class FxGL {
  /**
   * @param {WebGL2RenderingContext} gl
   * @param {{ texture: (key: string) => { image: any, info: any } | null, mesh: (key: string) => any }} lib
   */
  constructor(gl, lib) {
    this.gl = gl;
    this.lib = lib;
    this.programs = new Map();     // `${kind}|${mat.key}` → program record
    this.textures = new Map();     // `${key}|${half}` → { tex, bytes }
    this.meshes = new Map();       // mesh key → { vao, vbo, ibo, sub: [{ first, count }], type }
    this.defaults = {};
    this.stats = { draws: 0, programs: 0, textures: 0, texBytes: 0, quads: 0, meshes: 0, tris: 0, grabs: 0 };
    this.grabTex = null; this.grabW = 0; this.grabH = 0;               // GrabPass: the target before each draw
    this.grabOnceTex = null; this.grabOnceW = 0; this.grabOnceH = 0;   // GrabPassOnce: once per camera render
    this.grabOnceFor = null;         // the render (frame.renderId, else the draw call's frame) the once-grab belongs to
    this.ownVs = new WeakMap();      // compiled material → has its own vertex stage (programs per renderer / particle)
    this.hasDepth = !!(gl.getContextAttributes && gl.getContextAttributes()?.depth);
    this._vpr = null;                // the viewport of the current draw (frame.viewport)
    this.layouts = new Map();        // frame data → its stable instance layouts (uploadFrame)
    this._init();
    this.gs = newShadow();
  }

  // ---- the GL state shadow (undefined: unknown). Only these setters change what it tracks while FxGL draws.
  /** Forget everything (someone else changed the context). */
  invalidate() { this.gs = newShadow(); }
  _useProgram(p) { if (this.gs.prog !== p) { this.gl.useProgram(p); this.gs.prog = p; } }
  _bindVao(v) { if (this.gs.vao !== v) { this.gl.bindVertexArray(v); this.gs.vao = v; } }
  _bindArray(b) { if (this.gs.arr !== b) { this.gl.bindBuffer(this.gl.ARRAY_BUFFER, b); this.gs.arr = b; } }
  _unit(u) { if (this.gs.unit !== u) { this.gl.activeTexture(this.gl.TEXTURE0 + u); this.gs.unit = u; } }
  _bindTex(u, t) {
    const gs = this.gs;
    if (gs.tex[u] === t) return;
    this._unit(u);
    this.gl.bindTexture(this.gl.TEXTURE_2D, t);
    gs.tex[u] = t;
    gs.touched |= 1 << u;
  }
  _cap(cap, on) {
    const c = this.gs.cap;
    if (c[cap] === on) return;
    if (on) this.gl.enable(cap); else this.gl.disable(cap);
    c[cap] = on;
  }
  _blendFunc(s, d, sa, da) {
    const g = this.gs;
    if (g.bs === s && g.bd === d && g.bsa === sa && g.bda === da) return;
    this.gl.blendFuncSeparate(s, d, sa, da);
    g.bs = s; g.bd = d; g.bsa = sa; g.bda = da;
  }
  _blendEq(c, a) {
    const g = this.gs;
    if (g.ec === c && g.ea === a) return;
    this.gl.blendEquationSeparate(c, a);
    g.ec = c; g.ea = a;
  }
  _depthMask(on) { if (this.gs.depthMask !== on) { this.gl.depthMask(on); this.gs.depthMask = on; } }
  _depthFunc(f) { if (this.gs.depthFunc !== f) { this.gl.depthFunc(f); this.gs.depthFunc = f; } }
  _cullFace(f) { if (this.gs.cullFace !== f) { this.gl.cullFace(f); this.gs.cullFace = f; } }
  _frontFace(f) { if (this.gs.frontFace !== f) { this.gl.frontFace(f); this.gs.frontFace = f; } }
  _colorMask(r, g, b, a) {
    const k = (r ? 8 : 0) | (g ? 4 : 0) | (b ? 2 : 0) | (a ? 1 : 0);
    if (this.gs.cm === k) return;
    this.gl.colorMask(r, g, b, a);
    this.gs.cm = k;
  }

  /**
   * Before the host draws again: what it assumes nobody changed — its colour mask (r, g, b, a), no vertex array bound
   * (a buffer it binds then must not land in one of FxGL's). The rest stays as FxGL left it, in `gs`.
   */
  handBack(r = true, g = true, b = true, a = true) {
    this._colorMask(r, g, b, a);
    // depth writes on, as before FxGL drew: the host's clears of colour and depth then clear the depth too
    this._depthMask(true);
    this._bindVao(null);
  }

  /** Clear the target's depth (within the host's scissor). */
  clearDepth() {
    this._depthMask(true);
    this.gl.clear(this.gl.DEPTH_BUFFER_BIT);
  }

  // per-program uniform values (a program keeps its uniforms: one already holding the value is not sent again)
  _u1(rec, loc, k, v) { if (rec.c[k] !== v) { this.gl.uniform1f(loc, v); rec.c[k] = v; } }
  _u4(rec, loc, k, x, y, z, w) {
    const c = rec.c[k];
    if (c && c[0] === x && c[1] === y && c[2] === z && c[3] === w) return;
    this.gl.uniform4f(loc, x, y, z, w);
    rec.c[k] = [x, y, z, w];
  }
  _uv(rec, loc, k, v, n) {
    const c = rec.c[k];
    if (c) { let same = true; for (let i = 0; i < n; i++) if (c[i] !== v[i]) { same = false; break; } if (same) return; }
    if (n === 16) this.gl.uniformMatrix4fv(loc, false, v); else if (n === 4) this.gl.uniform4fv(loc, v); else this.gl.uniform3fv(loc, v);
    rec.c[k] = Array.prototype.slice.call(v, 0, n);
  }

  _init() {
    const gl = this.gl;
    // the shared quad corners
    this.cornerVbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.cornerVbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-0.5, -0.5, 0.5, -0.5, 0.5, 0.5, -0.5, 0.5]), gl.STATIC_DRAW);
    this.cornerIbo = gl.createBuffer();
    // dynamic buffers
    this.quadBuf = gl.createBuffer();
    this.meshBuf = gl.createBuffer();
    this.stripVbo = gl.createBuffer();
    this.stripIbo = gl.createBuffer();
    // quad VAO
    this.quadVao = gl.createVertexArray();
    gl.bindVertexArray(this.quadVao);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.cornerIbo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([0, 1, 2, 0, 2, 3]), gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.cornerVbo);
    gl.enableVertexAttribArray(LOC.corner);
    gl.vertexAttribPointer(LOC.corner, 2, gl.FLOAT, false, 8, 0);
    for (const l of [LOC.center, LOC.ax, LOC.ay, LOC.color, LOC.uvr, LOC.t0, LOC.t1, LOC.t2]) { gl.enableVertexAttribArray(l); gl.vertexAttribDivisor(l, 1); }
    // strip VAO
    this.stripVao = gl.createVertexArray();
    gl.bindVertexArray(this.stripVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.stripVbo);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.stripIbo);
    const S = STRIP_STRIDE * 4;
    gl.enableVertexAttribArray(LOC.pos); gl.vertexAttribPointer(LOC.pos, 3, gl.FLOAT, false, S, 0);
    gl.enableVertexAttribArray(LOC.uv); gl.vertexAttribPointer(LOC.uv, 2, gl.FLOAT, false, S, 12);
    gl.enableVertexAttribArray(LOC.vcol); gl.vertexAttribPointer(LOC.vcol, 4, gl.FLOAT, false, S, 20);
    gl.enableVertexAttribArray(LOC.nrm); gl.vertexAttribPointer(LOC.nrm, 3, gl.FLOAT, false, S, 36);
    gl.bindVertexArray(null);
    // 1×1 default textures
    for (const [name, c] of Object.entries(DEFAULT_TEX)) {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(c));
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      this.defaults[name] = t;
    }
    gl.bindTexture(gl.TEXTURE_2D, null);
    // depth heightfield program
    this.depthProg = this._link(DEPTH_VS, DEPTH_FS);
    this.depthVp = this.depthProg ? gl.getUniformLocation(this.depthProg, 'u_vp') : null;
    this.hfVao = null; this.hfVbo = null; this.hfCount = 0;
  }

  _link(vs, fs) {
    const gl = this.gl;
    const sh = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) { const log = gl.getShaderInfoLog(s); gl.deleteShader(s); throw new Error(`fx shader: ${log}`); }
      return s;
    };
    const v = sh(gl.VERTEX_SHADER, vs), f = sh(gl.FRAGMENT_SHADER, fs);
    const p = gl.createProgram();
    gl.attachShader(p, v); gl.attachShader(p, f);
    gl.linkProgram(p);
    gl.deleteShader(v); gl.deleteShader(f);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) { const log = gl.getProgramInfoLog(p); gl.deleteProgram(p); throw new Error(`fx program: ${log}`); }
    return p;
  }

  /**
   * The program of a geometry kind and compiled material (built on first use). Families with their own vertex stage
   * (glsl.js vertexExt) get the object-space template; kind 'meshr' is a MeshRenderer's mesh for those.
   */
  program(kind, mat) {
    const key = `${kind}|${mat.key}`;
    let rec = this.programs.get(key);
    if (rec !== undefined) return rec;
    const gl = this.gl;
    try {
      const prog = this._link(vertexSource(kind, vertexExt(mat.family, mat.defs)), fragmentSource(mat.family, mat.defs));
      const n = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS);
      const uniforms = [];
      let unit = 0;
      for (let i = 0; i < n; i++) {
        const info = gl.getActiveUniform(prog, i);
        if (!info) continue;
        const loc = gl.getUniformLocation(prog, info.name);
        const name = info.name.startsWith('u') ? info.name.slice(1) : info.name;
        const u = { name, loc, type: info.type, unit: -1 };
        if (info.type === gl.SAMPLER_2D) u.unit = unit++;
        uniforms.push(u);
      }
      rec = { prog, uniforms, vp: gl.getUniformLocation(prog, 'u_vp'), time: gl.getUniformLocation(prog, 'u_Time'), camPos: gl.getUniformLocation(prog, 'u_WorldSpaceCameraPos'),
        view: gl.getUniformLocation(prog, 'u_V'), proj: gl.getUniformLocation(prog, 'u_P'), screen: gl.getUniformLocation(prog, 'u_Screen'), pass: -1, plans: new WeakMap(),
        c: Object.create(null) };
      // a sampler's unit is fixed per program: set once here
      this._useProgram(prog);
      for (const u of uniforms) if (u.unit >= 0) gl.uniform1i(u.loc, u.unit);
      this.stats.programs++;
    } catch (err) {
      console.warn('[fx] program failed', mat.family, err?.message || err);
      rec = null;
    }
    this.programs.set(key, rec);
    return rec;
  }

  /**
   * The uniform binding plan of a material on a program (built once): its textures by sampler unit, its floats and
   * vectors with their values resolved (material value, else the family default).
   */
  _plan(rec, mat) {
    let p = rec.plans.get(mat);
    if (p) return p;
    const gl = this.gl;
    p = { tex: [], f: [], v: [] };
    for (const u of rec.uniforms) {
      const nm = u.name;
      if (nm === '_vp' || nm === '_Time' || nm === '_WorldSpaceCameraPos' || nm === '_V' || nm === '_P' || nm === '_Screen') continue;
      if (u.unit >= 0) {
        const t = mat.textures.find((x) => x.name === nm);
        p.tex.push({ loc: u.loc, unit: u.unit, name: nm, key: t && t.key ? t.key : null, fallback: this.defaults[t?.def || 'white'] || this.defaults.white, glTex: null });
      } else if (u.type === gl.FLOAT) p.f.push({ loc: u.loc, name: nm, value: mat.floats[nm] ?? UNIFORM_DEFAULTS[nm] ?? 0 });
      else if (u.type === gl.FLOAT_VEC4) p.v.push({ loc: u.loc, name: nm, value: mat.vecs[nm] || (nm.endsWith('_ST') ? ST1 : nm.startsWith('_Rotation') ? ROT1 : V0) });
    }
    rec.plans.set(mat, p);
    return p;
  }

  /** The GL texture of an fx texture key (null while its image loads). */
  texture(key, half) {
    const id = `${key}|${half ? 1 : 0}`;
    const t = this.textures.get(id);
    if (t) return t.tex;
    const src = this.lib.texture(key, half);
    if (!src || !src.image) return null;
    const gl = this.gl, img = src.image, info = src.info || {};
    const tex = gl.createTexture();
    // on the active unit (it stays bound there: the shadow knows)
    this._bindTex(this.gs.unit !== undefined ? this.gs.unit : 0, tex);
    // Unity samples v = 0 at the image's bottom row (an ImageBitmap arrives flipped already: WebGL ignores FLIP_Y for
    // bitmaps); textures are straight alpha (no premultiplication on upload)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, !src.flipped);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    const wrap = (w) => (w === 'clamp' ? gl.CLAMP_TO_EDGE : w === 'mirror' || w === 'mirrorOnce' ? gl.MIRRORED_REPEAT : gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap(info.wrapU));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap(info.wrapV));
    const point = info.filter === 'point';
    const mips = (info.mips || 1) > 1 && !point;
    if (mips) gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, point ? gl.NEAREST : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, point ? gl.NEAREST : mips ? (info.filter === 'trilinear' ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR_MIPMAP_NEAREST) : gl.LINEAR);
    const bytes = (img.width || 1) * (img.height || 1) * 4 * (mips ? 1.34 : 1);
    this.textures.set(id, { tex, bytes });
    // the decoded image is on the GPU now: the library lets it go (it is decoded again only after a context loss)
    this.lib.release?.(key, half);
    this.stats.textures++;
    this.stats.texBytes += bytes;
    return tex;
  }

  /** GPU copy of a mesh (null while it loads). */
  mesh(key) {
    let m = this.meshes.get(key);
    if (m !== undefined) return m;
    const data = this.lib.mesh(key);
    if (!data) return null;
    const gl = this.gl;
    const P = data.positions || [], nv = (P.length / 3) | 0;
    if (!nv) { this.meshes.set(key, null); return null; }
    const v = new Float32Array(nv * 12);
    for (let i = 0; i < nv; i++) {
      v[i * 12] = P[i * 3]; v[i * 12 + 1] = P[i * 3 + 1]; v[i * 12 + 2] = P[i * 3 + 2];
      const N = data.normals; v[i * 12 + 3] = N ? N[i * 3] : 0; v[i * 12 + 4] = N ? N[i * 3 + 1] : 0; v[i * 12 + 5] = N ? N[i * 3 + 2] : 1;
      const U = data.uv0; v[i * 12 + 6] = U ? U[i * 2] : 0; v[i * 12 + 7] = U ? U[i * 2 + 1] : 0;
      const C = data.colors; v[i * 12 + 8] = C ? C[i * 4] : 1; v[i * 12 + 9] = C ? C[i * 4 + 1] : 1; v[i * 12 + 10] = C ? C[i * 4 + 2] : 1; v[i * 12 + 11] = C ? C[i * 4 + 3] : 1;
    }
    const subs = Array.isArray(data.submeshes) ? data.submeshes : [];
    let total = 0;
    for (const s of subs) total += s.length;
    const big = nv > 65535;
    const idx = big ? new Uint32Array(total) : new Uint16Array(total);
    const sub = [];
    let o = 0;
    for (const s of subs) { idx.set(s, o); sub.push({ first: o, count: s.length }); o += s.length; }
    const vao = gl.createVertexArray();
    this._bindVao(vao);
    const vbo = gl.createBuffer();
    this._bindArray(vbo);
    gl.bufferData(gl.ARRAY_BUFFER, v, gl.STATIC_DRAW);
    const ibo = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(LOC.pos); gl.vertexAttribPointer(LOC.pos, 3, gl.FLOAT, false, 48, 0);
    gl.enableVertexAttribArray(LOC.nrm); gl.vertexAttribPointer(LOC.nrm, 3, gl.FLOAT, false, 48, 12);
    gl.enableVertexAttribArray(LOC.uv); gl.vertexAttribPointer(LOC.uv, 2, gl.FLOAT, false, 48, 24);
    gl.enableVertexAttribArray(LOC.vcol); gl.vertexAttribPointer(LOC.vcol, 4, gl.FLOAT, false, 48, 32);
    for (const l of [LOC.center, LOC.m0, LOC.m1, LOC.m2, LOC.color, LOC.uvr, LOC.t0, LOC.t1, LOC.t2]) { gl.enableVertexAttribArray(l); gl.vertexAttribDivisor(l, 1); }
    this._bindVao(null);
    m = { vao, vbo, ibo, sub, type: big ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT, size: big ? 4 : 2 };
    this.meshes.set(key, m);
    return m;
  }

  /** Upload a frame's geometry (geom.js FrameData). */
  upload(fd) {
    const gl = this.gl;
    if (fd.nq) { this._bindArray(this.quadBuf); gl.bufferData(gl.ARRAY_BUFFER, fd.quad.subarray(0, fd.nq * QUAD_STRIDE), gl.STREAM_DRAW); }
    if (fd.nm) { this._bindArray(this.meshBuf); gl.bufferData(gl.ARRAY_BUFFER, fd.mesh.subarray(0, fd.nm * MESH_STRIDE), gl.STREAM_DRAW); }
    if (fd.ns) { this._bindArray(this.stripVbo); gl.bufferData(gl.ARRAY_BUFFER, fd.strip.subarray(0, fd.ns * STRIP_STRIDE), gl.STREAM_DRAW); }
    if (fd.ni) {
      this._bindVao(null);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.stripIbo);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, fd.index.subarray(0, fd.ni), gl.STREAM_DRAW);
    }
    this.stats.quads = fd.nq; this.stats.meshes = fd.nm;
  }

  /**
   * Upload a frame's geometry with the instance data of its quad / mesh draws in stable places. `items`: the
   * frame's draw items in order (merged runs; the others are skipped). The k-th quad draw of the frame (and the k-th
   * mesh draw) has a slot of the frame data's own instance buffer: slot k starts where slots 0…k−1 end, each as large as
   * the most its draws have needed and a quarter more. Each slot has its vertex array with the instance pointers set for
   * where it starts: a draw binds it and draws, where the shared buffer needed 8–9 vertexAttribPointer calls a draw. A
   * slot's start moves only when one before it grows (its pointers are set again then): draws coming and going only
   * change which data sits in a slot. When the slots hold a quarter more than this frame's instances (bursts of
   * particles moving between slots), they are cut to this frame's counts and an eighth: the upload stays within that of
   * the shared buffer and a quarter, and no frame sets more pointers than the shared buffer did. The same instance
   * values reach the same draws in the same order: only where they sit in the buffer changes.
   */
  uploadFrame(fd, items) {
    const gl = this.gl;
    if (!FxGL.instanceSlots) return this.upload(fd);
    let L = this.layouts.get(fd);
    if (!L) { L = { frame: 0, quad: newLayout(gl, QUAD_STRIDE), mesh: newLayout(gl, MESH_STRIDE) }; this.layouts.set(fd, L); }
    const frame = ++L.frame;
    for (const Lk of [L.quad, L.mesh]) { Lk.end = 0; Lk.n = 0; Lk.live = 0; }
    for (const it of items) {
      if (!it.count) continue;
      if (it.kind === 'quad') this._place(L.quad, it, fd.quad);
      else if (it.kind === 'mesh') this._place(L.mesh, it, fd.mesh);
    }
    for (const Lk of [L.quad, L.mesh]) {
      if (Lk.end > Lk.live + (Lk.live >> 2) + 32) this._repack(Lk, items, Lk === L.quad ? 'quad' : 'mesh', Lk === L.quad ? fd.quad : fd.mesh);
      if (!Lk.end) continue;
      this._bindArray(Lk.buf);
      // new storage every frame, as the shared buffer (updating the storage in place with bufferSubData while the last
      // frame's draws still read it drew wrong instances on SwiftShader / ANGLE)
      gl.bufferData(gl.ARRAY_BUFFER, Lk.staging.subarray(0, Lk.end * Lk.stride), gl.STREAM_DRAW);
    }
    if (fd.ns) { this._bindArray(this.stripVbo); gl.bufferData(gl.ARRAY_BUFFER, fd.strip.subarray(0, fd.ns * STRIP_STRIDE), gl.STREAM_DRAW); }
    if (fd.ni) {
      this._bindVao(null);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.stripIbo);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, fd.index.subarray(0, fd.ni), gl.STREAM_DRAW);
    }
    this.stats.quads = fd.nq; this.stats.meshes = fd.nm;
  }

  /** The next slot of a layout for an item: grown when the item needs more, its data copied to where it starts. */
  _place(Lk, it, src) {
    const S = Lk.stride, n = it.count, k = Lk.n++;
    if (!(Lk.caps[k] >= n)) Lk.caps[k] = n + (n >> 2);
    Lk.live += n;
    const base = Lk.end;
    Lk.end += Lk.caps[k];
    if (Lk.end * S > Lk.staging.length) { const a = new Float32Array(Math.max(Lk.end * S, Lk.staging.length * 2)); a.set(Lk.staging.subarray(0, base * S)); Lk.staging = a; }
    Lk.staging.set(src.subarray(it.first * S, (it.first + n) * S), base * S);
    it.slot = k; it.base = base; it.lay = Lk;
  }

  /** The slots cut to this frame's counts and an eighth, the frame's data placed again. */
  _repack(Lk, items, kind, src) {
    Lk.caps.length = 0; Lk.end = 0; Lk.n = 0; Lk.live = 0;
    for (const it of items) if (it.count && it.kind === kind) Lk.caps[Lk.n++] = it.count + (it.count >> 3);
    Lk.n = 0;
    for (const it of items) if (it.count && it.kind === kind) this._place(Lk, it, src);
  }

  /** Bind an item's slot's vertex array (made, or its instance pointers moved to where the slot starts, when needed). */
  _slotVao(it, mesh) {
    const gl = this.gl, Lk = it.lay;
    let v = Lk.vaos[it.slot];
    if (mesh) {
      // a mesh slot: one vertex array per mesh drawn there (its own vertices and indices)
      const m = v || (Lk.vaos[it.slot] = new Map());
      v = m.get(mesh);
      if (!v) { v = { vao: null, base: -1 }; m.set(mesh, v); }
    } else if (!v) v = Lk.vaos[it.slot] = { vao: null, base: -1 };
    if (!v.vao) {
      v.vao = gl.createVertexArray();
      this._bindVao(v.vao);
      if (mesh) {
        this._bindArray(mesh.vbo);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.ibo);
        gl.enableVertexAttribArray(LOC.pos); gl.vertexAttribPointer(LOC.pos, 3, gl.FLOAT, false, 48, 0);
        gl.enableVertexAttribArray(LOC.nrm); gl.vertexAttribPointer(LOC.nrm, 3, gl.FLOAT, false, 48, 12);
        gl.enableVertexAttribArray(LOC.uv); gl.vertexAttribPointer(LOC.uv, 2, gl.FLOAT, false, 48, 24);
        gl.enableVertexAttribArray(LOC.vcol); gl.vertexAttribPointer(LOC.vcol, 4, gl.FLOAT, false, 48, 32);
        for (const l of [LOC.center, LOC.m0, LOC.m1, LOC.m2, LOC.color, LOC.uvr, LOC.t0, LOC.t1, LOC.t2]) { gl.enableVertexAttribArray(l); gl.vertexAttribDivisor(l, 1); }
      } else {
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.cornerIbo);
        this._bindArray(this.cornerVbo);
        gl.enableVertexAttribArray(LOC.corner);
        gl.vertexAttribPointer(LOC.corner, 2, gl.FLOAT, false, 8, 0);
        for (const l of [LOC.center, LOC.ax, LOC.ay, LOC.color, LOC.uvr, LOC.t0, LOC.t1, LOC.t2]) { gl.enableVertexAttribArray(l); gl.vertexAttribDivisor(l, 1); }
      }
    } else this._bindVao(v.vao);
    if (v.base !== it.base) {
      this._bindArray(Lk.buf);
      if (mesh) this._meshPointers(it.base); else this._quadPointers(it.base);
      v.base = it.base;
    }
  }

  /** The vertex arrays made for a mesh let go (it leaves the GPU). */
  forgetMesh(mesh) {
    for (const L of this.layouts.values()) for (const m of L.mesh.vaos) {
      const v = m && m.get(mesh);
      if (v) { if (v.vao) { if (this.gs.vao === v.vao) this.gs.vao = undefined; this.gl.deleteVertexArray(v.vao); } m.delete(mesh); }
    }
  }

  _quadPointers(first) {
    const gl = this.gl, B = QUAD_STRIDE * 4, base = first * B;
    gl.vertexAttribPointer(LOC.center, 3, gl.FLOAT, false, B, base);
    gl.vertexAttribPointer(LOC.ax, 3, gl.FLOAT, false, B, base + 12);
    gl.vertexAttribPointer(LOC.ay, 3, gl.FLOAT, false, B, base + 24);
    gl.vertexAttribPointer(LOC.color, 4, gl.FLOAT, false, B, base + 36);
    gl.vertexAttribPointer(LOC.uvr, 4, gl.FLOAT, false, B, base + 52);
    gl.vertexAttribPointer(LOC.t0, 2, gl.FLOAT, false, B, base + 68);
    gl.vertexAttribPointer(LOC.t1, 4, gl.FLOAT, false, B, base + 76);
    gl.vertexAttribPointer(LOC.t2, 4, gl.FLOAT, false, B, base + 92);
  }

  _meshPointers(first) {
    const gl = this.gl, B = MESH_STRIDE * 4, base = first * B;
    gl.vertexAttribPointer(LOC.center, 3, gl.FLOAT, false, B, base);
    gl.vertexAttribPointer(LOC.m0, 3, gl.FLOAT, false, B, base + 12);
    gl.vertexAttribPointer(LOC.m1, 3, gl.FLOAT, false, B, base + 24);
    gl.vertexAttribPointer(LOC.m2, 3, gl.FLOAT, false, B, base + 36);
    gl.vertexAttribPointer(LOC.color, 4, gl.FLOAT, false, B, base + 48);
    gl.vertexAttribPointer(LOC.uvr, 4, gl.FLOAT, false, B, base + 64);
    gl.vertexAttribPointer(LOC.t0, 2, gl.FLOAT, false, B, base + 80);
    gl.vertexAttribPointer(LOC.t1, 4, gl.FLOAT, false, B, base + 88);
    gl.vertexAttribPointer(LOC.t2, 4, gl.FLOAT, false, B, base + 104);
  }

  /** A frame data's layouts let go (its owner is gone). */
  dropLayout(fd) {
    const L = this.layouts.get(fd);
    if (!L) return;
    const gl = this.gl;
    const del = (v) => { if (v && v.vao) { if (this.gs.vao === v.vao) this.gs.vao = undefined; gl.deleteVertexArray(v.vao); } };
    for (const v of L.quad.vaos) del(v);
    for (const m of L.mesh.vaos) if (m) for (const v of m.values()) del(v);
    for (const Lk of [L.quad, L.mesh]) { if (this.gs.arr === Lk.buf) this.gs.arr = undefined; gl.deleteBuffer(Lk.buf); }
    this.layouts.delete(fd);
  }

  /** The board heightfield (board-space triangles [x, y, z, …]) for the depth pre-pass. */
  setHeightfield(tris) {
    const gl = this.gl;
    if (!this.hfVao) {
      this.hfVao = gl.createVertexArray();
      this.hfVbo = gl.createBuffer();
      this._bindVao(this.hfVao);
      this._bindArray(this.hfVbo);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 12, 0);
      this._bindVao(null);
    }
    this._bindArray(this.hfVbo);
    gl.bufferData(gl.ARRAY_BUFFER, tris, gl.STATIC_DRAW);
    this.hfCount = (tris.length / 3) | 0;
  }

  /** Clear the depth buffer and write the board's heightfield into it (no colour). */
  depthPrepass(vpBoard) {
    const gl = this.gl;
    if (!this.hasDepth || !this.depthProg) return;
    this._depthMask(true);
    gl.clearDepth(1);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    if (!this.hfCount) return;
    this._useProgram(this.depthProg);
    gl.uniformMatrix4fv(this.depthVp, false, vpBoard);
    this._colorMask(false, false, false, false);
    this._cap(gl.DEPTH_TEST, true);
    this._depthFunc(gl.LESS);
    this._cap(gl.CULL_FACE, false);
    this._cap(gl.BLEND, false);
    this._bindVao(this.hfVao);
    gl.drawArrays(gl.TRIANGLES, 0, this.hfCount);
    this._bindVao(null);
    this._colorMask(true, true, true, true);
  }

  /**
   * Draw items (already sorted). frame = { vp (Unity → clip), cam (Unity camera position), time, half, pass, view? }.
   * view: Unity's world → view matrix (the 3D / outline shaders' unity_MatrixV); without it the camera at cam looking
   * along +z unrotated (the 动态立绘 camera). Unity's projection is then vp × view⁻¹. A material's further passes
   * (mat.next) draw on the same item. renderId: one camera render drawn over several calls (GrabPassOnce grabs once
   * per render; without it, once per call). frame.viewport: the target's viewport [x, y, w, h] as the host set it
   * (else read back from GL). The state is left as the last draw set it (`gs`; handBack before the host draws again).
   */
  draw(items, frame) {
    const gl = this.gl;
    // a mask up the Pixi tree may have scissor / stencil on: kept as they are (the effects layers are never masked)
    this._cap(gl.BLEND, true);
    // a Pixi RenderTexture target is drawn y-flipped (its projection has no y flip): the winding turns
    // (set with the culling that needs it: no shader reads gl_FrontFacing)
    this._ff = frame.flip ? gl.CCW : gl.CW;
    let lastProg = null, lastState = null;
    const time = frame.time;
    const tv = [time / 20, time, time * 2, time * 3];
    let lastMat = null, lastOv = null;
    let view = null, proj = null;
    // GrabPassOnce grabs once per camera render: frame.renderId names the render when it is drawn in several calls
    const renderId = frame.renderId !== undefined ? frame.renderId : frame;
    this._unity = !!frame.unityAlpha;
    const vpr = this._vpr = frame.viewport || gl.getParameter(gl.VIEWPORT);
    for (const it of items) {
     const m0 = it.mat;
     // a material's further passes (mat.next) on the same geometry, in order; an `under` pass (the outline shell) first
     // when there is no depth buffer
     const passes = !m0.next ? null : this.hasDepth || !m0.next.under ? [m0, m0.next] : [m0.next, m0];
     for (let pi = 0; pi < (passes ? passes.length : 1); pi++) {
      const mat = passes ? passes[pi] : m0;
      const kind = it.kind;
      let ext = this.ownVs.get(mat);
      if (ext === undefined) { ext = !!vertexExt(mat.family, mat.defs); this.ownVs.set(mat, ext); }
      const rec = this.program(ext && kind === 'mesh' && it.part === 'mesh' ? 'meshr' : kind, mat);
      if (!rec) continue;
      const plan = this._plan(rec, mat);
      // textures first: a draw whose texture is still loading is skipped (no white flash)
      let ready = true;
      // GrabPass: the target as it is now, copied before each such draw. GrabPassOnce (a named GrabPass) is copied once
      // per camera render — at its first draw — and every later one reads that copy
      if (mat.family === 'grab') {
        if (!mat.defs.once) this._grab(false);
        else if (this.grabOnceFor !== renderId) { this._grab(true); this.grabOnceFor = renderId; }
        lastMat = null;
      }
      for (const e of plan.tex) {
        e.glTex = e.name === '_GrabTexture' ? (mat.defs.once ? this.grabOnceTex : this.grabTex) : e.key ? this.texture(e.key, frame.half) : e.fallback;
        if (!e.glTex) { ready = false; break; }
      }
      if (!ready) continue;
      let mesh = null;
      if (kind === 'mesh') { mesh = this.mesh(it.meshKey); if (!mesh || !mesh.sub[it.submesh]) continue; }
      if (rec !== lastProg) {
        this._useProgram(rec.prog);
        lastProg = rec;
        lastMat = null;
        if (rec.pass !== frame.pass) {
          rec.pass = frame.pass;
          this._uv(rec, rec.vp, '#vp', frame.vp, 16);
          if (rec.time) this._uv(rec, rec.time, '#time', tv, 4);
          if (rec.camPos) this._uv(rec, rec.camPos, '#cam', frame.cam, 3);
          if (rec.view || rec.proj) {
            if (!view) { view = frame.view || viewOf(frame.cam); proj = mul4(frame.vp, invAffine4(view)); }
            if (rec.view) this._uv(rec, rec.view, '#view', view, 16);
            if (rec.proj) this._uv(rec, rec.proj, '#proj', proj, 16);
          }
          if (rec.screen) this._u4(rec, rec.screen, '#screen', vpr[2], vpr[3], 1 + 1 / vpr[2], 1 + 1 / vpr[3]);
        }
      }
      // the material's textures (on their units: a unit already holding one is left alone) and uniforms (overrides
      // from clips / UV tweeners first), each sent only when the program does not hold that value already
      const ov = it.ov;
      for (const e of plan.tex) this._bindTex(e.unit, e.glTex);
      if (mat !== lastMat || ov !== lastOv) {
        for (const e of plan.f) {
          const o = ov ? ov[e.name] : undefined;
          this._u1(rec, e.loc, e.name, typeof o === 'number' ? o : e.value);
        }
        for (const e of plan.v) {
          const o = ov ? ov[e.name] : undefined;
          const v = Array.isArray(o) ? o : e.value;
          this._u4(rec, e.loc, e.name, v[0], v[1], v[2], v[3]);
        }
        lastMat = mat; lastOv = ov;
      }
      const st = mat.state;
      if (st !== lastState) { this._state(st, mat.family); lastState = st; }
      if (kind === 'quad') {
        if (it.lay) this._slotVao(it, null);   // (it.slot is an index: 0 is a slot too)
        else {
          this._bindVao(this.quadVao);
          this._bindArray(this.quadBuf);
          this._quadPointers(it.first);
        }
        gl.drawElementsInstanced(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0, it.count);
        this.stats.tris += it.count * 2;
      } else if (kind === 'mesh') {
        if (it.lay) this._slotVao(it, mesh);
        else {
          this._bindVao(mesh.vao);
          this._bindArray(this.meshBuf);
          this._meshPointers(it.first);
        }
        const s = mesh.sub[it.submesh];
        gl.drawElementsInstanced(gl.TRIANGLES, s.count, mesh.type, s.first * mesh.size, it.count);
        this.stats.tris += (s.count / 3) * it.count;
      } else {
        this._bindVao(this.stripVao);
        gl.drawElements(gl.TRIANGLES, it.count, gl.UNSIGNED_INT, it.first * 4);
        this.stats.tris += it.count / 3;
      }
      this.stats.draws++;
     }
    }
  }

  /** Copy the bound target's viewport into the grab texture (GrabPass: the family reads it by clip position). */
  _grab(once) {
    const gl = this.gl;
    const vp = this._vpr || gl.getParameter(gl.VIEWPORT);
    const w = Math.max(1, vp[2]), h = Math.max(1, vp[3]);
    const k = once ? 'grabOnce' : 'grab';
    if (!this[k + 'Tex']) this[k + 'Tex'] = gl.createTexture();
    this._bindTex(0, this[k + 'Tex']);
    if (this[k + 'W'] !== w || this[k + 'H'] !== h) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      this[k + 'W'] = w; this[k + 'H'] = h;
    }
    gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, vp[0], vp[1], w, h);
    this.stats.grabs++;
  }

  /** Render state of a material pass (see the header for the alpha factors). */
  _state(st, family) {
    const gl = this.gl;
    const f = (b) => GL_BLEND(gl, b);
    let src = f(st.src), dst = f(st.dst), srcA, dstA;
    if (family === 'multiply' || st.src === BLEND.DstColor || (st.src === BLEND.Zero && st.dst === BLEND.SrcColor)) {
      src = gl.ZERO; dst = gl.SRC_COLOR; srcA = gl.ONE; dstA = gl.ONE_MINUS_SRC_ALPHA;
    } else if (st.dst === BLEND.OneMinusSrcAlpha || st.dst === BLEND.Zero) { srcA = gl.ONE; dstA = gl.ONE_MINUS_SRC_ALPHA; }
    else { srcA = gl.ZERO; dstA = gl.ONE; }
    // Mask/Erase: the client keeps transmittance in the target's alpha (One, OneMinusSrcAlpha
    // raises it); in this canvas's coverage that takes coverage away: (Zero, OneMinusSrcAlpha)
    if (family === 'erase') { srcA = gl.ZERO; dstA = gl.ONE_MINUS_SRC_ALPHA; }
    // GrabPass (Blend One Zero, One Zero): the copied picture replaces the target, its coverage too
    if (family === 'grab') { srcA = gl.ONE; dstA = gl.ZERO; }
    const op = st.op === 'Sub' ? gl.FUNC_SUBTRACT : st.op === 'RevSub' ? gl.FUNC_REVERSE_SUBTRACT : st.op === 'Min' ? gl.MIN : st.op === 'Max' ? gl.MAX : gl.FUNC_ADD;
    if (this._unity) {
      // the client's target alpha: the material's own factors (a Multiply family fragment writes 1 − the client's alpha:
      // its Zero SrcColor on the transmittance is (Zero, OneMinusSrcAlpha) of that)
      if (family === 'multiply') { srcA = gl.ZERO; dstA = gl.ONE_MINUS_SRC_ALPHA; } else { srcA = f(st.srcA); dstA = f(st.dstA); }
      this._blendFunc(src, dst, srcA, dstA);
      this._blendEq(op, op);
    } else {
      this._blendFunc(src, dst, srcA, dstA);
      this._blendEq(op, gl.FUNC_ADD);
    }
    // depth writes matter only with the depth test on (off, the depth buffer is never written): left alone then
    if (st.zTest && this.hasDepth) {
      this._cap(gl.DEPTH_TEST, true);
      this._depthFunc(DEPTH_FUNC(gl, st.zTest));
      this._depthMask(!!st.zWrite);
    } else this._cap(gl.DEPTH_TEST, false);
    if (st.cull === 'Back' || st.cull === 'Front') {
      this._frontFace(this._ff);
      this._cap(gl.CULL_FACE, true);
      this._cullFace(st.cull === 'Back' ? gl.BACK : gl.FRONT);
    } else this._cap(gl.CULL_FACE, false);
    // alpha is always written: it is the effect canvas's coverage over the board (see the header)
    const cm = st.colorMask;
    this._colorMask(!!(cm & 8), !!(cm & 4), !!(cm & 2), this._unity ? !!(cm & 1) : true);
  }

  /** Free GPU memory of textures not used for `ttl` frames (called by the system between battles). */
  dropTextures() {
    const gl = this.gl;
    for (const t of this.textures.values()) gl.deleteTexture(t.tex);
    this.textures.clear();
    this.lib.forgetGpu?.();
    this.stats.textures = 0; this.stats.texBytes = 0;
  }

  destroy() {
    const gl = this.gl;
    this.dropTextures();
    for (const r of this.programs.values()) if (r) gl.deleteProgram(r.prog);
    this.programs.clear();
    for (const m of this.meshes.values()) if (m) { gl.deleteVertexArray(m.vao); gl.deleteBuffer(m.vbo); gl.deleteBuffer(m.ibo); }
    this.meshes.clear();
    for (const t of Object.values(this.defaults)) gl.deleteTexture(t);
    for (const t of [this.grabTex, this.grabOnceTex]) if (t) gl.deleteTexture(t);
    for (const fd of [...this.layouts.keys()]) this.dropLayout(fd);
    for (const b of [this.cornerVbo, this.cornerIbo, this.quadBuf, this.meshBuf, this.stripVbo, this.stripIbo, this.hfVbo]) if (b) gl.deleteBuffer(b);
    for (const v of [this.quadVao, this.stripVao, this.hfVao]) if (v) gl.deleteVertexArray(v);
    if (this.depthProg) gl.deleteProgram(this.depthProg);
  }
}

/**
 * The stable instance slots of uploadFrame (false: the shared buffer, its pointers set at every draw). On SwiftShader one background (庆典, its particle bursts moving between slots) cost the GPU process more with
 * the slots, every other scene the same or less; with the slots far fewer calls everywhere.
 */
FxGL.instanceSlots = true;

const ST1 = [1, 1, 0, 0], ROT1 = [1, 0, 0, 1], V0 = [0, 0, 0, 0];

/**
 * The GL state FxGL believes the context has (undefined: unknown): program, vertex array, ARRAY_BUFFER, active unit,
 * the texture of each unit, the units FxGL bound since the host last heard (`touched`, a bit per unit), capabilities by
 * GL enum, blend factors (bs bd bsa bda) and equations (ec ea), depth mask / function, cull face, front face, colour
 * mask (r 8 g 4 b 2 a 1).
 */
/**
 * A stable instance layout (FxGL.uploadFrame): per slot its size (caps), its vertex array(s) with the start their
 * pointers are set for; this frame's end, slot count and instances (live); its own buffer and the CPU staging copy.
 */
function newLayout(gl, stride) {
  return { stride, caps: [], vaos: [], end: 0, n: 0, live: 0, buf: gl.createBuffer(), staging: new Float32Array(stride * 256) };
}

function newShadow() {
  return { prog: undefined, vao: undefined, arr: undefined, unit: undefined, tex: [], touched: 0, cap: Object.create(null),
    bs: undefined, bd: undefined, bsa: undefined, bda: undefined, ec: undefined, ea: undefined,
    depthMask: undefined, depthFunc: undefined, cullFace: undefined, frontFace: undefined, cm: undefined };
}

/** Unity view matrix of an unrotated camera at c looking along +z (view space looks down −z). */
function viewOf(c) {
  return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, 0, -c[0], -c[1], c[2], 1]);
}

/** a × b (column-major 4 × 4). */
function mul4(a, b) {
  const o = new Float32Array(16);
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
    let s = 0;
    for (let k = 0; k < 4; k++) s += a[k * 4 + j] * b[i * 4 + k];
    o[i * 4 + j] = s;
  }
  return o;
}

/** Inverse of an affine (rotation / scale / translation) column-major 4 × 4. */
function invAffine4(m) {
  const a = m[0], b = m[1], c = m[2], d = m[4], e = m[5], f = m[6], g = m[8], h = m[9], i = m[10];
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C, k = det ? 1 / det : 0;
  const r = new Float32Array(16);
  r[0] = A * k; r[1] = -(b * i - c * h) * k; r[2] = (b * f - c * e) * k;
  r[4] = B * k; r[5] = (a * i - c * g) * k; r[6] = -(a * f - c * d) * k;
  r[8] = C * k; r[9] = -(a * h - b * g) * k; r[10] = (a * e - b * d) * k;
  r[12] = -(r[0] * m[12] + r[4] * m[13] + r[8] * m[14]);
  r[13] = -(r[1] * m[12] + r[5] * m[13] + r[9] * m[14]);
  r[14] = -(r[2] * m[12] + r[6] * m[13] + r[10] * m[14]);
  r[15] = 1;
  return r;
}

function GL_BLEND(gl, b) {
  switch (b) {
    case BLEND.Zero: return gl.ZERO;
    case BLEND.One: return gl.ONE;
    case BLEND.DstColor: return gl.DST_COLOR;
    case BLEND.SrcColor: return gl.SRC_COLOR;
    case BLEND.OneMinusDstColor: return gl.ONE_MINUS_DST_COLOR;
    case BLEND.SrcAlpha: return gl.SRC_ALPHA;
    case BLEND.OneMinusSrcColor: return gl.ONE_MINUS_SRC_COLOR;
    case BLEND.DstAlpha: return gl.DST_ALPHA;
    case BLEND.OneMinusDstAlpha: return gl.ONE_MINUS_DST_ALPHA;
    case BLEND.SrcAlphaSaturate: return gl.SRC_ALPHA_SATURATE;
    case BLEND.OneMinusSrcAlpha: return gl.ONE_MINUS_SRC_ALPHA;
    default: return gl.ONE;
  }
}

function DEPTH_FUNC(gl, z) {
  switch (z) {
    case 'never': return gl.NEVER;
    case 'less': return gl.LESS;
    case 'equal': return gl.EQUAL;
    case 'greater': return gl.GREATER;
    case 'notequal': return gl.NOTEQUAL;
    case 'gequal': return gl.GEQUAL;
    default: return gl.LEQUAL;
  }
}
