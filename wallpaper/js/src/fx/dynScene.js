// fx/dynScene.js — a 动态立绘 scene around its Spine: the client's
// dyn_illust prefab is one scene — the Spine (split into parts by SkeletonRenderSeparator), mesh layers and particle
// systems behind and in front of it, Animator clips, Torappu.Fx behaviours and BoneFollowers — shot by one orthographic
// camera (DynIllust `_cameraSize`, at the world origin, the root offset by its own position). The runtime of the
// effects (vfx/: Effect, FxGL) plays it in the prefab root's frame; the Spine parts are drawn between its layers, all
// sorted the Unity way.
//
// Specifics: no asset store (fx/library.js), the scene's own Animators of the action groups, the DynIllust
// actions as illust/dynActions.js applies them (`applyAction`: the _particles groups of the action SetActive(true) — a
// group that was off starts over — every other group SetActive(false); `trigger`: the action's Animator trigger to the
// `_animators`), Torappu.Fx.FxDelay inside the groups as the client runs it (disassembled: OnEnable, unless already
// waiting, deactivates its own GameObject and Invokes _DelayFunc after _delayTime, which activates it again; ForceToEnd
// activates it at once — so nested delays add up, and a delay counts from the moment its node becomes active in the
// hierarchy), `hideBehind` (the wallpaper's 「只显示人物」: the mesh layers sorted before the first
// Spine part are not drawn), `flip` for a Pixi RenderTexture target, and `unityAlpha` (the client's RenderTexture
// alpha, vfx/gl.js).
import { Effect } from '../vfx/effect.js';
import { FrameData } from '../vfx/geom.js';
import { sampleClip } from '../vfx/clips.js';
import { mat4InvertAffine, mat4Point, mat4Rotation, quatMul } from '../vfx/math.js';
import { store } from './library.js';
import { fxContext, fxBegin, fxEnd, acquireScene, releaseScene, dropFrameData, byUnityOrder } from './context.js';

/** The camera's distance behind the scene (an orthographic camera sorts by depth along its view). */
const FAR = 1e4;
let renderSeq = 0;

const centres = new Map();
function meshCentre(key) {
  let c = centres.get(key);
  if (c) return c;
  const p = store.mesh(key)?.positions;
  if (!p || p.length < 3) return null;
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i + 2 < p.length; i += 3) for (let k = 0; k < 3; k++) { const v = p[i + k]; if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; }
  c = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
  centres.set(key, c);
  return c;
}

function conj(q) { return [-q[0], -q[1], -q[2], q[3]]; }

export class DynScene {
  /** @param {any} P PIXI @param {any} scene loadSceneFile(…, prepareDyn) @param {any} spine a PIXI.spine.Spine */
  constructor(P, scene, spine) {
    this.P = P; this.s = scene; this.spine = spine;
    this.fx = new Effect(scene.def, { lib: store });
    this.fx.place({ pos: [0, 0, 0] });
    this.fx._matrices();
    this.time = 0;
    this.fd = new FrameData();
    this.vpm = new Float32Array(16);
    this.inv = new Float32Array(16);
    this.bones = scene.bones.map((b) => ({ ...b, ref: spine.skeleton?.findBone?.(b.bone) || null }));
    const camS = scene.camSize, k = 1 / scene.skelScale, rs = scene.rootScale || [1, 1, 1];
    const cx = -scene.rootPos[0], cy = -scene.rootPos[1];
    /** The camera centre in the effect's world (Unity units, y-up) and the official camera square in skeleton px (y-up). */
    this.camCentre = [cx, cy];
    this.frame = { x: (cx - camS) * k / rs[0], y: (cy - camS) * k / rs[1], width: 2 * camS * k / rs[0], height: 2 * camS * k / rs[1] };
    this.basis = { right: [1, 0, 0], up: [0, 1, 0], fwd: [0, 0, 1], pos: [cx, cy, -scene.rootPos[2] - FAR], h: 1, tanHalf: camS / FAR };
    this.stats = { fxDraws: 0, spineParts: 0, items: 0, particles: 0 };
    this.view = new P.Container();
    this.view._render = (r) => this.render(r);
    this.hideBehind = false;
    this.flip = false;
    this.unityAlpha = false;
    this.mounted = false;
    this.gone = false;
    this.renderer = null;
    // the action groups (off until their action) and the FxDelay nodes inside them, parents first: activeSelf, whether
    // waiting (m_isWaiting), the pending Invoke, active in the hierarchy last frame
    this.groups = scene.actions.map((a) => ({ ...a, delayed: [], on: false, at: 0 }));
    const def = scene.def;
    this.delays = [];
    for (const g of this.groups) {
      for (const [nd, d] of def.fxDelay) {
        if (!this._under(nd, g.node)) continue;
        const r = { node: nd, delay: d, group: g, root: nd === g.node, self: nd !== g.node, waiting: false, pendingAt: -1, hier: false };
        g.delayed.push(r); this.delays.push(r);
      }
    }
    this.delays.sort((a, b) => a.node - b.node);
    for (const r of this.delays) this._setSelf(r, r.self);
    // the driven Animators: their current state (the default first) and the time it began
    this.anim = scene.drive.map((d) => ({ d, clip: d.clip, speed: d.speed, state: null, t0: 0 }));
    this.action = -1;
    this.log = null;               // tests: [{ t, node, state }]
  }

