// lobby/lobby.js — the lobby's front view drawn the client's way: the perspective camera (lobby/camera.js) with the
// mouse parallax, the world-space canvases (panel_background −20, player_container −15, front_canvas's illustration
// 0) and the background's effect renderers in one list sorted like Unity's transparent queue (sorting layer, order in
// layer, render queue, then back to front by distance from the camera), the canvases as Pixi meshes of their projected
// corners, the effects drawn by FxGL with the camera's V and P between them.
import { FrameData } from '../vfx/geom.js';
import { layout, frontCamera, pixiVp, Gyro, FOV } from './camera.js';
import { fxContext, fxBegin, fxEnd, byUnityOrder } from '../fx/context.js';

let renderSeq = 0;
const TAN_HALF = Math.tan((FOV / 2) * Math.PI / 180);

/**
 * The wallpaper's 立绘大小: panel_illustration scaled by s about the point of its plane at the bottom edge of the
 * view (the camera at rest), above its own centre — a smaller illustration stays standing on the screen's bottom
 * (its cut-off lower edge stays below it). s = 1: the panel as it is.
 */
/** The wallpaper's 立绘位置: the panel (and its scaling pivot) moved by x, y screen heights (x right, y down) in its
 * own plane (the camera at rest). */
export function movedPanel(p, x, y) {
  if (!x && !y) return p;
  const k = 2 * p.pos[2] * TAN_HALF, dx = x * k, dy = -y * k;
  return { ...p, pos: [p.pos[0] + dx, p.pos[1] + dy, p.pos[2]], pivot: p.pivot ? [p.pivot[0] + dx, p.pivot[1] + dy, p.pivot[2]] : p.pivot };
}

export function scaledPanel(p, s) {
  const pivot = [p.pos[0], -p.pos[2] * TAN_HALF, p.pos[2]];
  if (s === 1) return { ...p, pivot };
  return { ...p, pos: [pivot[0] + s * (p.pos[0] - pivot[0]), pivot[1] + s * (p.pos[1] - pivot[1]), p.pos[2]], scale: p.scale * s, pivot };
}

export class Lobby {
  constructor(P, renderer) {
    this.P = P; this.renderer = renderer;
    this.stage = new P.Container();
    this.holder = new P.Container();     // planes: transforms updated, drawn by the sort below
    this.holder.renderable = false;
    this.view = new P.Container();
    this.view._render = (r) => this._render(r);
    this.stage.addChild(this.holder, this.view);
    this.gyro = new Gyro();
    this.bg = null;
    this.illust = null;
    this.fd = new FrameData();
    this.time = 0;
    this.stats = { items: 0, fxDraws: 0, particles: 0 };
    this.camera = null;
    this.lay = null;
    // 立绘大小 / 立绘背景大小 (the wallpaper's own): the illustration and a dynamic one's scene background
    this.illustScale = 1;
    this.sceneScale = 1;
    this.illustX = 0;        // 立绘位置 (screen heights)
    this.illustY = 0;
  }

  setBackground(bg) { const old = this.bg; this.bg = bg; if (old && old !== bg) old.destroy(); }
  setIllust(v) { const old = this.illust; this.illust = v; if (old && old !== v) old.destroy(); }

  /** Advance everything by dt seconds. */
  update(dt) {
    this.time += dt;
    this.gyro.update(dt);
    this.bg?.update(dt);
    this.illust?.update(dt);
  }

  /** This frame's camera and layout for the w × h view (CSS px). */
  frame(w, h) {
    this.lay = layout(w, h);
    this.camera = frontCamera(this.gyro.cam, this.gyro.aim, w, h);
    return this.camera;
  }

