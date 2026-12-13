"""Unity prefab → JSON descriptors for particle effects, and the asset environment they are read through.

AssetEnv loads bundles on demand (a CAB name → bundle map from common.scan_cabs), resolves PPtrs across files and caches
typetrees and MonoBehaviour class names. Exporter / PrefabCtx write one descriptor per prefab: the GameObject tree with
Unity-native transforms, every enabled ParticleSystem module, renderers, materials (shader name and resolved render
state), decoded animation clips and behaviour fields, plus the textures (WebP) and meshes (JSON) they use. fxpack.py
turns a descriptor into the scene files the wallpaper loads (lobby background effects, dynamic illustration scenes).

SPDX-License-Identifier: GPL-3.0-or-later
"""
import hashlib
import json
import math
import os
import re
import struct
import zlib
from pathlib import Path
FX_SUB = 'fx'
FORMAT_VERSION = 1      # the descriptors and textures.json
MESH_VERSION = 2        # the meshes: vertex colours 0…1
FX_SAFE = re.compile(r'[^A-Za-z0-9_.\-]+')
WEBP_QUALITY = 90
WEBP_METHOD = 4        # libwebp effort: 6 is ~90x slower here for 4.5 % smaller files
HALF_MIN = 64          # textures smaller than this (either side) get no half-size copy
# ---- Unity enums (UnityEngine) used by the descriptors ----------------------------------------------------------------
BLEND = ['Zero', 'One', 'DstColor', 'SrcColor', 'OneMinusDstColor', 'SrcAlpha', 'OneMinusSrcColor', 'DstAlpha',
         'OneMinusDstAlpha', 'SrcAlphaSaturate', 'OneMinusSrcAlpha']
BLEND_OP = ['Add', 'Subtract', 'ReverseSubtract', 'Min', 'Max']
COMPARE = ['Disabled', 'Never', 'Less', 'Equal', 'LessEqual', 'Greater', 'NotEqual', 'GreaterEqual', 'Always']
CULL = ['Off', 'Front', 'Back']
SHAPE_TYPES = ['sphere', 'sphereShell', 'hemisphere', 'hemisphereShell', 'cone', 'box', 'mesh', 'coneShell', 'coneVolume',
               'coneVolumeShell', 'circle', 'circleEdge', 'singleSidedEdge', 'meshRenderer', 'skinnedMeshRenderer',
               'boxShell', 'boxEdge', 'donut', 'rectangle', 'sprite', 'spriteRenderer']
RENDER_MODES = ['billboard', 'stretch', 'horizontalBillboard', 'verticalBillboard', 'mesh', 'none']
RENDER_ALIGN = ['view', 'world', 'local', 'facing', 'velocity']
VERTEX_STREAMS = ['Position', 'Normal', 'Tangent', 'Color', 'UV', 'UV2', 'UV3', 'UV4', 'AnimBlend', 'AnimFrame', 'Center',
                  'VertexID', 'SizeX', 'SizeXY', 'SizeXYZ', 'Rotation', 'Rotation3D', 'RotationSpeed', 'RotationSpeed3D',
                  'Velocity', 'Speed', 'AgePercent', 'InvStartLifetime', 'StableRandomX', 'StableRandomXY',
                  'StableRandomXYZ', 'StableRandomXYZW', 'VaryingRandomX', 'VaryingRandomXY', 'VaryingRandomXYZ',
                  'VaryingRandomXYZW', 'Custom1X', 'Custom1XY', 'Custom1XYZ', 'Custom1XYZW', 'Custom2X', 'Custom2XY',
                  'Custom2XYZ', 'Custom2XYZW', 'NoiseSumX', 'NoiseSumXY', 'NoiseSumXYZ', 'NoiseImpulseX',
                  'NoiseImpulseXY', 'NoiseImpulseXYZ', 'MeshIndex', 'ParticleIndex', 'ColorPackedAsTwoFloats']
TEXTURE_FORMATS = {1: 'Alpha8', 3: 'RGB24', 4: 'RGBA32', 5: 'ARGB32', 7: 'RGB565', 10: 'DXT1', 12: 'DXT5', 13: 'RGBA4444',
                   25: 'BC7', 26: 'BC4', 27: 'BC5', 34: 'ETC_RGB4', 45: 'ETC2_RGB', 47: 'ETC2_RGBA8', 48: 'ASTC_4x4',
                   49: 'ASTC_5x5', 50: 'ASTC_6x6', 51: 'ASTC_8x8', 52: 'ASTC_10x10', 53: 'ASTC_12x12'}
CLASS_IDS = {1: 'GameObject', 4: 'Transform', 23: 'MeshRenderer', 33: 'MeshFilter', 95: 'Animator', 96: 'TrailRenderer',
             108: 'Light', 111: 'Animation', 114: 'MonoBehaviour', 120: 'LineRenderer', 137: 'SkinnedMeshRenderer',
             198: 'ParticleSystem', 199: 'ParticleSystemRenderer', 212: 'SpriteRenderer', 224: 'RectTransform'}
# Unity's built-in meshes (the player's "unity default resources", not in any bundle), by path id
BUILTIN_MESHES = {10202: 'Cube', 10206: 'Cylinder', 10207: 'Sphere', 10208: 'Capsule', 10209: 'Plane', 10210: 'Quad'}
TRANSFORM_PROPS = {1: ('localPosition', 'xyz'), 2: ('localRotation', 'xyzw'), 3: ('localScale', 'xyz'),
                   4: ('localEulerAnglesRaw', 'xyz')}
MATERIAL_COMPONENTS = {0: 'x', 1: 'y', 2: 'z', 3: 'w', 4: 'r', 5: 'g', 6: 'b', 7: 'a', 8: ''}
PS_MODULES = ('InitialModule', 'ShapeModule', 'EmissionModule', 'SizeModule', 'RotationModule', 'ColorModule', 'UVModule',
              'VelocityModule', 'InheritVelocityModule', 'LifetimeByEmitterSpeedModule', 'ForceModule',
              'ExternalForcesModule', 'ClampVelocityModule', 'NoiseModule', 'SizeBySpeedModule', 'RotationBySpeedModule',
              'ColorBySpeedModule', 'CollisionModule', 'TriggerModule', 'SubModule', 'LightsModule', 'TrailModule',
              'CustomDataModule')
PS_TOP = ('lengthInSec', 'simulationSpeed', 'stopAction', 'cullingMode', 'ringBufferMode', 'ringBufferLoopRange',
          'emitterVelocityMode', 'looping', 'prewarm', 'playOnAwake', 'useUnscaledTime', 'autoRandomSeed', 'startDelay',
          'moveWithTransform', 'moveWithCustomTransform', 'scalingMode', 'randomSeed')
RENDERER_COMMON = ('m_Enabled', 'm_SortingLayerID', 'm_SortingLayer', 'm_SortingOrder')
PSR_FIELDS = ('m_RenderMode', 'm_RenderAlignment', 'm_SortMode', 'm_SortingFudge', 'm_MinParticleSize', 'm_MaxParticleSize',
              'm_CameraVelocityScale', 'm_VelocityScale', 'm_LengthScale', 'm_NormalDirection', 'm_Pivot', 'm_Flip',
              'm_AllowRoll', 'm_FreeformStretching', 'm_RotateWithStretchDirection', 'm_UseCustomVertexStreams',
              'm_VertexStreams', 'm_MeshDistribution', 'm_Mesh', 'm_Mesh1', 'm_Mesh2', 'm_Mesh3', 'm_MeshWeighting',
              'm_MeshWeighting1', 'm_MeshWeighting2', 'm_MeshWeighting3', 'm_MaskInteraction')