  _under(i, root) {
    const par = this.s.def.parent;
    for (let n = i; n >= 0; n = par[n]) if (n === root) return true;
    return false;
  }

  /** Its textures and meshes on the renderer's GPU; false without WebGL2. */
  async preload(renderer) {
    if (this.gone) return false;
    this.renderer = renderer;
    const ok = await acquireScene(renderer, this.s);
    return ok && !this.gone;
  }

  /** The scene's view joins the container (after the Spine) and draws the Spine's slots from now on. */
  mount(container) {
    if (this.gone || this.mounted) return;
    container.addChild(this.view);
    this.spine.renderable = false;
    this.mounted = true;
  }

  /** A tracked FxDelay node's activeSelf into the effect (held off against vfx/effect.js's own FxDelay clock). */
  _setSelf(r, on) {
    r.self = on;
    this.fx.act[r.node] = on ? 1 : 0;
    this.fx.forcedOff[r.node] = on ? 0 : 1;
  }

  /**
   * DynIllust._ApplyAnimation's _particles loop: the groups of `action` SetActive(true) — one that was off starts over
   * (particles from scratch, its Animators from their default state, its FxDelay nodes waiting again) — every other
   * group SetActive(false), with `_fixFxDelay` after FxDelay.ForceToEnd on the group's own FxDelay [ASSUMED: the one on
   * the group's root node; the _particles entries keep it, the export lists only the node].
   */
  applyAction(action, fixFxDelay = false) {
    const fx = this.fx;
    this.action = action;
    for (const g of this.groups) {
      const rootDelay = g.delayed.find((r) => r.root) || null;
      if (g.action === action) {
        if (g.on) continue;
        g.on = true; g.at = this.time;
        if (rootDelay) this._setSelf(rootDelay, true); else fx.act[g.node] = 1;
      } else {
        if (fixFxDelay && rootDelay && !rootDelay.self) { rootDelay.pendingAt = -1; rootDelay.waiting = false; }
        g.on = false;
        if (rootDelay) this._setSelf(rootDelay, false); else fx.act[g.node] = 0;
      }
    }
  }

  /** FxDelay inside the groups, this frame (T: the time at its end): pending Invokes, then OnEnable on activation. */
  _delays(T) {
    const par = this.s.def.parent;
    for (const r of this.delays) {
      const p = par[r.node];
      if (r.pendingAt >= 0 && T >= r.pendingAt) {
        r.pendingAt = -1;
        // _DelayFunc: SetActive(true) while still waiting (its own OnEnable passes), then no longer waiting
        if (r.waiting) { this._setSelf(r, true); r.waiting = false; r.hier = p < 0 || this._activeInHierarchy(p); continue; }
      }
      const h = r.self && (p < 0 || this._activeInHierarchy(p));
      if (h && !r.hier && !r.waiting) {
        // OnEnable: off again, back after _delayTime
        r.waiting = true; this._setSelf(r, false); r.pendingAt = T + r.delay;
        r.hier = false;
        continue;
      }
      r.hier = h;
    }
  }