  render() {
    const r = this.renderer, w = r.screen.width, h = r.screen.height;
    const cam = this.frame(w, h), lay = this.lay;
    const items = [];
    const push = (it) => items.push({ part: 'canvas', layer: 0, order: it.order, queue: 3000, dist: dist(cam.basis.pos, it.centre), seq: 0, draw: it.draw });
    if (this.bg?.ready) for (const it of this.bg.place(cam, lay)) push(it);
    const il = this.illust;
    if (il?.ready) {
      const sc = Number(this.illustScale) || 1;
      if (il.render) {
        // the RawImage framed for the larger of the two, the skeleton and the scene background inside it relative to that
        const ss = Number(this.sceneScale) || 1, smax = Math.max(sc, ss);
        const panel = movedPanel(scaledPanel(lay.illustPanel, smax), this.illustX, this.illustY);
        const sprite = il.render(cam, panel, { char: sc / smax, scene: ss / smax, pivot: panel.pivot });
        const c = panel.pos;
        if (sprite) push({ order: 0, centre: c, draw: (rd) => { sprite.worldAlpha = 1; sprite.render(rd); } });
      } else {
        const plane = il.place(cam, movedPanel(scaledPanel(lay.illustPanel, sc), this.illustX, this.illustY));
        if (plane) push({ order: 0, centre: plane.center.slice(), draw: (rd) => plane.draw(rd) });
      }
    }
    this.items = items;
    r.render(this.stage);
  }

  _render(renderer) {
    const cam = this.camera, basis = cam.basis;
    const items = this.items || [];
    let seq = 0;
    for (const it of items) it.seq = seq++;
    let particles = 0;
    if (this.bg?.ready) for (const f of this.bg.fx) {
      f.gather(basis, (e) => { e.seq = seq++; items.push(e); });
      for (const s of f.fx.sys) if (s) particles += s.count;
    }
    items.sort(byUnityOrder);
    const c = fxContext(renderer);
    const fd = this.fd;
    fd.reset();
    const list = [];
    let prev = null;
    const frameNo = this.frameNo = (this.frameNo || 0) + 1;
    for (const e of items) {
      if (e.part === 'canvas') { list.push(e); prev = null; continue; }
      if (!c) continue;
      const res = e.effect.build(e, basis, fd, frameNo);
      if (!res || !res.count) continue;
      e.kind = res.kind; e.first = res.first; e.count = res.count;
      if (prev && prev.mat === e.mat && prev.kind === e.kind && !prev.ov && !e.ov && prev.meshKey === e.meshKey && prev.submesh === e.submesh
        && prev.first + prev.count === e.first) { prev.count += e.count; continue; }
      list.push(e);
      prev = e;
    }
    const vp = c ? pixiVp(renderer, cam) : null;
    const renderId = ++renderSeq;
    const d0 = c ? c.glr.stats.draws : 0;
    // one GL hand-over per run of effect draws (fx/context.js fxBegin / fxEnd), the frame's geometry uploaded at the
    // first. Each canvas keeps its own batch (flushed after it): canvases one after another in one batch drew the same
    // pixels with fewer calls but cost the GPU process far more on SwiftShader
    const fv = renderer.framebuffer.viewport, viewport = [fv.x, fv.y, fv.width, fv.height];
    let run = [], open = false, uploaded = false;
    const flush = () => {
      if (!run.length) return;
      if (!open) { fxBegin(renderer, c); open = true; }
      try {
        if (!uploaded) { uploaded = true; c.glr.uploadFrame(fd, list); }
        c.glr.draw(run, { vp, view: cam.view, cam: basis.pos, time: this.time, half: false, pass: ++c.pass, renderId, flip: false, viewport });
      } catch (err) {
        if (!this._warned) { this._warned = true; console.error('[lobby] fx draw failed', err); }
      }
      run = [];
    };
    const close = () => { if (open) { open = false; fxEnd(renderer, c); } };
    for (const e of list) {
      if (e.part === 'canvas') { flush(); close(); e.draw(renderer); renderer.batch.flush(); } else run.push(e);
    }
    flush();
    close();
    this.stats.items = items.length;
    this.stats.fxDraws = c ? c.glr.stats.draws - d0 : 0;
    this.stats.particles = particles;
  }
}

function dist(a, b) { const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2]; return Math.sqrt(dx * dx + dy * dy + dz * dz); }