TRAIL_FIELDS = ('m_Time', 'm_Parameters', 'm_MinVertexDistance', 'm_Autodestruct', 'm_Emitting')
LINE_FIELDS = ('m_Positions', 'm_Parameters', 'm_UseWorldSpace', 'm_Loop')
SKIN_FIELDS = ('m_Mesh', 'm_Bones', 'm_RootBone', 'm_Quality', 'm_UpdateWhenOffscreen', 'm_BlendShapeWeights')
SKIP_FIELDS = {'m_GameObject', 'm_Script', 'm_Name', 'm_Enabled'}


def fx_file(key):
    """File stem of an effect key: the key when it is URL-safe, else its safe form + the key's CRC32 (keys hold spaces,
    `#`, `[`, `]`: 'buff_ fragile_01', 'x#1')."""
    s = FX_SAFE.sub('_', key).strip('._') or 'fx'
    return s if s == key else f'{s}-{zlib.crc32(key.encode("utf-8")) & 0xffffffff:08x}'


def f6(v):
    """JSON-safe number: 6 significant digits, -0 → 0; NaN / ±inf → None."""
    if isinstance(v, bool):
        return v
    if isinstance(v, int):
        return v
    try:
        x = float(v)
    except (TypeError, ValueError):
        return None
    if x != x or x in (math.inf, -math.inf):
        return None
    if abs(x) < 1e-12:
        return 0
    y = float(f'{x:.6g}')
    return int(y) if y.is_integer() and abs(y) < 1e15 else y


def enc_keys(curve):
    """AnimationCurve → [[time, value, inSlope, outSlope(, weightedMode, inWeight, outWeight)], …]; an infinite slope
    (Unity's stepped tangent) is null."""
    out = []
    for k in (curve or {}).get('m_Curve', []) or []:
        row = [f6(k.get('time', 0)), f6(k.get('value', 0)), f6(k.get('inSlope', 0)), f6(k.get('outSlope', 0))]
        wm = k.get('weightedMode', 0) or 0
        if wm:
            row += [wm, f6(k.get('inWeight', 1 / 3)), f6(k.get('outWeight', 1 / 3))]
        out.append(row)
    return out


def enc_mmc(c):
    """MinMaxCurve → number (Constant) | {min, max} (TwoConstants) | {scalar, curve} (Curve) |
    {scalar, minCurve, maxCurve} (TwoCurves)."""
    st = c.get('minMaxState', 0)
    s = f6(c.get('scalar', 0))
    if st == 0:
        return s
    if st == 3:
        return {'min': f6(c.get('minScalar', 0)), 'max': s}
    if st == 1:
        return {'scalar': s, 'curve': enc_keys(c.get('maxCurve'))}
    return {'scalar': s, 'minCurve': enc_keys(c.get('minCurve')), 'maxCurve': enc_keys(c.get('maxCurve'))}


def enc_color(c):
    return [f6(c.get('r', 0)), f6(c.get('g', 0)), f6(c.get('b', 0)), f6(c.get('a', 0))]


def enc_gradient(g):
    """Gradient → {mode: 'blend'|'fixed', color: [[t, r, g, b]…], alpha: [[t, a]…]} (t in 0…1)."""
    nc = g.get('m_NumColorKeys', 2)
    na = g.get('m_NumAlphaKeys', 2)
    col = [[f6(g.get(f'ctime{i}', 0) / 65535.0)] + enc_color(g.get(f'key{i}', {}))[:3] for i in range(nc)]
    alp = [[f6(g.get(f'atime{i}', 0) / 65535.0), f6(g.get(f'key{i}', {}).get('a', 1))] for i in range(na)]
    return {'mode': 'fixed' if g.get('m_Mode', 0) == 1 else 'blend', 'color': col, 'alpha': alp}


def enc_mmg(c):
    """MinMaxGradient → [r, g, b, a] (Color) | {min, max} (TwoColors) | {gradient} | {minGradient, maxGradient} |
    {random} (RandomColor: a random point of the gradient)."""
    st = c.get('minMaxState', 0)
    if st == 0:
        return enc_color(c.get('maxColor', {}))
    if st == 2:
        return {'min': enc_color(c.get('minColor', {})), 'max': enc_color(c.get('maxColor', {}))}
    if st == 1:
        return {'gradient': enc_gradient(c.get('maxGradient', {}))}
    if st == 3:
        return {'minGradient': enc_gradient(c.get('minGradient', {})), 'maxGradient': enc_gradient(c.get('maxGradient', {}))}
    return {'random': enc_gradient(c.get('maxGradient', {}))}


def is_pptr(v):
    return isinstance(v, dict) and set(v) == {'m_FileID', 'm_PathID'}


def is_mmc(v):
    return isinstance(v, dict) and 'minMaxState' in v and 'scalar' in v and 'maxCurve' in v


def is_mmg(v):
    return isinstance(v, dict) and 'minMaxState' in v and 'maxColor' in v


def is_gradient(v):
    return isinstance(v, dict) and 'key0' in v and 'ctime0' in v


def is_curve(v):
    # an AnimationCurve's m_Curve is its key list (InheritVelocityModule / LifetimeByEmitterSpeedModule name a
    # MinMaxCurve m_Curve: those modules are dicts, encoded field by field)
    return isinstance(v, dict) and isinstance(v.get('m_Curve'), list)


def is_vec(v):
    return isinstance(v, dict) and v and set(v) <= {'x', 'y', 'z', 'w'} and all(isinstance(x, (int, float)) for x in v.values())


def is_rgba(v):
    return isinstance(v, dict) and set(v) == {'r', 'g', 'b', 'a'}


def enc_value(v, pptr):
    """Encode a typetree value for a descriptor: MinMaxCurve / MinMaxGradient / Gradient / AnimationCurve / PPtr
    (through `pptr(dict)`) / vectors / colours / floats; everything else recursively."""
    if is_pptr(v):
        return pptr(v)
    if is_mmc(v):
        return enc_mmc(v)
    if is_mmg(v):
        return enc_mmg(v)
    if is_gradient(v):
        return enc_gradient(v)
    if is_curve(v):
        return enc_keys(v)
    if is_rgba(v):
        return enc_color(v)
    if is_vec(v):
        return [f6(v[k]) for k in 'xyzw' if k in v]
    if isinstance(v, dict):
        return {k: enc_value(x, pptr) for k, x in v.items() if k != 'serializedVersion'}
    if isinstance(v, (list, tuple)):
        return [enc_value(x, pptr) for x in v]
    if isinstance(v, float):
        return f6(v)
    return v


def enum_name(table, v):
    try:
        i = int(v)
    except (TypeError, ValueError):
        return None
    return table[i] if 0 <= i < len(table) else str(i)


def state_value(state, floats, defaults=None):
    """A shader render-state value ({val, name}): when the state names a property, the material's float, else the
    property's default in the shader (Unity uses it for a property the material does not store); else the value
    written in the shader."""
    name = (state or {}).get('name') or ''
    if name and name != '<noninit>':
        if name in floats:
            return floats[name]
        if defaults and name in defaults:
            return defaults[name]
    return (state or {}).get('val', 0)