  /** Whether a node is active in the hierarchy (its own flag and every parent's) as of the last update. */
  _activeInHierarchy(i) {
    const fx = this.fx, par = this.s.def.parent;
    for (let n = i; n >= 0; n = par[n]) if (!fx.act[n] || fx.forcedOff[n]) return false;
    return true;
  }

  /**
   * The action's Animator trigger (s_animatorTriggerDict) to the active DynIllust `_animators`: SetTrigger only where
   * the controller has that trigger. The controllers' parameters and transitions are not exported: [ASSUMED] the
   * trigger exists when a state is named after the action (Special / Start / Interact; the Idle trigger → the default
   * state), and the transition is immediate, the state starting from its beginning.
   */
  trigger(action) {
    const key = ['idle', 'special', 'start', 'interact'][action];
    if (!key) return;
    for (const a of this.anim) {
      const d = a.d;
      if (!d.trig || !this._activeInHierarchy(d.node)) continue;
      let st = null;
      if (action === 0) st = { state: null, clip: d.clip, speed: d.speed };
      else st = d.states.find((x) => String(x.state).toLowerCase().includes(key)) || null;
      if (!st || st.clip == null) continue;
      a.clip = st.clip; a.speed = st.speed; a.state = st.state; a.t0 = this.time;
      if (this.log) this.log.push({ t: this.time, node: d.node, state: st.state || 'default', clip: this.fx.def.clips[st.clip]?.name });
    }
  }

  /** Advance by dt seconds — after spine.update(dt): the bone followers read this frame's bones. */
  update(dt) {
    const fx = this.fx;
    const sink = fx._sink();
    const T = this.time + dt;
    // the driven Animators: their state's clip from the time it began (a looping clip loops, a one-shot holds its end)
    for (const a of this.anim) {
      if (a.clip == null) continue;
      const c = fx.def.clips[a.clip];
      if (c) sampleClip(c, (T - a.t0) * a.speed, sink);
    }
    this._delays(T);
    this._follow();
    fx.update(dt);
    this.time = T;
    let n = 0;
    for (const sy of fx.sys) if (sy) n += sy.count;
    this.stats.particles = n;
  }

  /** BoneFollower (Spine-Unity, world-space branch): the node at the bone's world position, turned by its world angle. */
  _follow() {
    const fx = this.fx, L = fx.loc, k = this.s.skelScale, rs = this.s.rootScale || [1, 1, 1];
    for (const b of this.bones) {
      const bone = b.ref;
      if (!bone) continue;
      const i = b.node, o = i * 10, cw = fx.world[i];
      const wx = b.xy ? bone.worldX * k * rs[0] : cw[12], wy = b.xy ? -bone.worldY * k * rs[1] : cw[13], wz = b.z ? 0 : cw[14];
      const p = fx.def.parent[i];
      if (p >= 0) {
        mat4InvertAffine(fx.world[p], this.inv);
        const lp = mat4Point(this.inv, wx, wy, wz, [0, 0, 0]);
        L[o] = lp[0]; L[o + 1] = lp[1]; L[o + 2] = lp[2];
      } else { L[o] = wx; L[o + 1] = wy; L[o + 2] = wz; }
      if (b.rot) {
        const m = bone.matrix;
        let a = Math.atan2(-m.b, m.a);
        if (b.scale && bone.scaleX < 0) a += Math.PI;
        const q = [0, 0, Math.sin(a / 2), Math.cos(a / 2)];
        const local = p >= 0 ? quatMul(conj(mat4Rotation(fx.world[p])), q) : q;
        L[o + 3] = local[0]; L[o + 4] = local[1]; L[o + 5] = local[2]; L[o + 6] = local[3];
      }
      L[o + 7] = b.scale ? bone.scaleX : 1; L[o + 8] = (b.scale ? bone.scaleY : 1) * (b.flip ? Math.sign((this.spine.skeleton?.scaleX || 1) * (this.spine.skeleton?.scaleY || 1)) || 1 : 1); L[o + 9] = 1;
    }
  }

