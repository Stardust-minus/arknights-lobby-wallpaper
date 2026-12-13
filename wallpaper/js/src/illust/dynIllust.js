// illust/dynIllust.js — a 动态立绘 in the lobby, the client's way (DynIllustMgr,
// AdaptiveDynIllustUpdater, UICharacterDynIllust): the dyn_illust prefab's scene is shot by its own orthographic camera
// (DynIllust `_cameraSize`, centred on the world origin, the root offset by its position) into a RenderTexture, and the
// texture is a RawImage under panel_illustration placed by `_adjustes[0]` (anchoredPosition = offset, sizeDelta = size;
// without one 0, 0 and the 2048² `_maxSize`).
//
// Framing (illust/adaptive.js): every frame the RawImage shows only the adaptive mesh — the visible screen on its plane
// (+4 px a side) ∩ its rect × 1.3 ∩ the RT camera's clamped square — with the scene at the same place and size as the
// RawImage's own square would put it. Here the RenderTexture has the screen's own pixels (not the client's 2560²): the
// scene is drawn straight at its place on screen, scissored to the mesh's bounding box, and the mesh samples the
// texture at its own screen position, so nothing is resampled (the highest quality the screen can show).
//
// Compositing: the texture is cleared to (0, 0, 0, 1), Spine and the effects keep the client's alpha
// arithmetic (the alpha is the transmittance: Skeleton-AlphaSplit Blend One OneMinusSrcAlpha, Zero OneMinusSrcAlpha; the
// PMA-vertex-colour additive slots alpha 0; each effect material its own alpha factors and colour mask), and the mesh
// is drawn with UI_RT_DYN_ILLUST's Blend One SrcAlpha: screen = rt.rgb + screen × rt.a.
//
// Actions: illust/dynActions.js (DynIllust + UICharacterDynIllust).
import { DynScene } from '../fx/dynScene.js';
import { loadSceneFile } from '../fx/library.js';
import { prepareDyn } from '../fx/prepare.js';
import { loadSpine, fixStaleClips, animRoles } from './spine.js';
import { worldSpace, KIND } from './adaptive.js';
import { DynActor, DynIllustCtrl, ACT, STATE } from './dynActions.js';

const v2 = (v, d) => (Array.isArray(v) ? [Number(v[0]) || 0, Number(v[1]) || 0] : v && typeof v === 'object' ? [Number(v.x) || 0, Number(v.y) || 0] : d);

/** The custom blend of the composite: Blend One SrcAlpha (alpha kept). */
const BLEND_RT_DYN = 40;

/**
 * SkeletonDataAsset defaultMix and mix pairs: the export does not carry them yet (catalog `dynamic.mix` when it does);
 * meanwhile three sets as read from the client.
 */
const MIX_FALLBACK = {
  char_1012_skadi2_2: { default: 0, pairs: [['Idle', 'Interact', 1], ['Special', 'Interact', 1], ['Idle', 'Special', 1]] },
  'char_2014_nian_nian#4': { default: 0, pairs: [['Idle', 'Interact', 0.5], ['Special', 'Interact', 0.5], ['Idle', 'Special', 0.5]] },
  'char_2015_dusk_nian#7': { default: 0, pairs: [['Idle', 'Interact', 0.5], ['Idle', 'Special', 0.5], ['Special', 'Interact', 0.5]] },
};

const VS = `precision highp float;
attribute vec2 aVertexPosition; attribute vec2 aTextureCoord;
uniform mat3 projectionMatrix; uniform mat3 translationMatrix;
varying vec2 vUv;
void main() { gl_Position = vec4((projectionMatrix * translationMatrix * vec3(aVertexPosition, 1.0)).xy, 0.0, 1.0); vUv = aTextureCoord; }`;
// uUnity 1: UI_RT_DYN_ILLUST (rgb, transmittance) with Blend One SrcAlpha — the vertex alpha (the illustration's fade)
// [ASSUMED] scales the colour and the opacity 1 − T; 0: a premultiplied picture with coverage (tests)
const FS = `precision mediump float;
varying vec2 vUv; uniform sampler2D uSampler; uniform float uAlpha; uniform float uUnity;
void main() {
  vec4 c = texture2D(uSampler, vUv);
  gl_FragColor = uUnity > 0.5 ? vec4(c.rgb * uAlpha, 1.0 - (1.0 - c.a) * uAlpha) : c * uAlpha;
}`;