def render_state(pass_state, floats, defaults=None):
    """Resolved render state of one shader pass for a material: blend factors (colour src, dst, alpha src, dst) and
    op, ZTest, ZWrite, cull, colour mask."""
    v = lambda st: state_value(st, floats, defaults)  # noqa: E731
    rt = pass_state.get('rtBlend0', {})
    return {
        'blend': [enum_name(BLEND, v(rt.get('srcBlend'))), enum_name(BLEND, v(rt.get('destBlend'))),
                  enum_name(BLEND, v(rt.get('srcBlendAlpha'))), enum_name(BLEND, v(rt.get('destBlendAlpha')))],
        'blendOp': enum_name(BLEND_OP, v(rt.get('blendOp'))),
        'zTest': enum_name(COMPARE, v(pass_state.get('zTest'))),
        'zWrite': bool(v(pass_state.get('zWrite'))),
        'cull': enum_name(CULL, v(pass_state.get('culling'))),
        'colorMask': int(v(rt.get('colMask')) or 0),
    }


def decode_streamed(words):
    """A streamed clip (uint32 words) → [(time, [(curve, a, b, c, d)…])…]. Frame 0 sits at -FLT_MAX (start values),
    the last one at +inf (empty)."""
    raw = struct.pack('<%dI' % len(words), *words)
    frames, off = [], 0
    while off + 8 <= len(raw):
        t, n = struct.unpack_from('<fI', raw, off)
        off += 8
        keys = []
        for _ in range(n):
            if off + 20 > len(raw):
                break
            keys.append(struct.unpack_from('<i4f', raw, off))
            off += 20
        frames.append((t, keys))
    return frames


def streamed_curves(frames):
    """Per curve index, Hermite keys [[t, v, in, out]…] from the streamed frames: v = d, out = c of the key's own
    segment p(Δ) = aΔ³ + bΔ² + cΔ + d; in = the previous segment's slope at its end (3aΔ² + 2bΔ + c), null when that
    segment is stepped (a = b = c = 0 and the value jumps)."""
    seq = {}
    for t, keys in frames:
        if not (abs(t) < 1e30):
            continue
        for idx, a, b, c, d in keys:
            seq.setdefault(idx, []).append((t, a, b, c, d))
    out = {}
    for idx, ks in seq.items():
        rows = []
        for i, (t, a, b, c, d) in enumerate(ks):
            if i == 0:
                ins = c
            else:
                t0, a0, b0, c0, d0 = ks[i - 1]
                dt = t - t0
                if a0 == 0 and b0 == 0 and c0 == 0 and abs(d - d0) > 1e-9:
                    ins = None
                else:
                    ins = 3 * a0 * dt * dt + 2 * b0 * dt + c0
            stepped_out = (a == 0 and b == 0 and c == 0 and i + 1 < len(ks) and abs(ks[i + 1][4] - d) > 1e-9)
            rows.append([f6(t), f6(d), None if ins is None else f6(ins), None if stepped_out else f6(c)])
        out[idx] = rows
    return out


def dense_curves(dense, offset):
    """A dense clip (frame-major samples) → per curve index (offset + i), linear keys."""
    n, count = dense.get('m_FrameCount', 0), dense.get('m_CurveCount', 0)
    samples, rate, begin = dense.get('m_SampleArray', []) or [], dense.get('m_SampleRate', 30) or 30, dense.get('m_BeginTime', 0)
    out = {}
    if not count or not n:
        return out
    dt = 1.0 / rate
    for c in range(count):
        vals = [samples[f * count + c] for f in range(n) if f * count + c < len(samples)]
        rows = []
        for f, v in enumerate(vals):
            ins = (v - vals[f - 1]) / dt if f > 0 else 0.0
            outs = (vals[f + 1] - v) / dt if f + 1 < len(vals) else 0.0
            rows.append([f6(begin + f * dt), f6(v), f6(ins), f6(outs)])
        out[offset + c] = rows
    return out


def binding_dims(b):
    """How many curves one generic binding drives: a Transform position / scale / euler 3, a rotation 4, else 1."""
    if b.get('typeID') == 4 and b.get('attribute') in TRANSFORM_PROPS:
        return len(TRANSFORM_PROPS[b['attribute']][1])
    return 1


def material_attribute(attr):
    """(property-name CRC32 & 0x0FFFFFFF, component) of a material-property binding attribute (customType 22): the
    top four bits are the component — 0–3 a vector's x y z w, 4–7 a colour's r g b a, 8 a float."""
    return attr & 0x0FFFFFFF, MATERIAL_COMPONENTS.get(attr >> 28, str(attr >> 28))


def typetree_paths(tree, prefix='', depth=0, out=None):
    """Every dotted field path of a typetree (lists are not entered) — the candidates of a generic binding."""
    out = set() if out is None else out
    if depth > 6 or not isinstance(tree, dict):
        return out
    for k, v in tree.items():
        p = f'{prefix}.{k}' if prefix else k
        out.add(p)
        if isinstance(v, dict):
            typetree_paths(v, p, depth + 1, out)
    return out


def est_live(ps):
    """Rough peak count of live particles of one encoded ParticleSystem (descriptor stats only)."""
    def top(v):
        if isinstance(v, (int, float)):
            return abs(v)
        if isinstance(v, dict):
            if 'max' in v:
                return max(abs(v.get('min') or 0), abs(v.get('max') or 0))
            keys = (v.get('curve') or []) + (v.get('maxCurve') or []) + (v.get('minCurve') or [])
            return abs(v.get('scalar') or 0) * max([abs(k[1] or 0) for k in keys] or [0])
        return 0
    im = ps.get('InitialModule', {})
    life, dur = top(im.get('startLifetime', 0)), ps.get('lengthInSec') or 1
    em = ps.get('EmissionModule')
    rate = top(em.get('rateOverTime', 0)) if em else 0
    bursts = sum(top(b.get('countCurve', 0)) * max(1, b.get('cycleCount', 1) or 1) for b in (em or {}).get('m_Bursts', []))
    span = life if ps.get('looping') else min(life, dur)
    n = rate * span + (bursts * min(1.0, life / max(dur, 1e-3)) if ps.get('looping') else bursts)
    return min(im.get('maxNumParticles', 1000) or 1000, n)


