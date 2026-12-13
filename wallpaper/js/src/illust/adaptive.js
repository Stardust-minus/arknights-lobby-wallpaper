// illust/adaptive.js — the client's adaptive framing of a 动态立绘 (DynIllustGeometryUtils,
// AdaptiveDynIllustUpdater): every frame the part of the screen the RawImage's plane shows is found (the camera's
// frustum cut at the plane's distance, in RawImage-local units), widened by 4 screen pixels a side, intersected with the
// RawImage rect grown 1.3× about its centre, and the RT camera's square (centred on that intersection, its size clamped
// to [min(6, ref), min(max(13, ref), 1.3·ref)], × the same 4-pixel growth) cuts it once more. The RawImage draws only
// that mesh, with UVs into the camera square: the scene keeps its place and size on screen (local p ↔ scene
// q = (p − R.centre) · 2·ref / W), only the shown area changes. Pure functions (no Pixi).

export const KIND = Object.freeze({ INVALID: 0, LEGACY: 1, VALID: 2 });
export const OVERFLOW_SIZE = 4;          // screen px
export const ZOOM_MAX_RATIO = 1.3;
export const MIN_ORTHO_SIZE = 6;
export const MAX_ORTHO_SIZE = 13;

/** _GetAdaptiveMinMaxOrthographicSize: [min(6, ref), max(13, ref)]. */
export function minMaxOrtho(ref) { return [Math.min(MIN_ORTHO_SIZE, ref), Math.max(MAX_ORTHO_SIZE, ref)]; }

const out0 = (kind) => ({ kind, localBL: [0, 0], localTR: [0, 0], uvBL: [0, 0], uvTR: [0, 0], rtCameraPosition: [0, 0, 0], ortho: 0 });

/**
 * DynIllustGeometryUtils._CalculateMeshAndUV.
 * @param {{ pw: number, ph: number, ref: number, rect: { xMin: number, yMin: number, xMax: number, yMax: number },
 *   minOrtho?: number, maxOrtho?: number, overflow?: number, zoom?: number, perspective?: boolean, tanHalf?: number,
 *   refCenter?: number[], camZ?: number }} inp
 *   rect: the RawImage's own rect in its local units (pivot at the origin); ref: DynIllust `_cameraSize`
 * @param {{ min: number[], max: number[] }} B the visible screen in RawImage-local units (unexpanded; x, y)
 * @param {number} V B's width   @param {number} frustumW the frustum cut's width (world)   @param {number} dist
 */
export function meshAndUv(inp, B, V, frustumW, dist) {
  const { pw, ph, ref, rect } = inp;
  if (!(pw > 0 && ph > 0)) return out0(KIND.INVALID);
  const [mn, mx] = minMaxOrtho(ref);
  const minOrtho = inp.minOrtho ?? mn, maxOrtho = inp.maxOrtho ?? mx;
  const zoom = inp.zoom ?? ZOOM_MAX_RATIO;
  const ov = Math.max(inp.overflow ?? OVERFLOW_SIZE, 0);
  const sx = (2 * ov + pw) / pw, sy = (2 * ov + ph) / ph;
  // B_exp: B grown by sx, sy about its centre
  const bcx = (B.min[0] + B.max[0]) / 2, bcy = (B.min[1] + B.max[1]) / 2;
  const bhw = (B.max[0] - B.min[0]) * sx / 2, bhh = (B.max[1] - B.min[1]) * sy / 2;
  // R (CalcBoundOfRectTransform) and R_zoom
  const rcx = (rect.xMin + rect.xMax) / 2, rcy = (rect.yMin + rect.yMax) / 2;
  const rhw = (rect.xMax - rect.xMin) * zoom / 2, rhh = (rect.yMax - rect.yMin) * zoom / 2;
  if (bcx + bhw < rcx - rhw || bcx - bhw > rcx + rhw || bcy + bhh < rcy - rhh || bcy - bhh > rcy + rhh) return out0(KIND.LEGACY);
  const ix0 = Math.max(bcx - bhw, rcx - rhw), ix1 = Math.min(bcx + bhw, rcx + rhw);
  const iy0 = Math.max(bcy - bhh, rcy - rhh), iy1 = Math.min(bcy + bhh, rcy + rhh);
  const W = Math.abs(rect.xMax - rect.xMin);   // |rect.width × localScale.x| (the RawImage's scale is 1)
  if (!(W > 0)) return out0(KIND.INVALID);
  let ortho = V / W * ref, visW = V;
  if (inp.perspective) {
    const refDist = (frustumW * 0.5) * (ph / pw) / inp.tanHalf;
    const k = dist / refDist;
    ortho *= k; visW *= k;
  }
  if (!(ortho > 0)) return out0(KIND.INVALID);
  let hi = zoom * ref;
  if (maxOrtho > 1e-5) hi = Math.min(maxOrtho, hi);
  let lo = minOrtho;
  if (lo > hi) { const t = lo; lo = hi; hi = t; }
  // _ClampWithLinkedScale
  if (lo > ortho) { visW *= lo / ortho; ortho = lo; } else if (ortho > hi) { visW *= hi / ortho; ortho = hi; }
  const f = Math.min(sx, sy);
  ortho *= f; visW *= f;
  if (!(visW > 0)) return out0(KIND.INVALID);
  const half = visW * 0.5, icx = (ix0 + ix1) / 2, icy = (iy0 + iy1) / 2;
  const localBL = [Math.max(ix0, icx - half), Math.max(iy0, icy - half)];
  const localTR = [Math.min(ix1, icx + half), Math.min(iy1, icy + half)];
  const x0 = icx - half, y0 = icy - half;
  const rc = inp.refCenter || [0, 0];
  return {
    kind: KIND.VALID, localBL, localTR,
    uvBL: [(localBL[0] - x0) / visW, (localBL[1] - y0) / visW], uvTR: [(localTR[0] - x0) / visW, (localTR[1] - y0) / visW],
    rtCameraPosition: [rc[0] + 2 * ref * (icx - rcx) / W, rc[1] + 2 * ref * (icy - rcy) / W, inp.camZ || 0],
    ortho, visW, I: { min: [ix0, iy0], max: [ix1, iy1] }, f,
  };
}

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]); return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : null; };

