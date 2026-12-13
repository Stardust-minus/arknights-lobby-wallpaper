// fx/context.js — the one FxGL of the page's Pixi renderer (vfx/gl.js draws into Pixi's own WebGL2 context), and
// the GPU side of the scenes: a texture or mesh stays on the GPU while a playing scene uses it (counted), the last scene
// let go deletes it (switching backgrounds and illustrations for hours keeps only what is shown).
import { FxGL } from '../vfx/gl.js';
import { store, dropSceneFile as dropScene } from './library.js';

let ctx = null;

/** The FxGL of the renderer (null without WebGL2). */
export function fxContext(renderer) {
  if (ctx && ctx.renderer === renderer && ctx.uid === renderer.CONTEXT_UID) return ctx;
  if (!renderer?.gl || renderer.context?.webGLVersion !== 2) return null;
  const old = ctx;
  ctx = { renderer, uid: renderer.CONTEXT_UID, glr: new FxGL(renderer.gl, store), tex: old ? old.tex : new Map(), mesh: old ? old.mesh : new Map(), pass: 1 };
  // FxGL's set-up bound its buffers, arrays and textures behind Pixi's back
  resetPixi(renderer);
  ctx.glr.invalidate();
  if (old) store.forgetGpu();
  return ctx;
}

/** Pixi's GL state back after raw GL calls it knows nothing about (everything forced again). */
export function resetPixi(renderer) {
  try { renderer.shader.reset(); } catch { /* */ }
  try { renderer.batch.reset(); } catch { /* */ }
  try { renderer.geometry.reset(); } catch { /* */ }
  try { renderer.texture.reset(); } catch { /* */ }
  try { renderer.state.reset(); } catch { /* */ }
}

// ---- FxGL inside a Pixi render: the hand-over of the GL state. Pixi's systems track what they set
// (StateSystem: blend / cull / depth test / winding / depth mask bits and the blend mode, TextureSystem: the texture of
// each unit and the active unit) and only Pixi and FxGL touch the context, so each side can be told exactly what the
// other left instead of forcing every state again (resetPixi: about 10 calls each way, and every texture unit rebound).

const BIT = { BLEND: 1, OFFSET: 2, CULL: 4, DEPTH: 8, CW: 16, DEPTH_MASK: 32 };

/** Pixi's colour mask (its mask stack's, bits r 1 g 2 b 4 a 8). */
function pixiColorMask(renderer) {
  const ms = renderer.mask?.maskStack;
  const top = ms && ms.length ? ms[ms.length - 1] : null;
  return top && typeof top._colorMask === 'number' ? top._colorMask : 15;
}

/** The blend factors and equations of Pixi's current blend mode, or null (unknown). */
function pixiBlend(gl, st) {
  const m = st.blendMode >= 0 ? st.blendModes[st.blendMode] : null;
  if (!m) return null;
  const f = m.length === 2 ? [m[0], m[1], m[0], m[1]] : [m[0], m[1], m[2], m[3]];
  // a 6-entry mode sets its equations; else they are ADD unless _blendEq says a 6-entry one (or a reset) may have left others
  const eq = m.length === 6 ? [m[4], m[5]] : st._blendEq ? null : [gl.FUNC_ADD, gl.FUNC_ADD];
  return { f, eq };
}

/**
 * Before FxGL calls inside a Pixi render: Pixi's batch drawn, and FxGL's shadow filled in with what Pixi has set since
 * FxGL last drew (its program, vertex array and ARRAY_BUFFER are Pixi's: unknown to FxGL; a unit Pixi bound a texture
 * on since: unknown).
 */
export function fxBegin(renderer, c) {
  renderer.batch.flush();
  const gl = renderer.gl, glr = c.glr, gs = glr.gs, st = renderer.state, ts = renderer.texture, id = st.stateId;
  gs.prog = undefined; gs.vao = undefined; gs.arr = undefined;
  gs.cap[gl.BLEND] = !!(id & BIT.BLEND);
  gs.cap[gl.CULL_FACE] = !!(id & BIT.CULL);
  gs.cap[gl.DEPTH_TEST] = !!(id & BIT.DEPTH);
  gs.frontFace = id & BIT.CW ? gl.CW : gl.CCW;
  gs.depthMask = !!(id & BIT.DEPTH_MASK);
  const b = pixiBlend(gl, st);
  if (b) { [gs.bs, gs.bd, gs.bsa, gs.bda] = b.f; } else gs.bs = gs.bd = gs.bsa = gs.bda = undefined;
  if (b && b.eq) { gs.ec = b.eq[0]; gs.ea = b.eq[1]; } else gs.ec = gs.ea = undefined;
  const k = pixiColorMask(renderer);
  gs.cm = (k & 1 ? 8 : 0) | (k & 2 ? 4 : 0) | (k & 4 ? 2 : 0) | (k & 8 ? 1 : 0);
  gs.unit = ts.currentLocation >= 0 ? ts.currentLocation : undefined;
  for (let u = 0; u < gs.tex.length; u++) if (ts.boundTextures[u] !== ts.unknownTexture) gs.tex[u] = undefined;
  gs.touched = 0;
  // depth function and cull face mode: Pixi never sets them (FxGL's own values stay known)
}