export class DynIllustView {
  /**
   * @param {any} P @param {any} renderer @param {any} d catalog `dynamic` @param {{ layerValue?: Function, holder?: any }} o
   *   holder: the lobby's plane holder (the composite mesh's transform is updated there; the lobby draws it)
   */
  constructor(P, renderer, d, o = {}) {
    this.P = P; this.renderer = renderer; this.d = d; this.o = o;
    this.ready = false; this.gone = false;
    this.hideBehind = false;
    this.root = new P.Container();
    this.holder = new P.Container();
    this.mask = new P.Graphics();
    // the texture's clear drawn first inside the root, under the mask's scissor — only the part the composite
    // samples is cleared (the rest of the texture is never read)
    this.clearer = new P.Container();
    this.clearer._render = (r) => { r.batch.flush(); const c = this.clearColor; r.framebuffer.clear(c[0], c[1], c[2], c[3]); };
    this.clearColor = [0, 0, 0, 1];
    this.root.addChild(this.clearer, this.holder, this.mask);
    this.root.mask = this.mask;
    this.mesh = null;
    this.rt = null;
    this.rect = null;        // the RawImage's on-screen rectangle (CSS px) this frame: the click target
    this.frameOut = null;    // this frame's adaptive Output (tests)
    this.time = 0;
    this.alpha = 1;          // dyn.color.a (the fade) [ASSUMED] 1
    this.wantStart = false;  // PlayStart once activated (the first entry to the lobby)
    this.activated = false;
  }

  async load() {
    const P = this.P, d = this.d;
    const scenePromise = d.scene ? loadSceneFile(d.scene, (desc) => prepareDyn(desc, this.o.layerValue)).catch((e) => { console.warn('[dyn] scene failed', d.scene, e?.message || e); return null; }) : Promise.resolve(null);
    const [{ data, textures }, scene] = await Promise.all([loadSpine(P, d), scenePromise]);
    if (this.gone) { for (const t of textures) t.destroy(); return false; }
    this.pages = textures;
    this.roles = animRoles(data);
    const idle = d.animation && data.animations.some((a) => a.name === d.animation) ? d.animation : this.roles.idle;
    this.roles.idle = idle;
    fixStaleClips(data, idle);
    // tests: a "Start" (for skeletons without one) made of the Interact
    if (globalThis.__wpTestStartAlias && !data.findAnimation('Start')) {
      const src = data.findAnimation('Interact');
      if (src) { data.animations.push(new src.constructor('Start', src.timelines, src.duration)); this.roles.start = 'Start'; }
    }
    const actor = new P.spine.Spine(data);
    actor.autoUpdate = false;
    const mix = d.mix || MIX_FALLBACK[d.key] || null;
    if (mix) {
      actor.stateData.defaultMix = Number(mix.default) || 0;
      for (const [a, b, t] of mix.pairs || []) if (data.findAnimation(a) && data.findAnimation(b)) actor.stateData.setMix(a, b, Number(t) || 0);
    }
    actor.state.setAnimation(0, idle, true);
    actor.update(0);
    this.actor = actor;
    this.holder.addChild(actor);
    // the camera: the scene's (prefab) when there is one, else the catalog's
    const camSize = Number(d.cameraSize) || scene?.camSize || 10;
    const rootPos = Array.isArray(d.rootPos) ? d.rootPos : scene?.rootPos || [0, 0, 0];
    const rootScale = scene?.rootScale || [1, 1, 1];
    const skelScale = scene?.skelScale || Number(d.skelScale) || 0.01;
    this.cam = { size: camSize, cx: -rootPos[0], cy: -rootPos[1], rootScale, skelScale };
    const adj = (Array.isArray(d.adjustes) && d.adjustes[0]) || (Array.isArray(scene?.adjustes) && scene.adjustes[0]) || null;
    const max = v2(d.maxSize || scene?.maxSize, [2048, 2048]);
    this.adjust = { offset: v2(adj?.offset, [0, 0]), size: adj ? v2(adj.size, max) : max };
    if (scene) {
      const s = new DynScene(P, scene, actor);
      if (await s.preload(this.renderer) && !this.gone) { s.mount(this.holder); s.flip = true; this.scene = s; } else s.destroy();
    }
    if (this.gone) return false;
    // DynIllust: _fixFxDelay / _animTimeFixed of the prefab
    this.dynActor = new DynActor(actor, { scene: this.scene || null, fixFxDelay: !!Number(d.fixFxDelay ?? scene?.fixFxDelay ?? 0), animTimeFixed: !!Number(d.animTimeFixed ?? scene?.animTimeFixed ?? 0) });
    this.ctrl = new DynIllustCtrl(this.dynActor);
    this.multisample = scene?.grabs ? P.MSAA_QUALITY.NONE : P.MSAA_QUALITY.HIGH;
    this.depth = !!scene?.writesDepth;
    this.ready = !this.gone;
    return this.ready;
  }