/**
 * _CalculateOutputWithWorldSpaceCamera (the lobby: front_canvas is WorldSpace, front_camera perspective).
 * @param {{ cam: { pos: number[], right: number[], up: number[], fwd: number[] }, tanHalf: number, pw: number, ph: number,
 *   corners: number[][], toLocal: (p: number[]) => number[], rect: any, ref: number, scale?: number, orthographic?: boolean }} o
 *   corners: the RawImage's world corners in GetWorldCorners order (bottom-left, top-left, top-right, bottom-right);
 *   toLocal: world → RawImage local (its worldToLocalMatrix); scale: |camera lossyScale.x| (1)
 * @returns the Output (kind, localBL, localTR, uvBL, uvTR, rtCameraPosition, ortho) plus B, dist for the tests
 */
export function worldSpace(o) {
  const c = o.corners;
  if (!c || c.length !== 4) return out0(KIND.INVALID);
  const pw = o.pw, ph = o.ph;
  if (!(pw > 0 && ph > 0)) return out0(KIND.INVALID);
  const fwd = norm(o.cam.fwd);
  // TryGetPlaneNormal(c[0], c[3], c[1])
  const n = norm(cross(sub(c[3], c[0]), sub(c[1], c[0])));
  if (!n || !fwd) return out0(KIND.LEGACY);
  if (Math.abs(dot(fwd, n)) < 0.99) return out0(KIND.LEGACY);
  const dist = Math.abs(dot(n, o.cam.pos) - dot(n, c[0]));
  const s = Math.abs(o.scale ?? 1);
  if (s < 1e-6) return out0(KIND.INVALID);
  // the frustum cut at s·dist: camera-local (±hw, ±hh, s·dist) → world (BL, TL, TR, BR)
  const zc = s * dist, hh = o.tanHalf * zc, hw = hh * pw / ph;
  const P = o.cam.pos, R = o.cam.right, U = o.cam.up, F = o.cam.fwd;
  const at = (x, y) => [P[0] + R[0] * x + U[0] * y + F[0] * zc, P[1] + R[1] * x + U[1] * y + F[1] * zc, P[2] + R[2] * x + U[2] * y + F[2] * zc];
  const quad = [at(-hw, -hh), at(-hw, hh), at(hw, hh), at(hw, -hh)];
  const min = [Infinity, Infinity], max = [-Infinity, -Infinity];
  for (const q of quad) {
    const l = o.toLocal(q);
    if (l[0] < min[0]) min[0] = l[0]; if (l[0] > max[0]) max[0] = l[0];
    if (l[1] < min[1]) min[1] = l[1]; if (l[1] > max[1]) max[1] = l[1];
  }
  const B = { min, max };
  const d3 = sub(quad[3], quad[0]);
  const frustumW = Math.hypot(d3[0], d3[1], d3[2]);
  const r = meshAndUv({ pw, ph, ref: o.ref, rect: o.rect, perspective: !o.orthographic, tanHalf: o.tanHalf, refCenter: o.refCenter, camZ: o.camZ }, B, max[0] - min[0], frustumW, dist);
  r.B = B; r.dist = dist;
  return r;
}
