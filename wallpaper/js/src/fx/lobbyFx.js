// fx/lobbyFx.js — one of a background's effect prefabs (HomeBackgroundAssetsWrapper effectFront / effectBg /
// effectCamera) playing in the lobby: instantiated under its holder — effect_holder_front at the front view's
// origin (world), effect_holder_background at panel_background's pivot (it moves with the screen-ratio layout),
// effect_holder_camera on front_camera (it moves and turns with the camera). Drawn with the lobby camera's matrices,
// its renderers sorted with the canvases (lobby/lobby.js).
import { Effect } from '../vfx/effect.js';
import { sampleClip } from '../vfx/clips.js';
import { quatMul, quatRotate } from '../vfx/math.js';
import { store, loadSceneFile } from './library.js';
import { prepareLobby } from './prepare.js';
import { acquireScene, releaseScene } from './context.js';

export class LobbyFx {
  /** @param {'front'|'bg'|'camera'} holder */
  constructor(scene, holder) {
    this.s = scene; this.holder = holder;
    this.fx = new Effect(scene.def, { lib: store });
    this.time = 0;
    this.renderer = null;
    this.gone = false;
    // the forms' clip (UIAnimationClipHolder): held at the current form's time, played forward to the next form's
    this.formT = null; this.formTo = null;
  }

  /**
   * The background's form k of n. [ASSUMED] (the HomeDisplayMultiFormTimelineHandler timeline was not read): the
   * clip holds form k at length·((k + 1) mod n)/n — 星迹: form 1 (night, 0 h / 18 h) at 5 s, form 2 (day) at 0 s, the
   * clip's keys being day at 0 / 10 s and night at 5 s — and a change plays the clip forward to the new form's time.
   */
  setForm(k, n, animate) {
    const ci = this.s.formClip;
    if (ci == null) return;
    const c = this.fx.def.clips[ci], L = c?.length || 0;
    if (!L) return;
    const t = L * ((k + 1) % Math.max(1, n)) / Math.max(1, n);
    if (!animate || this.formT === null) { this.formT = t; this.formTo = t; } else this.formTo = t;
  }

  static async load(path, holder, renderer, layerValue) {
    const scene = await loadSceneFile(path, (desc) => prepareLobby(desc, layerValue));
    const f = new LobbyFx(scene, holder);
    f.renderer = renderer;
    await acquireScene(renderer, scene);
    return f;
  }

  /** Put the root under its holder for this frame's camera and layout. */
  place(camera, lay) {
    const rp = this.s.rootPos;
    if (this.holder === 'camera') {
      const q = camera.rot, p = camera.basis.pos;
      const o = quatRotate(q, rp, [0, 0, 0]);
      this.fx.place({ pos: [p[0] + o[0], p[1] + o[1], p[2] + o[2]], rootRot: quatMul(q, this.s.rootRot || [0, 0, 0, 1]) });
    } else if (this.holder === 'bg') {
      const c = lay.bgPanel.pos;
      this.fx.place({ pos: [c[0] + rp[0], c[1] + rp[1], c[2] + rp[2]] });
    } else this.fx.place({ pos: rp.slice() });
  }

  update(dt) {
    const T = this.time + dt, fx = this.fx, sink = fx._sink();
    for (const d of this.s.drive) {
      const c = fx.def.clips[d.clip];
      if (c) sampleClip(c, T * d.speed, sink);
    }
    if (this.s.formClip != null && this.formT !== null) {
      const c = fx.def.clips[this.s.formClip], L = c.length;
      if (this.formT !== this.formTo) {
        // forward, wrapping at the clip's end
        const ahead = ((this.formTo - this.formT) % L + L) % L;
        if (ahead <= dt) this.formT = this.formTo; else this.formT = (this.formT + dt) % L;
      }
      // the end of a loop is its start (t = L would wrap to 0 in a looping clip anyway)
      sampleClip(c, Math.min(this.formT, L - 1e-4), sink);
    }
    fx.update(dt);
    this.time = T;
  }

  gather(basis, sink) { this.fx.gather(basis, sink); }

  destroy() {
    if (this.gone) return;
    this.gone = true;
    this.fx.kill();
    if (this.renderer) releaseScene(this.renderer, this.s);
  }
}