  /** The action playing (tests, the old hook): 'idle' | 'special' | 'start' | 'interact' | null. */
  get action() {
    const a = this.dynActor?.playingAction;
    return a === ACT.SPECIAL ? 'special' : a === ACT.START ? 'start' : a === ACT.INTERACT ? 'interact' : a === ACT.IDLE ? 'idle' : null;
  }

  /** UICharacterDynIllust.OnTick, DynIllust (Update, the skeleton, LateUpdate), the scene by dt seconds. */
  update(dt) {
    if (!this.ready) return;
    this.time += dt;
    if (!this.activated) { this.activated = true; this.ctrl.onActivated(); }
    this.ctrl.tick();
    if (this.wantStart && this.ctrl.state !== STATE.JUST_ACTIVATED) { this.wantStart = false; this.startPlayed = this.ctrl.playStart(); }
    this.dynActor.update(dt);
    if (this.scene) { this.scene.hideBehind = this.hideBehind; this.scene.update(dt); }
  }

  /** The home page's click on the illustration (HomeIllustView.ExistIllustText, the cooldown is the caller's). */
  interact() {
    if (!this.ready) return 'not-ready';
    if (this.ctrl.isPlayingInteraction || this.ctrl.isPlayingStart) return 'busy';
    return this.ctrl.playInteraction() ? 'interact' : 'refused';
  }

  /** The RawImage: its world centre, the world → local map, its rect and corners (GetWorldCorners order). */
  rawImage(panel) {
    const s = panel.scale, o = this.adjust.offset, [w, h] = this.adjust.size;
    const c = [panel.pos[0] + s * o[0], panel.pos[1] + s * o[1], panel.pos[2]];
    const toWorld = (x, y) => [c[0] + s * x, c[1] + s * y, c[2]];
    return {
      c, s, rect: { xMin: -w / 2, yMin: -h / 2, xMax: w / 2, yMax: h / 2 }, toWorld,
      toLocal: (p) => [(p[0] - c[0]) / s, (p[1] - c[1]) / s, (p[2] - c[2]) / s],
      corners: [toWorld(-w / 2, -h / 2), toWorld(-w / 2, h / 2), toWorld(w / 2, h / 2), toWorld(w / 2, -h / 2)],
    };
  }

