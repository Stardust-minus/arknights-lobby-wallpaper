// fx/library.js — the files of the effect scenes (the lobby's effectFront / effectBg / effectCamera and the 动态立绘
// scenes), in this format: { format: 'dyn-scene', version: 1, key, prefab, textures:
// { key: { path, w, h, wrapU?, wrapV?, filter?, mips? } }, meshes: { key: path } }. Keys are content-addressed (one key
// = one file), shared by every scene. What vfx/ needs of a library: mesh(key) (Effect, FxGL) and texture(key)
// (FxGL), synchronous once loaded; release / forgetGpu after an upload. Loads go through util/load.js (XHR: file://).
import { compileEffect } from '../vfx/effect.js';
import { assetUrl, loadJson, loadBitmap } from '../util/load.js';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Unity's built-in meshes. */
export function builtinMesh(name) {
  if (name === 'Quad') {
    return { positions: [-0.5, -0.5, 0, 0.5, -0.5, 0, -0.5, 0.5, 0, 0.5, 0.5, 0], normals: [0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1],
      uv0: [0, 0, 1, 0, 0, 1, 1, 1], submeshes: [[0, 3, 1, 3, 0, 2]] };
  }
  if (name === 'Plane') {
    const P = [], N = [], U = [], I = [];
    for (let j = 0; j <= 10; j++) for (let i = 0; i <= 10; i++) { P.push(5 - i, 0, 5 - j); N.push(0, 1, 0); U.push(i / 10, j / 10); }
    for (let j = 0; j < 10; j++) for (let i = 0; i < 10; i++) { const a = j * 11 + i; I.push(a, a + 11, a + 1, a + 1, a + 11, a + 12); }
    return { positions: P, normals: N, uv0: U, submeshes: [I] };
  }
  if (name === 'Cube') {
    const P = [], N = [], U = [], I = [];
    const faces = [[0, 0, 1], [0, 0, -1], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0]];
    for (const n of faces) {
      const u = Math.abs(n[1]) === 1 ? [1, 0, 0] : [0, 1, 0];
      const v = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]];
      const b = P.length / 3;
      for (const [a, c] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
        P.push((n[0] + u[0] * a + v[0] * c) / 2, (n[1] + u[1] * a + v[1] * c) / 2, (n[2] + u[2] * a + v[2] * c) / 2);
        N.push(...n); U.push((a + 1) / 2, (c + 1) / 2);
      }
      I.push(b, b + 2, b + 1, b + 1, b + 2, b + 3);
    }
    return { positions: P, normals: N, uv0: U, submeshes: [I] };
  }
  if (name === 'Sphere') {
    const P = [], N = [], U = [], I = [], R = 12, S = 24;
    for (let j = 0; j <= R; j++) for (let i = 0; i <= S; i++) {
      const th = (j / R) * Math.PI, ph = (i / S) * Math.PI * 2;
      const x = Math.sin(th) * Math.cos(ph), y = Math.cos(th), z = Math.sin(th) * Math.sin(ph);
      P.push(x / 2, y / 2, z / 2); N.push(x, y, z); U.push(i / S, 1 - j / R);
    }
    for (let j = 0; j < R; j++) for (let i = 0; i < S; i++) { const a = j * (S + 1) + i; I.push(a, a + 1, a + S + 1, a + 1, a + S + 2, a + S + 1); }
    return { positions: P, normals: N, uv0: U, submeshes: [I] };
  }
  return null;
}

/** Vertex colours as 0…1 floats (extracted files may carry bytes). */
export function normalizeMesh(m) {
  if (!m || !Array.isArray(m.positions)) return null;
  const c = m.colors;
  if (Array.isArray(c) && c.length) {
    let max = 0;
    for (let i = 0; i < c.length; i++) if (c[i] > max) max = c[i];
    if (max > 1.0001) m.colors = c.map((x) => x / 255);
  }
  return m;
}

export class FxStore {
  constructor() {
    this.texFiles = new Map();   // key → { url, info }
    this.meshFiles = new Map();  // key → url
    this.meshes = new Map();     // key → data | null
    this.meshLoads = new Map();
    this.images = new Map();     // `${key}|0` → { image, flipped, info } | null
    this.imageLoads = new Map();
    this.onGpu = new Set();
  }