  /** The effect's world (÷ the root's scale = the Spine frame) → clip space through the Spine's world transform. */
  _vp(renderer) {
    const pm = renderer.projection.projectionMatrix, wt = this.spine.worldTransform;
    const a = pm.a * wt.a + pm.c * wt.b, b = pm.b * wt.a + pm.d * wt.b;
    const c = pm.a * wt.c + pm.c * wt.d, d = pm.b * wt.c + pm.d * wt.d;
    const tx = pm.a * wt.tx + pm.c * wt.ty + pm.tx, ty = pm.b * wt.tx + pm.d * wt.ty + pm.ty;
    const rs = this.s.rootScale || [1, 1, 1], kx = 1 / this.s.skelScale / rs[0], ky = 1 / this.s.skelScale / rs[1], m = this.vpm;
    m[0] = a * kx; m[1] = b * kx; m[2] = 0; m[3] = 0;
    m[4] = -c * ky; m[5] = -d * ky; m[6] = 0; m[7] = 0;
    m[8] = 0; m[9] = 0; m[10] = 1 / 1000; m[11] = 0;
    m[12] = tx; m[13] = ty; m[14] = 0; m[15] = 1;
    return m;
  }

  /** The Spine parts as sort items: slot ranges of the draw order cut before each separator slot. */
  _parts() {
    const s = this.s, sk = this.spine.skeleton, n = this.spine.children.length;
    const cuts = [];
    if (s.sepSlots.length && s.parts.length > 1 && sk?.drawOrder) {
      for (const name of s.sepSlots) { const i = sk.drawOrder.findIndex((sl) => sl?.data?.name === name); if (i > 0) cuts.push(i); }
      cuts.sort((x, y) => x - y);
    }
    const edges = [0, ...cuts.slice(0, s.parts.length - 1), n];
    const out = [];
    const P = this.basis.pos;
    for (let k = 0; k < edges.length - 1; k++) {
      const p = s.parts[k], w = this.fx.world[p.node];
      out.push({ part: 'spine', from: edges[k], to: edges[k + 1], layer: p.layer, order: p.order, queue: 3000, dist: w[14] - P[2], seq: 0 });
    }
    return out;
  }

  _slots(renderer, from, to) {
    const ch = this.spine.children;
    for (let i = from; i < to && i < ch.length; i++) ch[i].render(renderer);
  }

