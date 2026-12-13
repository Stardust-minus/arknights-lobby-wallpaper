// lobby/camera.js — the lobby's front view (ui/pages/home_page): the perspective front_camera at the
// origin looking at front_aim (0, 0, 2000) through CameraAim (LookAt, the initial up), FOV 50 (vertical), near 0.3,
// far 2000; its world-space canvas front_canvas (1280 × 720 at z 100) with the panels placed by the two
// UI3DLayoutAdapters for the screen's ratio; and CameraGyroController's PC branch moving camera and aim with the mouse.
//
// Unity frames: world left-handed, y up, +z forward; the view matrix is worldToCameraMatrix (camera space looks down
// −z), the projection OpenGL-style. Matrices here are column-major Float32Array(16) like vfx/math.js.

export const FOV = 50, NEAR = 0.3, FAR = 2000;
export const AIM = [0, 0, 2000];

/** front_ctrl CameraGyroController (home_page prefab). */
export const GYRO = Object.freeze({ standaloneOffset: 0.30000001192092896, cameraOffset: [5, 3], aimOffset: [1, 50],
  minSpeed: 0.019999999552965164, maxSpeed: 0.10000000149011612, minDist: 0.10000000149011612, maxDist: 100 });

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const lerp = (a, b, t) => a + (b - a) * t;
const lerp3 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];

/**
 * AdapterUtil.TryCalculateLerpRatio in height / width: fitMode 2 (A: 16:9 → 4:3) gives 0 on a screen wider than 16:9,
 * fitMode 1 (B: 2.3:1 → 16:9) gives 1 on one narrower than 16:9; else linear, clamped by UIVector3Lerp.
 */
export function layoutRatios(w, h) {
  const r = h / w;
  const tA = r <= 9 / 16 ? 0 : clamp01((r - 9 / 16) / (3 / 4 - 9 / 16));
  const tB = r >= 9 / 16 ? 1 : clamp01((r - 1 / 2.3) / (9 / 16 - 1 / 2.3));
  return { tA, tB };
}

/**
 * The world placement of the front view's panels for a screen (UIVector3Lerp from → to of each target):
 *   canvas        front_canvas position (A: (0, 0, 100) → (18.2, 0, 150))
 *   bgPanel       panel_background centre (background_offset A: z 0 → 30; panel B: z 1278.46 → 1486.79), size
 *   illustPanel   panel_illustration centre (B: x −82.93 → −53.88, y −13.47, z 113.73), scale 0.2461, size 600 × 720
 */
export function layout(w, h) {
  const { tA, tB } = layoutRatios(w, h);
  const canvas = lerp3([0, 0, 100], [18.200000762939453, 0, 150], tA);
  const bgOffset = lerp3([0, 0, 0], [0, 0, 30], tA);
  const bgLocal = lerp3([-0.24290019273757935, -1.5547029972076416, 1278.4600830078125], [-0.24290019273757935, -1.5547029972076416, 1486.78955078125], tB);
  const illLocal = lerp3([-82.92504119873047, -13.471110343933105, 113.72730255126953], [-53.884437561035156, -13.471110343933105, 113.72730255126953], tB);
  const bgPanel = { pos: [canvas[0] + bgOffset[0] + bgLocal[0], canvas[1] + bgOffset[1] + bgLocal[1], canvas[2] + bgOffset[2] + bgLocal[2]],
    size: [2950.393310546875, 1659.498291015625], scale: 1 };
  const illustPanel = { pos: [canvas[0] + illLocal[0], canvas[1] + illLocal[1], canvas[2] + illLocal[2]], size: [600, 720], scale: 0.2461 };
  return { tA, tB, canvas, bgPanel, illustPanel };
}

/** Quaternion.LookRotation(forward, up) as a rotation matrix's columns: right, up, forward. */
export function lookBasis(fwd, up = [0, 1, 0]) {
  const fl = Math.hypot(fwd[0], fwd[1], fwd[2]) || 1;
  const f = [fwd[0] / fl, fwd[1] / fl, fwd[2] / fl];
  let r = [up[1] * f[2] - up[2] * f[1], up[2] * f[0] - up[0] * f[2], up[0] * f[1] - up[1] * f[0]];
  const rl = Math.hypot(r[0], r[1], r[2]) || 1;
  r = [r[0] / rl, r[1] / rl, r[2] / rl];
  const u = [f[1] * r[2] - f[2] * r[1], f[2] * r[0] - f[0] * r[2], f[0] * r[1] - f[1] * r[0]];
  return { right: r, up: u, fwd: f };
}

/** A rotation basis as a quaternion [x, y, z, w]. */
export function basisQuat(b) {
  const m00 = b.right[0], m01 = b.up[0], m02 = b.fwd[0];
  const m10 = b.right[1], m11 = b.up[1], m12 = b.fwd[1];
  const m20 = b.right[2], m21 = b.up[2], m22 = b.fwd[2];
  const tr = m00 + m11 + m22;
  let x, y, z, w;
  if (tr > 0) { const s = Math.sqrt(tr + 1) * 2; w = s / 4; x = (m21 - m12) / s; y = (m02 - m20) / s; z = (m10 - m01) / s; }
  else if (m00 > m11 && m00 > m22) { const s = Math.sqrt(1 + m00 - m11 - m22) * 2; w = (m21 - m12) / s; x = s / 4; y = (m01 + m10) / s; z = (m02 + m20) / s; }
  else if (m11 > m22) { const s = Math.sqrt(1 + m11 - m00 - m22) * 2; w = (m02 - m20) / s; x = (m01 + m10) / s; y = s / 4; z = (m12 + m21) / s; }
  else { const s = Math.sqrt(1 + m22 - m00 - m11) * 2; w = (m10 - m01) / s; x = (m02 + m20) / s; y = (m12 + m21) / s; z = s / 4; }
  return [x, y, z, w];
}

