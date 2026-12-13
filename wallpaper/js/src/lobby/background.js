// lobby/background.js — a lobby background (HomeBackgroundAssetsWrapper): panel_background's two halves (img_holder:
// left anchors 0–0.5, right 0.5–1), the form shown and the one before it (prev_form_img_bg_*, under to_form whose
// CanvasGroup fades the new form in: HomeBackgroundMultiFormImageHandler / HomeDisplayMultiFormTimelineHandler), the
// 博士 figure (playerView under player_container, its own canvas at order −15), and the three effect prefabs.
// Forms with a time rule (bg_lonetrail_1, volcano: 0 h, 6 h, 18 h) follow the local clock.
import { Plane } from './plane.js';
import { loadPixiTexture } from '../util/load.js';
import { LobbyFx } from '../fx/lobbyFx.js';

/** The form fade-in. [ASSUMED] about 1 s (the timeline's to_form track was not read). */
export const FORM_FADE = 1.0;

const v2 = (v, d) => (Array.isArray(v) ? [Number(v[0]) || 0, Number(v[1]) || 0] : v && typeof v === 'object' ? [Number(v.x) || 0, Number(v.y) || 0] : d);

/** The form a time rule gives for a local time (the last rule whose hour has come; before the first: the last one). */
export function formAt(bg, date = new Date()) {
  const rules = Array.isArray(bg.timeRule) ? bg.timeRule.slice().sort((a, b) => a.startHour - b.startHour) : null;
  if (!rules || !rules.length) return bg.forms?.[0]?.id || null;
  const h = date.getHours() + date.getMinutes() / 60;
  let f = rules[rules.length - 1].form;
  for (const r of rules) if (h >= r.startHour) f = r.form;
  return f;
}

export class Background {
  constructor(P, renderer, holder, bg, o = {}) {
    this.P = P; this.renderer = renderer; this.holder = holder; this.bg = bg; this.o = o;
    this.forms = new Map();   // form id → { left, right } textures
    this.form = null;
    this.prev = null;
    this.fade = 1;
    this.fx = [];
    this.ready = false; this.gone = false;
  }

  async _formTex(id) {
    let f = this.forms.get(id);
    if (f) return f;
    const form = this.bg.forms.find((x) => x.id === id) || this.bg.forms[0];
    const [left, right] = await Promise.all([loadPixiTexture(this.P, form.left, { mipmap: true }), loadPixiTexture(this.P, form.right, { mipmap: true })]);
    f = { id: form.id, left, right, music: form.music };
    this.forms.set(form.id, f);
    return f;
  }

  async load() {
    const P = this.P, bg = this.bg;
    const fid = formAt(bg);
    const jobs = [this._formTex(fid)];
    if (bg.player?.img) jobs.push(loadPixiTexture(P, bg.player.img, { mipmap: true }).then((t) => { this.playerTex = t; }));
    const fxJobs = [];
    for (const [k, holder] of [['bg', 'bg'], ['front', 'front'], ['camera', 'camera']]) {
      const path = bg.effects?.[k];
      if (path) fxJobs.push(LobbyFx.load(path, holder, this.renderer, this.o.layerValue).then((f) => f, (e) => { console.warn('[bg] effect failed', path, e?.message || e); return null; }));
    }
    const [form] = await Promise.all(jobs);
    this.fx = (await Promise.all(fxJobs)).filter(Boolean);
    if (this.gone) { this.destroy(); return false; }
    this.form = form;
    this._fxForm(false);
    this.left = new Plane(P, this.holder, form.left);
    this.right = new Plane(P, this.holder, form.right);
    this.prevLeft = new Plane(P, this.holder, form.left);
    this.prevRight = new Plane(P, this.holder, form.right);
    this.prevLeft.visible = this.prevRight.visible = false;
    if (this.playerTex) this.player = new Plane(P, this.holder, this.playerTex);
    this.ready = true;
    return true;
  }

  _fxForm(animate) {
    const forms = this.bg.forms || [];
    const k = Math.max(0, forms.findIndex((f) => f.id === this.form.id));
    for (const f of this.fx) f.setForm(k, forms.length, animate);
  }

  /** The current form's music id. */
  get music() { return this.form?.music || this.bg.forms?.[0]?.music || null; }

  /** Follow the time rule (call every so often); resolves true when the form changed. */
  async checkForm(date) {
    if (!this.ready || !Array.isArray(this.bg.timeRule)) return false;
    const id = formAt(this.bg, date);
    if (id === this.form.id || this._switching) return false;
    this._switching = true;
    try {
      const next = await this._formTex(id);
      if (this.gone) return false;
      this.prev = this.form; this.form = next; this.fade = 0;
      this.prevLeft.texture = this.prev.left; this.prevRight.texture = this.prev.right;
      this.prevLeft.visible = this.prevRight.visible = true;
      this.left.texture = next.left; this.right.texture = next.right;
      this._fxForm(true);
      return true;
    } finally { this._switching = false; }
  }

  update(dt) {
    if (!this.ready) return;
    if (this.fade < 1) {
      this.fade = Math.min(1, this.fade + dt / FORM_FADE);
      if (this.fade >= 1) { this.prevLeft.visible = this.prevRight.visible = false; this.prev = null; }
    }
    for (const f of this.fx) f.update(dt);
  }

  /**
   * Planes for this frame. Returns the canvas items: [{ order, centre, draw }] (panel_background's canvas at −20 with
   * its images in hierarchy order, player_container's at −15).
   */
  place(camera, lay) {
    if (!this.ready) return [];
    const p = lay.bgPanel, W = p.size[0], H = p.size[1], c = p.pos;
    for (const [l, r] of [[this.prevLeft, this.prevRight], [this.left, this.right]]) {
      // the previous form's halves are hidden but while a form fades in (Plane.draw skips them): not placed either
      if (!l.visible && !r.visible) continue;
      l.place(camera, [c[0] - W / 4, c[1], c[2]], W / 2, H);
      r.place(camera, [c[0] + W / 4, c[1], c[2]], W / 2, H);
    }
    this.left.alpha = this.right.alpha = this.fade;
    const items = [{ order: -20, centre: c, draw: (rd) => { this.prevLeft.draw(rd); this.prevRight.draw(rd); this.left.draw(rd); this.right.draw(rd); } }];
    if (this.player) {
      const pl = this.bg.player, pos = v2(pl.pos, [0, 0]), size = v2(pl.size, [this.playerTex.width, this.playerTex.height]);
      const sc = Array.isArray(pl.scale) ? pl.scale : typeof pl.scale === 'number' ? [pl.scale, pl.scale] : [1, 1];
      const piv = v2(pl.pivot, [0.5, 0.5]);
      const w = size[0] * sc[0], h = size[1] * sc[1];
      const pc = [c[0] + pos[0] + (0.5 - piv[0]) * w, c[1] + pos[1] + (0.5 - piv[1]) * h, c[2]];
      this.player.place(camera, pc, w, h);
      items.push({ order: -15, centre: pc, draw: (rd) => this.player.draw(rd) });
    }
    for (const f of this.fx) f.place(camera, lay);
    return items;
  }

  destroy() {
    this.gone = true;
    for (const f of this.fx) f.destroy();
    this.fx = [];
    for (const pl of [this.left, this.right, this.prevLeft, this.prevRight, this.player]) pl?.destroy();
    for (const f of this.forms.values()) { f.left.destroy(true); f.right.destroy(true); }
    this.forms.clear();
    this.playerTex?.destroy(true);
    this.ready = false;
  }
}