  render(renderer) {
    const c = fxContext(renderer);
    if (!c) { this._slots(renderer, 0, this.spine.children.length); return; }
    const vp = this._vp(renderer), basis = this.basis;
    // the wallpaper's 立绘背景大小: the scene's background (the mesh layers before the first Spine part) by bgScale.k
    // about its pivot (render-target px), relative to the skeleton: the same clip-space scaling after vp
    let vpBg = null;
    const bs = this.bgScale;
    if (bs && bs.k !== 1) {
      const pm = renderer.projection.projectionMatrix, k = bs.k;
      const px = pm.a * bs.x + pm.c * bs.y + pm.tx, py = pm.b * bs.x + pm.d * bs.y + pm.ty;
      vpBg = this.vpBg || (this.vpBg = new Float32Array(16));
      vpBg.set(vp);
      for (const c of [0, 4, 8, 12]) { vpBg[c] = k * vp[c]; vpBg[c + 1] = k * vp[c + 1]; }
      vpBg[12] += px * (1 - k); vpBg[13] += py * (1 - k);
    }
    const fd = this.fd;
    fd.reset();
    const items = [];
    let seq = 0;
    const P = basis.pos, W = this.fx.world;
    this.fx.gather(basis, (e) => {
      const w = W[e.node];
      if (w) {
        const dx = w[12] - P[0], dy = w[13] - P[1], dz = w[14] - P[2];
        const cc = e.part === 'mesh' && e.meshKey ? meshCentre(e.meshKey) : null;
        const z = cc ? w[2] * cc[0] + w[6] * cc[1] + w[10] * cc[2] + w[14] : w[14];
        e.dist = (z - P[2]) + Math.round((e.dist - Math.sqrt(dx * dx + dy * dy + dz * dz)) * 1e6) / 1e6;
      }
      e.seq = seq++; items.push(e);
    });
    const parts = this._parts();
    for (const p of parts) { p.seq = seq++; items.push(p); }
    items.sort(byUnityOrder);
    // the scene's own background: the mesh layers before the first Spine part — 「只显示人物」 leaves them out,
    // 立绘背景大小 scales them (vpBg)
    const first = items.findIndex((e) => e.part === 'spine');
    for (let i = 0; i < items.length; i++) { const e = items[i]; e.bg = i < first && (e.part === 'mesh' || e.part === 'skinned'); }
    let list0 = items;
    if (this.hideBehind && first > 0) list0 = items.filter((e) => !e.bg);
    const frameNo = this.frameNo = (this.frameNo || 0) + 1;
    const list = [];
    let prev = null;
    for (const e of list0) {
      if (e.part === 'spine') { list.push(e); prev = null; continue; }
      const r = e.effect.build(e, basis, fd, frameNo);
      if (!r || !r.count) continue;
      e.kind = r.kind; e.first = r.first; e.count = r.count;
      if (prev && prev.mat === e.mat && prev.kind === e.kind && !prev.ov && !e.ov && prev.meshKey === e.meshKey && prev.submesh === e.submesh
        && prev.bg === e.bg && prev.first + prev.count === e.first) { prev.count += e.count; continue; }
      list.push(e);
      prev = e;
    }
    const st = this.stats;
    st.items = items.length; st.fxDraws = 0; st.spineParts = 0;
    const d0 = c.glr.stats.draws;
    const renderId = ++renderSeq;
    // one GL hand-over per run of effect draws (fx/context.js fxBegin / fxEnd); the frame's geometry uploaded and
    // the depth cleared (inside the mask's scissor, as before) at the first — the Spine draws no depth before it
    const fv = renderer.framebuffer.viewport, viewport = [fv.x, fv.y, fv.width, fv.height];
    let run = [], runBg = false, open = false, uploaded = false;
    const flush = () => {
      if (!run.length) return;
      if (!open) { fxBegin(renderer, c); open = true; }
      try {
        if (!uploaded) {
          uploaded = true;
          c.glr.uploadFrame(fd, list);
          if (this.s.writesDepth && c.glr.hasDepth) c.glr.clearDepth();
        }
        c.glr.draw(run, { vp: runBg && vpBg ? vpBg : vp, cam: basis.pos, time: this.fx.time, half: false, pass: ++c.pass, renderId, flip: this.flip, unityAlpha: this.unityAlpha, viewport });
      } catch (err) {
        if (!this._warned) { this._warned = true; console.error('[dynfx] draw failed', err); }
      }
      run = [];
    };
    const close = () => { if (open) { open = false; fxEnd(renderer, c); } };
    for (const e of list) {
      if (e.part === 'spine') { flush(); close(); this._slots(renderer, e.from, e.to); st.spineParts++; continue; }
      if (run.length && runBg !== !!e.bg && vpBg) flush();
      runBg = !!e.bg; run.push(e);
    }
    flush();
    close();
    st.fxDraws = c.glr.stats.draws - d0;
  }

  destroy() {
    if (this.gone) return;
    this.gone = true;
    if (this.mounted) this.spine.renderable = true;
    try { this.view.destroy(); } catch { /* */ }
    this.fx.kill();
    if (this.renderer) { dropFrameData(this.renderer, this.fd); releaseScene(this.renderer, this.s); }
  }
}