/**
 * After FxGL calls: FxGL hands back what Pixi assumes untouched (its colour mask, no vertex array), and Pixi's systems
 * learn the rest — the state bits and blend mode as FxGL left them, the units FxGL bound (unknown to Pixi now), the
 * active unit; its program is not Pixi's (bound again at Pixi's next draw), its batch starts over.
 */
export function fxEnd(renderer, c) {
  const gl = renderer.gl, glr = c.glr, gs = glr.gs, st = renderer.state, ts = renderer.texture;
  const k = pixiColorMask(renderer);
  glr.handBack(!!(k & 1), !!(k & 2), !!(k & 4), !!(k & 8));
  renderer.shader.reset();
  renderer.geometry._activeVao = null; renderer.geometry._activeGeometry = null;   // GL: none bound (handBack)
  const blend = gs.cap[gl.BLEND], cull = gs.cap[gl.CULL_FACE], depth = gs.cap[gl.DEPTH_TEST];
  if (blend === undefined || cull === undefined || depth === undefined || gs.frontFace === undefined || gs.depthMask === undefined) {
    st.reset();   // not expected (fxBegin fills them all): Pixi forces its state
  } else {
    let id = st.stateId & BIT.OFFSET;   // polygon offset: FxGL leaves it alone
    if (blend) id |= BIT.BLEND;
    if (cull) id |= BIT.CULL;
    if (depth) id |= BIT.DEPTH;
    if (gs.frontFace === gl.CW) id |= BIT.CW;
    if (gs.depthMask) id |= BIT.DEPTH_MASK;
    st.stateId = id;
    // StateSystem.setBlend's own bookkeeping: with blending on, every set() checks the blend mode
    st.updateCheck(st.constructor.checkBlendMode, blend);
    const b = pixiBlend(gl, st);
    const same = b && b.eq && b.f[0] === gs.bs && b.f[1] === gs.bd && b.f[2] === gs.bsa && b.f[3] === gs.bda && b.eq[0] === gs.ec && b.eq[1] === gs.ea;
    if (!same) {
      st.blendMode = -1;   // Pixi's next blend mode is set in full
      st._blendEq = !(gs.ec === gl.FUNC_ADD && gs.ea === gl.FUNC_ADD);
    }
  }
  for (let u = 0; gs.touched >> u; u++) if (gs.touched & (1 << u)) ts.boundTextures[u] = ts.unknownTexture;
  gs.touched = 0;
  ts.currentLocation = gs.unit !== undefined ? gs.unit : -1;
  renderer.batch.reset();
}

const bump = (m, k, d) => { const n = (m.get(k) || 0) + d; if (n > 0) m.set(k, n); else m.delete(k); return n; };

/** A scene's files on the GPU of the renderer (resolves true when every texture and mesh is there). */
export async function acquireScene(renderer, scene) {
  const c = fxContext(renderer);
  if (!c) return false;
  scene.users = (scene.users || 0) + 1;
  for (const k of scene.textures) bump(c.tex, k, 1);
  for (const k of scene.meshes) bump(c.mesh, k, 1);
  await Promise.all(scene.textures.map((t) => store.loadTexture(t)));
  if (ctx !== c) return false;
  fxBegin(renderer, c);
  try {
    for (const t of scene.textures) c.glr.texture(t, false);
    for (const m of scene.meshes) c.glr.mesh(m);
  } finally { fxEnd(renderer, c); }
  const whole = scene.textures.every((t) => c.glr.textures.has(`${t}|0`)) && scene.meshes.every((m) => !!c.glr.meshes.get(m));
  if (!whole) console.warn('[fx] scene incomplete', scene.url);
  return true;
}

/** A frame data's instance buffers and vertex arrays let go (FxGL.uploadFrame; its owner is gone). */
export function dropFrameData(renderer, fd) {
  if (ctx && ctx.renderer === renderer) ctx.glr.dropLayout(fd);
}

/** The scene's counts given back; what no scene uses any more leaves the GPU. */
export function releaseScene(renderer, scene) {
  const c = ctx;
  if (!c || c.renderer !== renderer) return;
  const glr = c.glr, gl = glr.gl;
  for (const k of scene.textures) {
    if (bump(c.tex, k, -1) > 0) continue;
    const id = `${k}|0`, t = glr.textures.get(id);
    if (t) { gl.deleteTexture(t.tex); glr.textures.delete(id); glr.stats.textures--; glr.stats.texBytes -= t.bytes; }
    store.forget(k);
  }
  for (const k of scene.meshes) {
    if (bump(c.mesh, k, -1) > 0) continue;
    const m = glr.meshes.get(k);
    if (m) { glr.forgetMesh(m); gl.deleteVertexArray(m.vao); gl.deleteBuffer(m.vbo); gl.deleteBuffer(m.ibo); }
    glr.meshes.delete(k);
    // the CPU copy too (a scene loaded again reads it again)
    if (!k.startsWith('builtin:')) { store.meshes.delete(k); store.meshLoads.delete(k); }
  }
  // the compiled scene is let go with its last user (hours of rotating illustrations keep only what is shown)
  scene.users = Math.max(0, (scene.users || 0) - 1);
  if (scene.url && scene.users === 0) dropScene(scene.url);
}

/** Unity's transparent sort: sorting layer, order in layer, render queue, then back to front; then gather order. */
export function byUnityOrder(a, b) {
  return (a.layer - b.layer) || (a.order - b.order) || (a.queue - b.queue) || (b.dist - a.dist) || (a.seq - b.seq);
}