  _composite() {
    const P = this.P;
    const geom = new P.Geometry()
      .addAttribute('aVertexPosition', new P.Buffer(new Float32Array(8), false, false), 2)
      .addAttribute('aTextureCoord', new P.Buffer(new Float32Array(8), false, false), 2)
      .addIndex(new Uint16Array([0, 1, 2, 2, 3, 0]));
    const shader = P.Shader.from(VS, FS, { uSampler: this.rt, uAlpha: 1, uUnity: 1 });
    const state = new P.State();
    state.blend = true;
    this.mesh = new P.Mesh(geom, shader, state);
    this.o.holder?.addChild(this.mesh);
  }

  /**
   * Draw into the screen-sized RenderTexture for this frame's camera; returns the composite (a Pixi Mesh in screen space)
   * or null (Output INVALID).
   * @param {any} camera lobby/camera.js frontCamera @param {any} panel layout().illustPanel (lobby.scaledPanel)
   * @param {{char: number, scene: number, pivot: number[]}} [rel] the wallpaper's 立绘大小 / 立绘背景大小 relative to the
   *   panel's own scale: the skeleton (with every effect that follows it) by `char`, the scene's background (the mesh
   *   layers drawn before the first Spine part, those 「只显示人物」 leaves out) by `scene`, about `pivot` (world)
   */
  render(camera, panel, rel = null) {
    if (!this.ready) return null;
    const P = this.P, r = this.renderer, W = camera.w, H = camera.h;
    const res = r.resolution;
    if (!this.rt || this.rt.width !== W || this.rt.height !== H || this.rt.resolution !== res) {
      this.rt?.destroy(true);
      // texel for pixel: the mesh samples the texture at its own pixel centres, NEAREST keeps that exact (LINEAR picks up
      // a sliver of the neighbours from the interpolated UVs' rounding)
      this.rt = P.RenderTexture.create({ width: W, height: H, resolution: res, multisample: this.multisample, scaleMode: P.SCALE_MODES.NEAREST });
      if (this.depth) this.rt.baseTexture.framebuffer.enableDepth();
      if (this.mesh) this.mesh.shader.uniforms.uSampler = this.rt; else this._composite();
    }
    const ri = this.rawImage(panel), rect = ri.rect;
    const out = DynIllustView.adaptive
      ? worldSpace({ cam: camera.basis, tanHalf: camera.basis.tanHalf, pw: Math.round(W * res), ph: Math.round(H * res), corners: ri.corners, toLocal: ri.toLocal, rect, ref: this.cam.size })
      : { kind: KIND.LEGACY };
    this.frameOut = out;
    // the RawImage's square on screen: bottom-left, bottom-right, top-left, top-right
    const [bl, tl, tr, br] = ri.corners.map((p) => camera.project(p[0], p[1], p[2]));
    {
      const xs = [bl[0], br[0], tl[0], tr[0]], ys = [bl[1], br[1], tl[1], tr[1]];
      const L = Math.max(0, Math.min(...xs)), T = Math.max(0, Math.min(...ys)), R = Math.min(W, Math.max(...xs)), B = Math.min(H, Math.max(...ys));
      this.rect = { x: L, y: T, w: Math.max(0, R - L), h: Math.max(0, B - T) };
    }
    if (out.kind === KIND.INVALID) { this.meshQuad = null; return null; }
    const lo = out.kind === KIND.VALID ? out.localBL : [rect.xMin, rect.yMin], hi = out.kind === KIND.VALID ? out.localTR : [rect.xMax, rect.yMax];
    // the mesh: v0 BL, v1 TL, v2 TR, v3 BR (DynIllustRawImage's vertex order) on screen
    const q = [[lo[0], lo[1]], [lo[0], hi[1]], [hi[0], hi[1]], [hi[0], lo[1]]].map(([x, y]) => { const p = ri.toWorld(x, y); return camera.project(p[0], p[1], p[2]).slice(0, 2); });
    this.meshQuad = q;
    // the scene onto the RawImage's square: effect world (x, y) → screen bl + (x − x0)/S·(br − bl) + (y − y0)/S·(tl − bl)
    const cam = this.cam, S = 2 * cam.size;
    const ex = [(br[0] - bl[0]) / S, (br[1] - bl[1]) / S], ey = [(tl[0] - bl[0]) / S, (tl[1] - bl[1]) / S];
    const x0 = cam.cx - cam.size, y0 = cam.cy - cam.size;
    // skeleton px (y down) → effect world: (x·k·rs0, −y·k·rs1)
    const kx = cam.skelScale * cam.rootScale[0], ky = -cam.skelScale * cam.rootScale[1];
    const m = new P.Matrix(ex[0] * kx, ex[1] * kx, ey[0] * ky, ey[1] * ky,
      bl[0] - x0 * ex[0] - y0 * ey[0], bl[1] - x0 * ex[1] - y0 * ey[1]);
    const kc = rel ? Number(rel.char) || 1 : 1, kb = rel ? Number(rel.scene) || 1 : 1;
    const pv = rel && (kc !== 1 || kb !== 1) ? camera.project(rel.pivot[0], rel.pivot[1], rel.pivot[2]) : null;
    if (pv && kc !== 1) {
      // screen x' = pivot + kc · (x − pivot)
      m.a *= kc; m.b *= kc; m.c *= kc; m.d *= kc;
      m.tx = kc * m.tx + pv[0] * (1 - kc); m.ty = kc * m.ty + pv[1] * (1 - kc);
    }
    this.holder.transform.setFromMatrix(m);
    if (this.scene) this.scene.bgScale = pv && kb !== kc ? { k: kb / kc, x: pv[0], y: pv[1] } : null;
    // drawn only inside the mesh's bounding box (one pixel spare: the mesh samples the texture at its own pixels)
    const qx = q.map((p) => p[0]), qy = q.map((p) => p[1]);
    const L = Math.max(0, Math.floor(Math.min(...qx)) - 1), T = Math.max(0, Math.floor(Math.min(...qy)) - 1);
    const R = Math.min(W, Math.ceil(Math.max(...qx)) + 1), B = Math.min(H, Math.ceil(Math.max(...qy)) + 1);
    if (R <= L || B <= T) return null;
    const key = `${L},${T},${R},${B}`;
    if (this._maskKey !== key) { this.mask.clear().beginFill(0xffffff).drawRect(L, T, R - L, B - T).endFill(); this._maskKey = key; }
    const unity = DynIllustView.alphaMode === 'unity';
    if (this.scene) this.scene.unityAlpha = unity;
    // Blend One SrcAlpha among Pixi's blend modes (again after a context restore rebuilt the list)
    const bm = r.state.blendModes;
    if (!bm[BLEND_RT_DYN]) bm[BLEND_RT_DYN] = [r.gl.ONE, r.gl.SRC_ALPHA, r.gl.ZERO, r.gl.ONE];
    // the clear (this.clearer, inside the mask): the client's (0, 0, 0, 1), or the RenderTexture's own transparent one
    // the coverage mode uses (renderer.render with clear: its baseTexture.clear, premultiplied)
    const cc = this.clearColor;
    cc[0] = 0; cc[1] = 0; cc[2] = 0; cc[3] = unity ? 1 : 0;
    const bt = this.rt.baseTexture, gt = bt._glTextures[r.CONTEXT_UID], styled = !!gt && gt.dirtyStyleId === bt.dirtyStyleId;
    if (unity) this._unityBlend(() => r.render(this.root, { renderTexture: this.rt, clear: false }));
    else r.render(this.root, { renderTexture: this.rt, clear: false });
    // Pixi's render into a texture marks its sampler style changed as well (BaseTexture.update): this one's never
    // changes (no mipmaps), so its four texParameteri are not sent again every frame
    if (styled && !bt.mipmap) gt.dirtyStyleId = bt.dirtyStyleId;
    // the multisampled picture resolved into the texture (all of it: a resolve of only the sampled box rounds the
    // edges' samples differently on some implementations — SwiftShader ±1–2/255 —, so it is kept whole); the texture is
    // still bound after it (the lobby's render binds the screen next)
    if (this.multisample !== P.MSAA_QUALITY.NONE) r.framebuffer.blit();
    // the composite mesh: screen positions, UVs = the same positions in the screen-sized texture (uploaded when changed)
    const pos = this.mesh.geometry.getBuffer('aVertexPosition'), uv = this.mesh.geometry.getBuffer('aTextureCoord');
    let moved = false;
    for (let i = 0; i < 4; i++) {
      // (the buffers are float32: compared as such)
      const x = Math.fround(q[i][0]), y = Math.fround(q[i][1]), u = Math.fround(q[i][0] / W), v = Math.fround(q[i][1] / H);
      if (pos.data[i * 2] !== x || pos.data[i * 2 + 1] !== y) { pos.data[i * 2] = x; pos.data[i * 2 + 1] = y; moved = true; }
      if (uv.data[i * 2] !== u || uv.data[i * 2 + 1] !== v) { uv.data[i * 2] = u; uv.data[i * 2 + 1] = v; moved = true; }
    }
    if (moved || !this._uploaded) { pos.update(); uv.update(); this._uploaded = true; }
    this.mesh.shader.uniforms.uUnity = unity ? 1 : 0;
    this.mesh.shader.uniforms.uAlpha = this.alpha;
    this.mesh.state.blendMode = unity ? BLEND_RT_DYN : P.BLEND_MODES.NORMAL;
    return this.mesh;
  }