/**
 * CameraGyroController, PC (updateType 2): the normalized mouse position n (clamp01 of
 * mouse / screen, Unity's y up) gives a = (2nx − 1, 2ny − 1); the targets are ori + standalone.offset × cameraOffset × a
 * for the camera and ori + standalone.offset × aimOffset × a for the aim (no normalization, no easing). Every frame each
 * moves towards its target by k = easeOutSine(minSpeed → maxSpeed, clamp01((|d| − minDist) / (maxDist − minDist))) of
 * the way — per frame in the client; here per elapsed time as at 60 fps: 1 − (1 − k)^(dt · 60).
 */
export class Gyro {
  constructor() {
    this.n = [0.5, 0.5];
    this.cam = [0, 0, 0];
    this.aim = AIM.slice();
    this.enabled = true;
    this.strength = 1;
  }

  /** The mouse in CSS px of a w × h view (top-left origin): kept as it was when the mouse leaves. */
  mouse(x, y, w, h) {
    this.n[0] = clamp01(x / Math.max(1, w));
    this.n[1] = clamp01(1 - y / Math.max(1, h));
  }

  targets() {
    const s = this.enabled ? GYRO.standaloneOffset * this.strength : 0;
    const ax = 2 * this.n[0] - 1, ay = 2 * this.n[1] - 1;
    return {
      cam: [s * GYRO.cameraOffset[0] * ax, s * GYRO.cameraOffset[1] * ay, 0],
      aim: [AIM[0] + s * GYRO.aimOffset[0] * ax, AIM[1] + s * GYRO.aimOffset[1] * ay, AIM[2]],
    };
  }

  static step(pos, target, dt) {
    const dx = target[0] - pos[0], dy = target[1] - pos[1], dz = target[2] - pos[2];
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const t = clamp01((d - GYRO.minDist) / (GYRO.maxDist - GYRO.minDist));
    const k = GYRO.minSpeed + (GYRO.maxSpeed - GYRO.minSpeed) * Math.sin(t * Math.PI / 2);
    const kd = 1 - Math.pow(1 - k, dt * 60);
    pos[0] += dx * kd; pos[1] += dy * kd; pos[2] += dz * kd;
  }

  update(dt) {
    const t = this.targets();
    Gyro.step(this.cam, t.cam, dt);
    Gyro.step(this.aim, t.aim, dt);
  }

  /** Jump to the targets (a first frame, screenshots). */
  settle() { const t = this.targets(); this.cam = t.cam; this.aim = t.aim; }
}

/**
 * The camera of a frame: basis (FxGL / geom.js: right, up, fwd, pos, tanHalf), view (worldToCameraMatrix), proj (GL),
 * vp = proj × view, and project(world) → CSS px of the w × h view.
 */
export function frontCamera(cam, aim, w, h) {
  const b = lookBasis([aim[0] - cam[0], aim[1] - cam[1], aim[2] - cam[2]]);
  const R = b.right, U = b.up, F = b.fwd, p = cam;
  const dot = (a, v) => a[0] * v[0] + a[1] * v[1] + a[2] * v[2];
  // view: rows right, up, −forward; translation −R·p
  const view = new Float32Array([
    R[0], U[0], -F[0], 0,
    R[1], U[1], -F[1], 0,
    R[2], U[2], -F[2], 0,
    -dot(R, p), -dot(U, p), dot(F, p), 1,
  ]);
  const aspect = w / h, f = 1 / Math.tan(FOV * Math.PI / 360);
  const proj = new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (FAR + NEAR) / (NEAR - FAR), -1,
    0, 0, 2 * FAR * NEAR / (NEAR - FAR), 0,
  ]);
  const vp = mul4(proj, view);
  const project = (x, y, z, out = [0, 0, 0]) => {
    const cx = vp[0] * x + vp[4] * y + vp[8] * z + vp[12];
    const cy = vp[1] * x + vp[5] * y + vp[9] * z + vp[13];
    const cw = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
    out[0] = (cx / cw + 1) / 2 * w; out[1] = (1 - cy / cw) / 2 * h; out[2] = cw;
    return out;
  };
  return { basis: { right: R, up: U, fwd: F, pos: cam.slice(), h, tanHalf: Math.tan(FOV * Math.PI / 360) }, view, proj, vp, project, rot: basisQuat(b), w, h };
}

/** a × b (column-major 4 × 4). */
export function mul4(a, b) {
  const o = new Float32Array(16);
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
    let s = 0;
    for (let k = 0; k < 4; k++) s += a[k * 4 + j] * b[i * 4 + k];
    o[i * 4 + j] = s;
  }
  return o;
}

/**
 * world → Pixi clip of the current target: Pixi's projection (CSS px → clip) × the viewport (GL clip → CSS px) × vp.
 * For the screen that is vp itself; inside a RenderTexture Pixi's projection has no y flip.
 */
export function pixiVp(renderer, camera) {
  const pm = renderer.projection.projectionMatrix, W = camera.w, H = camera.h;
  // CSS px = S × clip: x' = (x + w)/2·W, y' = (w − y)/2·H (homogeneous)
  const S = new Float32Array([W / 2, 0, 0, 0, 0, -H / 2, 0, 0, 0, 0, 1, 0, W / 2, H / 2, 0, 1]);
  const Pm = new Float32Array([pm.a, pm.b, 0, 0, pm.c, pm.d, 0, 0, 0, 0, 1, 0, pm.tx, pm.ty, 0, 1]);
  return mul4(Pm, mul4(S, camera.vp));
}