  /** The textures and meshes a scene file names. */
  register(file) {
    for (const [k, t] of Object.entries(file.textures || {})) {
      if (!this.texFiles.has(k)) this.texFiles.set(k, { url: assetUrl(t.path), info: { wrapU: t.wrapU, wrapV: t.wrapV, filter: t.filter, mips: t.mips } });
    }
    for (const [k, p] of Object.entries(file.meshes || {})) if (!this.meshFiles.has(k)) this.meshFiles.set(k, assetUrl(p));
  }

  mesh(key) {
    if (!key) return null;
    if (this.meshes.has(key)) return this.meshes.get(key);
    if (key.startsWith('builtin:')) { const m = builtinMesh(key.slice(8)); this.meshes.set(key, m); return m; }
    this.loadMesh(key);
    return null;
  }

  loadMesh(key) {
    if (!key) return Promise.resolve(null);
    if (this.meshes.has(key)) return Promise.resolve(this.meshes.get(key));
    if (key.startsWith('builtin:')) return Promise.resolve(this.mesh(key));
    let p = this.meshLoads.get(key);
    if (!p) {
      const url = this.meshFiles.get(key);
      p = (url ? loadJson(url) : Promise.resolve(null))
        .then((m) => { const d = normalizeMesh(m); this.meshes.set(key, d); return d; },
          (e) => { console.warn('[fx] mesh failed', key, e?.message || e); this.meshes.set(key, null); return null; });
      this.meshLoads.set(key, p);
    }
    return p;
  }

  /** FxGL: the decoded picture of a texture key (null while it loads). */
  texture(key, half) {
    const id = `${key}|0`;
    const r = this.images.get(id);
    if (r !== undefined) return r;
    this.loadTexture(key, half);
    return null;
  }

  loadTexture(key) {
    const id = `${key}|0`;
    if (this.images.has(id)) return Promise.resolve(this.images.get(id));
    if (this.onGpu.has(id)) return Promise.resolve(null);
    let p = this.imageLoads.get(id);
    if (!p) {
      const f = this.texFiles.get(key);
      p = (f ? loadBitmap(f.url, { flipY: true }) : Promise.resolve(null)).then((image) => {
        const r = image ? { image, flipped: true, info: f.info || {} } : null;
        this.images.set(id, r);
        return r;
      }, (e) => { console.warn('[fx] texture failed', key, e?.message || e); this.images.set(id, null); return null; });
      this.imageLoads.set(id, p);
    }
    return p;
  }

  /** FxGL uploaded it: the decoded picture goes. */
  release(key) {
    const id = `${key}|0`;
    const r = this.images.get(id);
    r?.image?.close?.();
    this.images.delete(id);
    this.imageLoads.delete(id);
    this.onGpu.add(id);
  }

  /** A texture deleted from the GPU: it loads again when needed. */
  forget(key) {
    const id = `${key}|0`;
    this.onGpu.delete(id);
    this.images.get(id)?.image?.close?.();
    this.images.delete(id); this.imageLoads.delete(id);
  }

  forgetGpu() { this.onGpu.clear(); }
}

export const store = new FxStore();

/**
 * A scene file: loaded, its files registered, its meshes loaded, the descriptor prepared by `prepare(desc)` (which may
 * mutate it) and compiled. Cached by path.
 */
const scenes = new Map();
export function loadSceneFile(path, prepare) {
  const url = assetUrl(path);
  let p = scenes.get(url);
  if (!p) {
    p = (async () => {
      const file = await loadJson(url);
      if (!isObj(file) || file.format !== 'dyn-scene' || !isObj(file.prefab) || !Array.isArray(file.prefab.nodes)) throw new Error(`not a scene file: ${url}`);
      store.register(file);
      const desc = file.prefab;
      const info = prepare ? prepare(desc) : {};
      await Promise.all((desc.meshes || []).map((m) => store.loadMesh(m)));
      const def = compileEffect(desc, store);
      // a scene is a standing GameObject: it never finishes (Effect ends a non-looping effect once its content is over)
      def.isLoop = true; def.maxLifetime = 0;
      return { url, key: file.key, desc, def, textures: [...new Set(desc.textures || [])], meshes: [...new Set(desc.meshes || [])], ...info };
    })();
    p.catch(() => scenes.delete(url));
    scenes.set(url, p);
  }
  return p;
}

/** Forget a cached compiled scene (a scene can be prepared once only: preparing mutates its descriptor). */
export function dropSceneFile(path) { scenes.delete(assetUrl(path)); }