  /**
   * Pixi's blend modes while the skeleton draws into the texture, as Spine-Unity draws it with pmaVertexColors and the
   * Skeleton-AlphaSplit material (Blend One OneMinusSrcAlpha, Zero OneMinusSrcAlpha): Normal as that; Additive slots
   * have alpha 0 there (colour added, transmittance kept); Multiply / Screen slots are Normal without blend-mode
   * materials (the SkeletonDataAssets list none).
   */
  _unityBlend(fn) {
    const r = this.renderer, gl = r.gl, bm = r.state.blendModes, B = this.P.BLEND_MODES;
    const ids = [B.NORMAL, B.ADD, B.MULTIPLY, B.SCREEN];
    const saved = ids.map((i) => bm[i]);
    const normal = [gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE_MINUS_SRC_ALPHA];
    bm[B.NORMAL] = normal; bm[B.ADD] = [gl.ONE, gl.ONE, gl.ZERO, gl.ONE]; bm[B.MULTIPLY] = normal; bm[B.SCREEN] = normal;
    r.state.blendMode = -1;
    try { fn(); } finally {
      r.batch.flush();
      ids.forEach((i, k) => { bm[i] = saved[k]; });
      // unknown again: Pixi's next draw sets its blend mode in full
      r.state.blendMode = -1;
    }
  }

  /** Whether a screen point (CSS px) is on the RawImage (its rect: DynIllustRawImage keeps RawImage's raycast). */
  hit(x, y) {
    const q = this.rect;
    return !!q && x >= q.x && y >= q.y && x < q.x + q.w && y < q.y + q.h;
  }

  destroy() {
    if (this.gone) return;
    this.gone = true;
    try { this.scene?.destroy(); } catch { /* */ }
    try { this.root.destroy({ children: true }); } catch { /* */ }
    try { this.mesh?.parent?.removeChild(this.mesh); this.mesh?.destroy(); this.rt?.destroy(true); } catch { /* */ }
    for (const t of this.pages || []) try { t.destroy(); } catch { /* */ }
    this.ready = false;
  }
}

/** The adaptive framing (false: the Legacy strategy, RemoteConfig disableAdaptiveDynIllust; tests). */
DynIllustView.adaptive = true;
/** 'unity': the client's RenderTexture alpha and Blend One SrcAlpha; 'coverage': a premultiplied picture with coverage (tests). */
DynIllustView.alphaMode = 'unity';