def bundle_nodes(path, lz4block, lz4ak):
    """Node names (CAB-…) of a UnityFS bundle from its header and block info."""
    def cstr(f):
        b = bytearray()
        while True:
            c = f.read(1)
            if not c or c == b'\0':
                return b.decode('utf-8', 'replace')
            b += c
    with open(path, 'rb') as f:
        if cstr(f) != 'UnityFS':
            return []
        ver = struct.unpack('>I', f.read(4))[0]
        cstr(f)
        cstr(f)
        size, csz, usz, flags = struct.unpack('>qIII', f.read(20))
        if ver >= 7:
            f.seek((f.tell() + 15) // 16 * 16)
        if flags & 0x80:
            f.seek((size or os.path.getsize(path)) - csz)
        data = f.read(csz)
    comp = flags & 0x3F
    raw = data if comp == 0 else lz4block.decompress(data, usz) if comp in (2, 3) else lz4ak(data, usz) if comp == 4 else None
    if raw is None:
        return []
    off = 16
    nb = struct.unpack_from('>i', raw, off)[0]
    off += 4 + nb * 10
    nn = struct.unpack_from('>i', raw, off)[0]
    off += 4
    names = []
    for _ in range(nn):
        off += 20
        e = raw.index(b'\0', off)
        names.append(raw[off:e].decode())
        off = e + 1
    return names


class AssetEnv:
    """A UnityPy environment that loads the CABs a PPtr names on demand (scan_cabs), resolves PPtrs across files and
    caches typetrees / script class names."""

    def __init__(self, tree, cabs):
        import aklz4  # noqa: F401  (registers the LZ4AK decoder)
        import UnityPy
        self.tree = tree          # common.Tree: bundle path (relative, as the client lists it) → file
        self.env = UnityPy.Environment()
        self.cabs = cabs
        self.loaded = {}
        self.sf = {}
        self._tt = {}
        self._script = {}

    def load(self, path):
        """Load a bundle (once); returns its serialized files."""
        path = str(path)
        if path in self.loaded:
            return self.loaded[path]
        before = set(self.sf)
        self.env.load_file(path)
        self._index()
        self.loaded[path] = [self.sf[k] for k in self.sf if k not in before]
        return self.loaded[path]

    def load_rel(self, rel):
        return self.load(self.tree.path(rel))

    def _index(self):
        def walk(f):
            for name, sub in getattr(f, 'files', {}).items():
                if hasattr(sub, 'objects') and hasattr(sub, 'externals'):
                    self.sf.setdefault(name.lower(), sub)
                else:
                    walk(sub)
        for f in list(self.env.files.values()):
            walk(f)

    def sfile(self, cab):
        cab = cab.lower()
        if cab not in self.sf and cab in self.cabs:
            try:
                self.load(self.cabs[cab])
            except Exception:
                pass
        return self.sf.get(cab)

    def resolve(self, sfile, pptr):
        """(file, object) of a typetree PPtr seen in `sfile`; ('builtin', path id) for Unity's default resources;
        (None, None) when null or unresolvable."""
        if not isinstance(pptr, dict):
            return None, None
        fid, pid = pptr.get('m_FileID', 0), pptr.get('m_PathID', 0)
        if not pid:
            return None, None
        if fid == 0:
            tgt = sfile
        else:
            try:
                ext = sfile.externals[fid - 1].path
            except (IndexError, AttributeError):
                return None, None
            name = ext.replace('\\', '/').split('/')[-1]
            if 'unity default resources' in ext.lower() or 'unity_builtin' in ext.lower():
                return 'builtin', pid
            tgt = self.sfile(name)
            if tgt is None:
                return None, None
        o = tgt.objects.get(pid)
        return (tgt, o) if o is not None else (None, None)

    def tt(self, o):
        k = (id(o.assets_file), o.path_id)
        if k not in self._tt:
            self._tt[k] = o.read_typetree()
        return self._tt[k]

    def script(self, o):
        """(namespace, class) of a MonoBehaviour."""
        k = (id(o.assets_file), o.path_id)
        if k not in self._script:
            try:
                d = self.tt(o)
                f, ms = self.resolve(o.assets_file, d.get('m_Script'))
                st = self.tt(ms) if ms is not None and f != 'builtin' else {}
                self._script[k] = (st.get('m_Namespace', ''), st.get('m_ClassName', '?'))
            except Exception:
                self._script[k] = ('', '?')
        return self._script[k]

    def prefabs(self, rel, full=False):
        """prefab name (or full container path with `full`) → GameObject reader, for the containers of bundle `rel`
        only (loading it when needed)."""
        out = {}
        for sf in self.load_rel(rel):
            cont = getattr(sf, 'container', None) or {}
            for path, obj in cont.items():
                if not path.endswith('.prefab'):
                    continue
                try:
                    o = obj.deref() if hasattr(obj, 'deref') else obj
                except Exception:
                    continue
                out.setdefault(path if full else path.split('/')[-1][:-len('.prefab')], o)
        return out


def go_children(env, go):
    """Child GameObjects of a GameObject (through its Transform)."""
    d = env.tt(go)
    for c in d.get('m_Component', []):
        f, o = env.resolve(go.assets_file, c.get('component'))
        if o is None or f == 'builtin' or o.type.name not in ('Transform', 'RectTransform'):
            continue
        kids = []
        for ch in env.tt(o).get('m_Children', []):
            tf, to = env.resolve(o.assets_file, ch)
            if to is None or tf == 'builtin':
                continue
            gf, g = env.resolve(to.assets_file, env.tt(to).get('m_GameObject'))
            if g is not None and gf != 'builtin':
                kids.append(g)
        return kids
    return []
EFFECT_KEYS = frozenset()   # every effect prefab key of the client (set in each worker: the behaviours' references)


def string_values(v, out):
    """Every string inside an encoded value."""
    if isinstance(v, str):
        out.add(v)
    elif isinstance(v, dict):
        for x in v.values():
            string_values(x, out)
    elif isinstance(v, list):
        for x in v:
            string_values(x, out)
    return out


class Exporter:
    """Writes the descriptors, textures and meshes of the effect prefabs of one AssetEnv into <out>/fx."""

    def __init__(self, env, out_root, log=print, texture_format='webp'):
        self.env = env
        self.out = Path(out_root) / FX_SUB
        self.log = log
        self.texture_format = texture_format
        self.textures = {}      # key → meta
        self.meshes = {}        # key → meta
        self._tex_keys = {}     # (file id, path id) → key
        self._mesh_keys = {}
        self._shader = {}

    # -- textures / meshes --------------------------------------------------------------------------------------------
    def texture(self, f, o):
        k = (id(f), o.path_id)
        if k in self._tex_keys:
            return self._tex_keys[k]
        key = None
        try:
            key = self._export_texture(o)
        except Exception as e:
            self.log(f'  warn texture #{o.path_id}: {e}')
        self._tex_keys[k] = key
        return key

    def _export_texture(self, o):
        from PIL import Image
        t = o.read()
        d = self.env.tt(o)
        img = t.image
        if img is None:
            return None
        h = hashlib.sha1(f'{img.mode}:{img.size}'.encode())
        h.update(img.tobytes())                               # the pixels: identical copies in other bundles share a key
        key = f'{FX_SAFE.sub("_", t.m_Name or "tex").strip("._") or "tex"}-{h.hexdigest()[:8]}'
        if key in self.textures:
            return key
        has_alpha = 'A' in img.getbands() and img.getchannel('A').getextrema()[0] < 255
        img = img.convert('RGBA') if has_alpha else img.convert('RGB')
        tex_dir = self.out / 'tex'
        suffix = self.texture_format
        full = tex_dir / f'{key}.{suffix}'
        half = tex_dir / 'half' / f'{key}.{suffix}'
        meta = {'name': t.m_Name, 'w': t.m_Width, 'h': t.m_Height, 'format': TEXTURE_FORMATS.get(d.get('m_TextureFormat'), str(d.get('m_TextureFormat'))),
                'mips': d.get('m_MipCount', 1), 'srgb': d.get('m_ColorSpace', 1) == 1, 'alpha': has_alpha,
                'file': f'tex/{key}.{suffix}', 'half': None}
        if suffix != 'webp':
            meta['encoding'] = suffix
        ts = d.get('m_TextureSettings', {})
        meta.update({'wrapU': ['repeat', 'clamp', 'mirror', 'mirrorOnce'][min(3, ts.get('m_WrapU', 0))],
                     'wrapV': ['repeat', 'clamp', 'mirror', 'mirrorOnce'][min(3, ts.get('m_WrapV', 0))],
                     'filter': ['point', 'bilinear', 'trilinear'][min(2, ts.get('m_FilterMode', 1))], 'aniso': ts.get('m_Aniso', 0)})
        save_texture(img, full, suffix)
        if t.m_Width >= HALF_MIN and t.m_Height >= HALF_MIN:
            size = (max(1, t.m_Width // 2), max(1, t.m_Height // 2))
            small = img.convert('RGBa').resize(size, Image.LANCZOS).convert('RGBA') if has_alpha else img.resize(size, Image.LANCZOS)
            save_texture(small, half, suffix)
            meta['half'] = f'tex/half/{key}.{suffix}'
        self.textures[key] = meta
        return key

    def mesh(self, f, o):
        if f == 'builtin':
            return f'builtin:{BUILTIN_MESHES.get(o, o)}'
        k = (id(f), o.path_id)
        if k in self._mesh_keys:
            return self._mesh_keys[k]
        key = None
        try:
            key = self._export_mesh(o)
        except Exception as e:
            self.log(f'  warn mesh #{o.path_id}: {e}')
        self._mesh_keys[k] = key
        return key

    def _export_mesh(self, o):
        from UnityPy.helpers.MeshHelper import MeshHandler
        m = o.read()
        h = MeshHandler(m)
        h.process()
        flat = lambda rows, n: [f6(x) for r in (rows or []) for x in list(r)[:n]]  # noqa: E731
        doc = {'format': 'fx-mesh', 'version': MESH_VERSION, 'name': m.m_Name, 'vertexCount': h.m_VertexCount,
               'positions': flat(h.m_Vertices, 3)}
        if h.m_Normals:
            doc['normals'] = flat(h.m_Normals, 3)
        if h.m_UV0:
            doc['uv0'] = flat(h.m_UV0, 2)
        if h.m_UV1:
            doc['uv1'] = flat(h.m_UV1, 2)
        if h.m_Colors:
            doc['colors'] = [f6(x) for x in norm_channel(flat(h.m_Colors, 4), color_format(m, h))]
        doc['submeshes'] = [[i for tri in sub for i in tri] for sub in h.get_triangles()]
        bone_i, bone_w = skin_rows(h.m_BoneIndices, h.m_BoneWeights, h.m_VertexCount)
        if bone_i:                                            # four influences per vertex (skin_rows)
            doc['boneWeights'] = bone_w
            doc['boneIndices'] = bone_i
            doc['bindPoses'] = [[f6(bp.get(f'e{r}{c}', 0)) for r in range(4) for c in range(4)] for bp in (self.env.tt(o).get('m_BindPose') or [])]
        body = json.dumps(doc, separators=(',', ':'))
        key = f'{FX_SAFE.sub("_", m.m_Name or "mesh").strip("._") or "mesh"}-{hashlib.sha1(body.encode()).hexdigest()[:8]}'
        if key not in self.meshes:
            path = self.out / 'mesh' / f'{key}.json'
            write_atomic(path, body.encode('utf-8'))
            self.meshes[key] = {'name': m.m_Name, 'verts': h.m_VertexCount, 'file': f'mesh/{key}.json'}
        return key

    # -- shaders / materials ------------------------------------------------------------------------------------------
    def shader_info(self, f, o):
        """Name, declared properties (type, default), first-subshader pass states and queue tag of a shader."""
        k = (id(f), o.path_id)
        if k not in self._shader:
            info = {'name': None, 'props': None, 'passes': [], 'queue': None}
            try:
                d = self.env.tt(o)
                pf = d.get('m_ParsedForm', {})
                info['name'] = pf.get('m_Name')
                info['props'] = {p.get('m_Name'): {'type': p.get('m_Type'), 'default': [p.get(f'm_DefValue[{i}]', 0) for i in range(4)],
                                                   'texture': (p.get('m_DefTexture') or {}).get('m_DefaultName')}
                                 for p in pf.get('m_PropInfo', {}).get('m_Props', [])}
                subs = pf.get('m_SubShaders', [])
                if subs:
                    info['passes'] = [p.get('m_State', {}) for p in subs[0].get('m_Passes', [])]
                    tags = dict(subs[0].get('m_Tags', {}).get('tags', []))
                    info['queue'] = tags.get('QUEUE') or tags.get('Queue')
            except Exception as e:
                self.log(f'  warn shader #{o.path_id}: {e}')
            self._shader[k] = info
        return self._shader[k]

    def material(self, f, o):
        """A material entry: shader name, resolved pass states, queue, keywords and the shader's declared properties —
        the material's values, the shader defaults for those it does not store (`defaults` lists their names)."""
        d = self.env.tt(o)
        sp = d.get('m_SavedProperties', {})
        floats = {k: v for k, v in sp.get('m_Floats', [])}
        ints = {k: v for k, v in sp.get('m_Ints', [])} if sp.get('m_Ints') else {}
        floats.update({k: v for k, v in ints.items() if k not in floats})
        cols = {k: c for k, c in sp.get('m_Colors', [])}
        sf, so = self.env.resolve(o.assets_file, d.get('m_Shader'))
        sh = self.shader_info(sf, so) if so is not None and sf != 'builtin' else {'name': None, 'props': None, 'passes': [], 'queue': None}
        props = sh['props']
        defaults = {n: p['default'][0] for n, p in (props or {}).items() if p['type'] in (2, 3, 5)}
        out_f, out_c, tex, filled = {}, {}, {}, []
        texenv = {k: te for k, te in sp.get('m_TexEnvs', [])}
        names = list(props) if props is not None else list(floats) + list(cols) + list(texenv)
        for name in names:
            ptype = props[name]['type'] if props is not None else (2 if name in floats else 0 if name in cols else 4)
            if ptype in (2, 3, 5):
                if name in floats:
                    out_f[name] = f6(floats[name])
                elif props is not None:
                    out_f[name] = f6(props[name]['default'][0])
                    filled.append(name)
            elif ptype in (0, 1):
                if name in cols:
                    out_c[name] = enc_color(cols[name])
                elif props is not None:
                    out_c[name] = [f6(x) for x in props[name]['default']]
                    filled.append(name)
            elif ptype == 4:
                te = texenv.get(name)
                if te is None:
                    tex[name] = {'tex': None, 'default': props[name]['texture'] if props is not None else None, 'st': [1, 1, 0, 0]}
                    filled.append(name)
                    continue
                tf, to = self.env.resolve(o.assets_file, te.get('m_Texture'))
                key = None
                if tf == 'builtin':
                    key = f'builtin:{to}'
                elif to is not None and to.type.name == 'Texture2D':
                    key = self.texture(tf, to)
                s, off = te.get('m_Scale', {}), te.get('m_Offset', {})
                tex[name] = {'tex': key, 'st': [f6(s.get('x', 1)), f6(s.get('y', 1)), f6(off.get('x', 0)), f6(off.get('y', 0))]}
                if key is None:
                    tex[name]['default'] = props[name]['texture'] if props is not None else None
        kw = d.get('m_ValidKeywords') or d.get('m_ShaderKeywords') or []
        if isinstance(kw, str):
            kw = kw.split()
        queue = d.get('m_CustomRenderQueue', -1)
        m = {
            'name': d.get('m_Name'), 'shader': sh['name'],
            'passes': [render_state(p, floats, defaults) for p in sh['passes']],
            'queue': queue if queue is not None and queue >= 0 else sh['queue'],
            'keywords': sorted(kw), 'floats': out_f, 'colors': out_c, 'textures': tex,
        }
        if filled:
            m['defaults'] = sorted(filled)
        return m

    # -- one prefab ---------------------------------------------------------------------------------------------------
    def prefab(self, key, root, bundle):
        """Write prefabs/<file>.json for the GameObject tree under `root`; returns the index entry."""
        env = self.env
        nodes, ids, comps = [], {}, {}
        order = [(root, None)]
        while order:                                          # depth first, children in Transform order
            go, parent = order.pop(0)
            nid = len(nodes)
            ids[(id(go.assets_file), go.path_id)] = nid
            gd = env.tt(go)
            nodes.append({'id': nid, 'name': gd.get('m_Name', ''), 'parent': parent, 'children': [],
                          'active': bool(gd.get('m_IsActive', 1)), '_go': go})
            if parent is not None:
                nodes[parent]['children'].append(nid)
            order[0:0] = [(k, nid) for k in go_children(env, go)]
            for c in gd.get('m_Component', []):
                cf, co = env.resolve(go.assets_file, c.get('component'))
                if co is not None and cf != 'builtin':
                    comps[(id(co.assets_file), co.path_id)] = (nid, co.type.name, co)
        ctx = PrefabCtx(self, nodes, ids, comps)
        stats = {'nodes': len(nodes), 'particleSystems': 0, 'liveParticles': 0, 'duration': 0.0, 'looping': False}
        for n in nodes:
            ctx.node(n, n.pop('_go'), stats)
        ctx.finish()
        stats['liveParticles'] = round(stats['liveParticles'])
        stats['duration'] = None if stats['looping'] else f6(stats['duration'])
        refs = set()
        for n in nodes:
            for b in n.get('behaviours', []):
                refs |= {x.lower() for x in string_values(b['fields'], set()) if x.lower() in EFFECT_KEYS and x.lower() != key}
        doc = {'format': 'fx-prefab', 'version': FORMAT_VERSION, 'key': key, 'bundle': bundle, 'root': 0,
               'nodes': nodes, 'materials': ctx.materials, 'clips': ctx.clips, 'textures': sorted(ctx.tex_used),
               'meshes': sorted(ctx.mesh_used), 'refs': sorted(refs), 'stats': stats}
        body = json.dumps(doc, ensure_ascii=False, separators=(',', ':'))
        write_atomic(self.out / 'prefabs' / f'{fx_file(key)}.json', body.encode('utf-8'))
        spawn, follow = prefab_anchor(nodes)
        return {'file': f'prefabs/{fx_file(key)}.json', 'bundle': bundle, 'bytes': len(body),
                'textures': sorted(ctx.tex_used), 'meshes': sorted(ctx.mesh_used), 'refs': sorted(refs), **stats,
                **({'spawn': spawn} if spawn is not None else {}), **({'follow': follow} if follow is not None else {})}


class PrefabCtx:
    """Per-prefab state: node / component ids, the material and clip tables, PPtr encoding."""

    def __init__(self, ex, nodes, ids, comps):
        self.ex, self.env, self.nodes, self.ids, self.comps = ex, ex.env, nodes, ids, comps
        self.materials, self._mat = [], {}
        self.clips, self._clip, self._pending = [], {}, []
        self.tex_used, self.mesh_used = set(), set()
        self._names = {}

    def pptr(self, sfile):
        """PPtr encoder for typetrees read from `sfile`: a node of this prefab ({node[, component]}), a material /
        mesh / texture / clip of the descriptor, a built-in asset, else {asset, name}; null when null or unresolvable."""
        def enc(p):
            f, o = self.env.resolve(sfile, p)
            if o is None:
                return None
            if f == 'builtin':
                return {'builtin': BUILTIN_MESHES.get(o, o)}
            k = (id(o.assets_file), o.path_id)
            t = o.type.name
            if t == 'GameObject' and k in self.ids:
                return {'node': self.ids[k]}
            if k in self.comps:
                nid, ct, _ = self.comps[k]
                return {'node': nid, 'component': ct}
            if t == 'Material':
                return {'material': self.material(f, o)}
            if t == 'Mesh':
                return {'mesh': self.mesh(f, o)}
            if t == 'Texture2D':
                key = self.ex.texture(f, o)
                if key:
                    self.tex_used.add(key)
                return {'texture': key}
            if t == 'AnimationClip':
                return {'clip': self.clip(f, o, None)}
            if t in ('MonoScript', 'Shader'):
                return None
            try:
                name = self.env.tt(o).get('m_Name')
            except Exception:
                name = None
            return {'asset': t, 'name': name}
        return enc

    def material(self, f, o):
        k = (id(o.assets_file), o.path_id)
        if k not in self._mat:
            m = self.ex.material(f, o)
            for t in m['textures'].values():
                if t['tex'] and not t['tex'].startswith('builtin:'):
                    self.tex_used.add(t['tex'])
            self._mat[k] = len(self.materials)
            self.materials.append(m)
        return self._mat[k]

    def mesh(self, f, o):
        key = self.ex.mesh(f, o)
        if key and not key.startswith('builtin:'):
            self.mesh_used.add(key)
        return key

    def materials_of(self, sfile, d):
        out = []
        for m in d.get('m_Materials', []):
            f, o = self.env.resolve(sfile, m)
            out.append(self.material(f, o) if o is not None and f != 'builtin' else None)
        return out

    def node(self, n, go, stats):
        env = self.env
        gd = env.tt(go)
        for c in gd.get('m_Component', []):
            f, o = env.resolve(go.assets_file, c.get('component'))
            if o is None or f == 'builtin':
                continue
            t = o.type.name
            try:
                d = env.tt(o)
            except Exception:
                n.setdefault('ignored', []).append(t)
                continue
            pp = self.pptr(o.assets_file)
            enc = lambda v: enc_value(v, pp)  # noqa: E731
            if t in ('Transform', 'RectTransform'):
                p, q, s = d['m_LocalPosition'], d['m_LocalRotation'], d['m_LocalScale']
                n['pos'] = [f6(p['x']), f6(p['y']), f6(p['z'])]
                n['rot'] = [f6(q['x']), f6(q['y']), f6(q['z']), f6(q['w'])]
                n['scale'] = [f6(s['x']), f6(s['y']), f6(s['z'])]
            elif t == 'ParticleSystem':
                ps = {k: enc(d[k]) for k in PS_TOP if k in d}
                for m in PS_MODULES:
                    md = d.get(m)
                    if isinstance(md, dict) and (md.get('enabled') or m == 'InitialModule'):
                        ps[m] = enc({k: v for k, v in md.items() if k != 'enabled'})
                if 'ShapeModule' in ps:
                    ps['ShapeModule']['typeName'] = enum_name(SHAPE_TYPES, ps['ShapeModule'].get('type'))
                n['particleSystem'] = ps
                stats['particleSystems'] += 1
                if n['active']:
                    stats['liveParticles'] += est_live(ps)
                if ps.get('looping'):
                    stats['looping'] = True
                im = ps.get('InitialModule', {})
                life = im.get('startLifetime', 0)
                life = life if isinstance(life, (int, float)) else (life.get('max') if isinstance(life, dict) and 'max' in life
                                                                    else abs((life or {}).get('scalar') or 1))
                delay = ps.get('startDelay', 0)
                delay = delay if isinstance(delay, (int, float)) else ((delay or {}).get('max') or 0)
                stats['duration'] = max(stats['duration'], (delay or 0) + (ps.get('lengthInSec') or 0) + (life or 0))
            elif t == 'ParticleSystemRenderer':
                r = {k: enc(d[k]) for k in RENDERER_COMMON + PSR_FIELDS if k in d}
                r['renderMode'] = enum_name(RENDER_MODES, d.get('m_RenderMode'))
                r['renderAlignment'] = enum_name(RENDER_ALIGN, d.get('m_RenderAlignment'))
                r['vertexStreams'] = [enum_name(VERTEX_STREAMS, v) for v in d.get('m_VertexStreams', [])]
                r['materials'] = self.materials_of(o.assets_file, d)
                n['particleSystemRenderer'] = r
            elif t in ('MeshRenderer', 'TrailRenderer', 'LineRenderer', 'SkinnedMeshRenderer', 'SpriteRenderer'):
                fields = {'TrailRenderer': TRAIL_FIELDS, 'LineRenderer': LINE_FIELDS, 'SkinnedMeshRenderer': SKIN_FIELDS}.get(t, ())
                r = {k: enc(d[k]) for k in RENDERER_COMMON + fields if k in d}
                r['materials'] = self.materials_of(o.assets_file, d)
                n[t[0].lower() + t[1:]] = r
            elif t == 'MeshFilter':
                mf, mo = env.resolve(o.assets_file, d.get('m_Mesh'))
                n['meshFilter'] = self.mesh(mf, mo) if mo is not None else None
            elif t == 'Animator':
                cf, co = env.resolve(o.assets_file, d.get('m_Controller'))
                clips, cname = [], None
                if co is not None and cf != 'builtin':
                    cd = env.tt(co)
                    cname = cd.get('m_Name')
                    for cp in cd.get('m_AnimationClips', []):
                        kf, ko = env.resolve(co.assets_file, cp)
                        if ko is not None and kf != 'builtin':
                            clips.append(self.clip(kf, ko, n['id']))
                n['animator'] = {'controller': cname, 'clips': clips, 'default': clips[0] if clips else None,
                                 'enabled': bool(d.get('m_Enabled', 1)), 'cullingMode': d.get('m_CullingMode'),
                                 'updateMode': d.get('m_UpdateMode')}
            elif t == 'Animation':
                clips = []
                for cp in d.get('m_Animations', []):
                    kf, ko = env.resolve(o.assets_file, cp)
                    if ko is not None and kf != 'builtin':
                        clips.append(self.clip(kf, ko, n['id']))
                df, do = env.resolve(o.assets_file, d.get('m_Animation'))
                default = self.clip(df, do, n['id']) if do is not None and df != 'builtin' else (clips[0] if clips else None)
                n['animation'] = {'clips': clips, 'default': default, 'playAutomatically': bool(d.get('m_PlayAutomatically', 1)),
                                  'wrapMode': d.get('m_WrapMode', 0), 'enabled': bool(d.get('m_Enabled', 1))}
            elif t == 'MonoBehaviour':
                ns, cls = env.script(o)
                fields = {k: enc(v) for k, v in d.items() if k not in SKIP_FIELDS}
                n.setdefault('behaviours', []).append({'class': cls, 'namespace': ns, 'enabled': bool(d.get('m_Enabled', 1)),
                                                       'fields': fields})
            elif t == 'GameObject':
                continue
            else:
                n.setdefault('ignored', []).append(t)

    # -- clips --------------------------------------------------------------------------------------------------------
    def clip(self, f, o, owner):
        """Index of the clip in this descriptor (decoded in finish(), once every node and material is known); its
        curve paths resolve against node `owner`, the GameObject of the Animator / Animation that plays it."""
        k = (id(o.assets_file), o.path_id, owner)
        if k not in self._clip:
            self._clip[k] = len(self.clips)
            self.clips.append(None)
            self._pending.append((self._clip[k], o, owner))
        return self._clip[k]

    def finish(self):
        for i, o, owner in self._pending:
            try:
                self.clips[i] = self.decode_clip(o, owner)
            except Exception as e:
                self.ex.log(f'  warn clip #{o.path_id}: {e!r}')
                self.clips[i] = {'name': None, 'error': str(e)[:200], 'curves': []}
        self._pending = []

    def _paths(self, owner):
        """Relative path (from node `owner`) → node id, for every node under it ('' = the owner itself)."""
        out = {}
        if owner is None:
            return out
        def walk(nid, path):
            out[path] = nid
            for ch in self.nodes[nid]['children']:
                walk(ch, f'{path}/{self.nodes[ch]["name"]}' if path else self.nodes[ch]['name'])
        walk(owner, '')
        return out

    def _component(self, nid, type_name):
        for n, t, o in self.comps.values():
            if n == nid and t == type_name:
                return o
        return None

    def _generic_names(self, nid, type_id):
        """(CRC32 → dotted field path, CRC32 & 0x0FFFFFFF → path) of the component a generic binding targets."""
        t = CLASS_IDS.get(type_id)
        o = self._component(nid, t) if nid is not None and t else None
        if o is None:
            return {}, {}
        k = (nid, t)
        if k not in self._names:
            paths = typetree_paths(self.env.tt(o))
            exact = {zlib.crc32(p.encode()): p for p in paths}
            self._names[k] = (exact, {c & 0x0FFFFFFF: p for c, p in exact.items()})
        return self._names[k]

    def _material_names(self, nid):
        """CRC32 & 0x0FFFFFFF → property name, for the materials of the renderers on node `nid` (plus common ones)."""
        names = {'_TintColor', '_MainColor', '_Color', '_MainTex_ST', '_Amount', '_DissolveTex_ST', '_DisturTex_ST',
                 '_DisturbTex_ST', '_Opacity', '_BorderWidth', '_IntensityU', '_IntensityV', '_Amount_01', '_Amount_02'}
        node = self.nodes[nid] if nid is not None else {}
        for key in ('meshRenderer', 'particleSystemRenderer', 'trailRenderer', 'lineRenderer', 'skinnedMeshRenderer'):
            for mi in (node.get(key) or {}).get('materials', []) or []:
                if mi is not None:
                    m = self.materials[mi]
                    names.update(m['floats'])
                    names.update(m['colors'])
                    names.update(f'{t}_ST' for t in m['textures'])
        return {zlib.crc32(n.encode()) & 0x0FFFFFFF: n for n in names}

    def decode_clip(self, o, owner):
        d = self.env.tt(o)
        paths = self._paths(owner)
        by_hash = {zlib.crc32(p.encode()): (p, n) for p, n in paths.items()}
        clip = {'name': d.get('m_Name'), 'legacy': bool(d.get('m_Legacy')), 'sampleRate': f6(d.get('m_SampleRate', 30)),
                'wrapMode': d.get('m_WrapMode', 0),
                'events': [{'time': f6(e.get('time')), 'function': e.get('functionName'), 'data': e.get('data'),
                            'float': f6(e.get('floatParameter')), 'int': e.get('intParameter')} for e in d.get('m_Events', [])],
                'curves': []}
        if d.get('m_Legacy'):
            self._legacy_curves(d, paths, clip)
            ends = [c['keys'][-1][0] for c in clip['curves'] if c['keys']] or [0]
            clip['length'] = f6(max(ends))
            clip['start'] = 0
            clip['loop'] = d.get('m_WrapMode', 0) == 2
            return clip
        mc = d.get('m_MuscleClip', {})
        clip['length'] = f6(mc.get('m_StopTime', 0) - mc.get('m_StartTime', 0))
        clip['start'] = f6(mc.get('m_StartTime', 0))
        clip['loop'] = bool(mc.get('m_LoopTime'))
        data = mc.get('m_Clip', {}).get('data', {})
        streamed = data.get('m_StreamedClip', {})
        dense = data.get('m_DenseClip', {})
        const = data.get('m_ConstantClip', {}).get('data', []) or []
        n_s = streamed.get('curveCount', 0)
        n_d = dense.get('m_CurveCount', 0)
        curves = streamed_curves(decode_streamed(streamed.get('data', []) or []))
        curves.update(dense_curves(dense, n_s))
        for i, v in enumerate(const):
            curves[n_s + n_d + i] = [[clip['start'], f6(v), 0, 0]]
        idx = 0
        for b in d.get('m_ClipBindingConstant', {}).get('genericBindings', []):
            dims = binding_dims(b)
            path, nid = by_hash.get(b.get('path'), (None, None))
            base = {'node': nid, 'path': path, 'type': CLASS_IDS.get(b.get('typeID'), str(b.get('typeID')))}
            if path is None:
                base['pathHash'] = b.get('path')
            if b.get('typeID') == 4 and b.get('attribute') in TRANSFORM_PROPS:
                prop, comps = TRANSFORM_PROPS[b['attribute']]
                for j, comp in enumerate(comps):
                    clip['curves'].append({**base, 'property': f'{prop}.{comp}', 'keys': curves.get(idx + j, [])})
            else:
                attr = b.get('attribute', 0)
                if b.get('typeID') == 1:
                    prop = 'm_IsActive' if attr == zlib.crc32(b'm_IsActive') else f'crc:{attr}'
                elif b.get('customType') == 22:
                    h, comp = material_attribute(attr)
                    name = self._material_names(nid).get(h)
                    prop = f'material.{name or f"crc:{h}"}' + (f'.{comp}' if comp else '')
                else:
                    exact, masked = self._generic_names(nid, b.get('typeID'))
                    prop = exact.get(attr) or masked.get(attr & 0x0FFFFFFF) or f'crc:{attr}'
                cur = {**base, 'property': prop, 'keys': curves.get(idx, [])}
                if b.get('customType'):
                    cur['customType'] = b.get('customType')
                if b.get('isPPtrCurve'):
                    cur['pptr'] = True
                clip['curves'].append(cur)
            idx += dims
        return clip

    def _legacy_curves(self, d, paths, clip):
        def vec_curves(key, prop, comps):
            for c in d.get(key, []) or []:
                path = c.get('path', '')
                for comp in comps:
                    rows = []
                    for kf in c.get('curve', {}).get('m_Curve', []):
                        val, ins, outs = kf.get('value', {}), kf.get('inSlope', {}), kf.get('outSlope', {})
                        rows.append([f6(kf.get('time', 0)), f6(val.get(comp, 0)), f6(ins.get(comp, 0)), f6(outs.get(comp, 0))])
                    clip['curves'].append({'node': paths.get(path), 'path': path, 'type': 'Transform',
                                           'property': f'{prop}.{comp}', 'keys': rows})
        vec_curves('m_PositionCurves', 'localPosition', 'xyz')
        vec_curves('m_RotationCurves', 'localRotation', 'xyzw')
        vec_curves('m_EulerCurves', 'localEulerAnglesRaw', 'xyz')
        vec_curves('m_ScaleCurves', 'localScale', 'xyz')
        for c in d.get('m_FloatCurves', []) or []:
            path = c.get('path', '')
            clip['curves'].append({'node': paths.get(path), 'path': path,
                                   'type': CLASS_IDS.get(c.get('classID'), str(c.get('classID'))),
                                   'property': c.get('attribute'), 'keys': enc_keys(c.get('curve'))})


def save_texture(img, path, encoding='webp'):
    import io
    buf = io.BytesIO()
    if encoding == 'webp':
        img.save(buf, 'WEBP', quality=WEBP_QUALITY, method=WEBP_METHOD)
    elif encoding == 'png':
        img.save(buf, 'PNG')
    else:
        raise ValueError('effect texture format must be png or webp')
    write_atomic(path, buf.getvalue())


def write_atomic(path, data):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f'.{path.name}.{os.getpid()}.tmp')
    tmp.write_bytes(data)
    os.replace(tmp, path)
# Unity VertexFormat (2019+) of a normalized integer vertex channel → its divisor (UNorm8, SNorm8, UNorm16, SNorm16)
NORM_FORMATS = {2: 255.0, 3: 127.0, 4: 65535.0, 5: 32767.0}


def norm_channel(values, fmt):
    """A vertex channel's values as floats: a normalized integer format (NORM_FORMATS) divided to 0…1 (−1…1 for the
    signed ones, clamped), anything else (Float, Float16; None: unknown or already normalized) unchanged."""
    div = NORM_FORMATS.get(fmt)
    return list(values) if div is None else [max(-1.0, x / div) for x in values]


def skin_rows(indices, weights, count):
    """A skinned mesh's bone influences as the mesh files store them: four (index, weight) pairs per vertex, flat —
    (boneIndices, boneWeights), or (None, None) without bone indices. UnityPy hands the vertex channels over as they
    are stored: a Unity 2019+ mesh keeps 1–4 influences per vertex (the BlendIndices / BlendWeight channels' dimension —
    2 for 铃兰 S3's fox tails, 琴柳's flags, 森蚺 S2) and drops the BlendWeight channel when every vertex follows a
    single bone (weight 1: 伊芙利特 S3's flame tongues, 凯尔希 S1, 8 of 铃兰's 9 tails); the legacy m_Skin and a
    compressed mesh give four. Missing pairs are (0, 0)."""
    if not indices:
        return None, None
    out_i, out_w = [], []
    for v in range(count):
        ri = [int(x) for x in list(indices[v])[:4]] if v < len(indices) else []
        if weights:
            rw = [f6(x) for x in list(weights[v])[:4]] if v < len(weights) else []
        else:
            rw = [1.0] if ri else []                          # one bone per vertex: no BlendWeight channel, weight 1
        rw = rw[:len(ri)]
        out_i += ri + [0] * (4 - len(ri))
        out_w += rw + [0.0] * (4 - len(rw))
    return out_i, out_w


def color_format(mesh, handler):
    """The VertexFormat of a mesh's colour channel (channel 3), which UnityPy reads raw from the vertex data, for a
    Unity 2019+ file (this client: 2021.3); None otherwise — a compressed mesh's colours arrive as 0…1 floats, an older
    file's channel formats are another enum (left as read)."""
    try:
        ch = mesh.m_VertexData.m_Channels[3]
        return ch.format if handler.version[0] >= 2019 and ch.dimension & 0xF else None
    except (AttributeError, IndexError, TypeError):
        return None


def prefab_anchor(nodes):
    """(spawn, follow) of an exported descriptor's nodes: the first enabled ParticleEffect / EmptyEffect's
    `_spawnLocation` (SpawnLocation) and the first enabled FollowMountPoint's `_mountPointType` (MountPointType),
    None when absent."""
    spawn = follow = None
    for n in nodes:
        for b in n.get('behaviours') or []:
            if not b.get('enabled', True):
                continue
            f = b.get('fields') or {}
            if spawn is None and b.get('class') in ('ParticleEffect', 'EmptyEffect') and isinstance(f.get('_spawnLocation'), int):
                spawn = f['_spawnLocation']
            elif follow is None and b.get('class') == 'FollowMountPoint' and isinstance(f.get('_mountPointType'), int):
                follow = f['_mountPointType']
    return spawn, follow
