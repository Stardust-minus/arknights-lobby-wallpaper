// illust/staticIllust.js — a static illustration in the lobby: the illust_<id> prefab is one UGUI Image under
// panel_illustration, its RectTransform (anchors at the centre) the home page's DEFAULT layout
// (UICharIllustInfoCache records the prefab's layout when it loads). With m_PreserveAspect the sprite is fitted inside
// the rect around its pivot (Image.PreserveSpriteAspectRatio).
import { Plane } from '../lobby/plane.js';
import { loadPixiTexture } from '../util/load.js';

const v2 = (v, d) => (Array.isArray(v) ? [Number(v[0]) || 0, Number(v[1]) || 0] : v && typeof v === 'object' ? [Number(v.x) || 0, Number(v.y) || 0] : d);

export class StaticIllustView {
  /** @param {any} P @param {any} holder @param {any} s catalog `static` */
  constructor(P, holder, s) {
    this.P = P; this.holder = holder; this.s = s;
    this.ready = false; this.gone = false;
  }

  async load() {
    const tex = await loadPixiTexture(this.P, this.s.img, { pma: !!this.s.pma, mipmap: true });
    if (this.gone) { tex.destroy(true); return false; }
    this.tex = tex;
    this.plane = new Plane(this.P, this.holder, tex);
    const s = this.s;
    let size = v2(s.size, [tex.width, tex.height]);
    const pos = v2(s.pos, [0, 0]);
    const pivot = v2(s.pivot, [0.5, 0.5]);
    // the root's own scale (0.9998 on 阿米娅 _1) scales the rect around its pivot
    const scale = Array.isArray(s.scale) ? [Number(s.scale[0]) || 1, Number(s.scale[1]) || 1] : [Number(s.scale) || 1, Number(s.scale) || 1];
    size = [size[0] * scale[0], size[1] * scale[1]];
    // the rect's centre from its pivot
    let cx = pos[0] + (0.5 - pivot[0]) * size[0], cy = pos[1] + (0.5 - pivot[1]) * size[1];
    let w = size[0], h = size[1];
    if (s.preserveAspect) {
      const sr = s.spriteRect ? v2([s.spriteRect.w ?? s.spriteRect.width ?? s.spriteRect[2], s.spriteRect.h ?? s.spriteRect.height ?? s.spriteRect[3]], [tex.width, tex.height]) : [tex.width, tex.height];
      const ra = sr[0] / sr[1], rr = w / h;
      if (ra > rr) { const nh = w / ra; cy += (h - nh) * (pivot[1] - 0.5); h = nh; } else { const nw = h * ra; cx += (w - nw) * (pivot[0] - 0.5); w = nw; }
    }
    this.local = { c: [cx, cy], w, h };
    this.ready = true;
    return true;
  }

  /** The plane for this frame's camera and panel (layout().illustPanel). */
  place(camera, panel) {
    if (!this.ready) return null;
    const k = panel.scale, l = this.local;
    this.plane.place(camera, [panel.pos[0] + k * l.c[0], panel.pos[1] + k * l.c[1], panel.pos[2]], k * l.w, k * l.h);
    return this.plane;
  }

  /** Whether a screen point is on the picture (its projected bounding box). */
  hit(x, y) {
    const v = this.plane?.mesh.geometry.getBuffer('aVertexPosition').data;
    if (!v) return false;
    return x >= Math.min(v[0], v[6]) && x <= Math.max(v[2], v[4]) && y >= Math.min(v[1], v[3]) && y <= Math.max(v[5], v[7]);
  }

  update() {}

  destroy() {
    if (this.gone) return;
    this.gone = true;
    this.plane?.destroy();
    this.tex?.destroy(true);
    this.ready = false;
  }
}
