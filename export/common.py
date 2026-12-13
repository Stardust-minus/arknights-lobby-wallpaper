"""Shared helpers of the asset export.

Every stage (illust.py, dyn.py, bg.py, thumbs.py, uifonts.py, bgm.py) writes its files under the asset directory the
wallpaper reads and one metadata JSON per item under <work>/meta/<kind>/; catalog.py merges the metadata into
<assets>/catalog.json. The client directory is only ever read.

export.py passes the locations to every stage through the environment:
  AKLW_CLIENT     the client's Arknights_Data directory
  AKLW_GAMEDATA   the game data tables (skin_table.json, character_table.json, audio_data.json, display_meta_table.json)
  AKLW_OUT        the asset directory (default: wallpaper/assets of this repository)
  AKLW_WORK       the work directory: metadata and caches (default: export/.work)
"""
import hashlib
import io
import json
import multiprocessing
import os
import re
import sys
from contextlib import contextmanager
from pathlib import Path, PurePosixPath

HERE = Path(__file__).resolve().parent
REPO = HERE.parent


def _env_path(name, default=None):
    v = os.environ.get(name)
    return Path(v).resolve() if v else default


CLIENT = _env_path('AKLW_CLIENT')                                   # …/Arknights Game/Arknights_Data
BASE = CLIENT / 'StreamingAssets' / 'AB' / 'Windows' if CLIENT else None   # the bundles the installer put down
HOT = CLIENT / 'PersistentData' / 'Bundles' if CLIENT else None      # the hot update over them
ASSETS = _env_path('AKLW_OUT', REPO / 'wallpaper' / 'assets')
WORK = _env_path('AKLW_WORK', HERE / '.work')
GD = _env_path('AKLW_GAMEDATA', WORK / 'gamedata')
META = WORK / 'meta'
CACHE = WORK / 'cache'

sys.dont_write_bytecode = True
import aklz4  # noqa: E402,F401  (registers the LZ4AK decoder with UnityPy)

HASH_SUFFIX = re.compile(r'\.[0-9a-f]{6}\.ab$')
SAFE = re.compile(r'[^A-Za-z0-9_.+\-]+')


class Missing(RuntimeError):
    """An item the game data lists but this client does not have (no bundle / no prefab): skipped, not a failure."""


def log(*a):
    print(*a, flush=True)


def safe_name(s):
    """A file-name-safe form of an id: '#' → '__', anything else odd → '_'."""
    return SAFE.sub('_', s.replace('#', '__')).strip('._') or '_'


def stem_of(name):
    """bundle path without its 6-hex content suffix: arts/x/bg_kalts_1.8ba690.ab → arts/x/bg_kalts_1.ab"""
    return HASH_SUFFIX.sub('.ab', name)


def _index(path):
    doc = json.loads(Path(path).read_text(encoding='utf-8'))
    recs = {}
    for r in doc['abInfos']:
        n = r['name']
        p = PurePosixPath(n)
        if p.is_absolute() or '..' in p.parts or '\\' in n or ':' in n:
            raise ValueError(f'unsafe bundle path: {n}')
        recs[n] = r
    return doc, recs


class Tree:
    """The client's active bundles: path relative to the bundle root (as hot_update_list.json names it) → file."""

    def __init__(self, files):
        self.files = files
        self.dirs = {}
        for rel in files:
            d, _, n = rel.rpartition('/')
            self.dirs.setdefault(d, []).append(n)
        for v in self.dirs.values():
            v.sort()

    def path(self, rel):
        try:
            return self.files[rel]
        except KeyError:
            raise FileNotFoundError(rel) from None

    def list(self, d):
        """The bundles directly under directory `d`, sorted (relative paths)."""
        return [f'{d}/{n}' if d else n for n in self.dirs.get(d.strip('/'), [])]

    def names(self):
        return sorted(self.files)


def client_tree():
    """(tree, info) of the active bundles: the hot update over the package, plus a fallback for a bundle the hot update
    lists but this copy never downloaded: the same-stem file of the persistent cache or the package.
    info['fallback'][name] = {src, same}: same says the fallback has the active md5 (identical content under an older
    name) or not (an older version)."""
    if CLIENT is None:
        raise SystemExit('no client directory (AKLW_CLIENT; export.py --client sets it)')
    pkg, original = _index(BASE / 'hot_update_list.json')
    if (HOT / 'hot_update_list.json').is_file():
        cur, active = _index(HOT / 'hot_update_list.json')
        _, installed = _index(HOT / 'persistent_res_list.json') if (HOT / 'persistent_res_list.json').is_file() else (None, {})
    else:                       # never updated: the package is all there is
        cur, active, installed = pkg, original, {}
    by_stem = {}
    for src_root, recs in ((HOT, installed), (BASE, original)):
        for n, r in recs.items():
            if (src_root / n).is_file():
                by_stem.setdefault(stem_of(n), []).append((src_root / n, r))
    selected, fallback, missing = {}, {}, []
    for name, rec in active.items():
        src = None
        if installed.get(name, {}).get('hash') == rec['hash'] and (HOT / name).is_file():
            src = HOT / name
        elif original.get(name, {}).get('hash') == rec['hash'] and (BASE / name).is_file():
            src = BASE / name
        if src is None:
            cands = by_stem.get(stem_of(name), [])
            same = [c for c in cands if c[1].get('md5') == rec.get('md5') or c[1].get('hash') == rec['hash']]
            pick = (same or cands or [None])[0]
            if pick is not None:
                src = pick[0]
                fallback[name] = {'src': str(src), 'same': bool(same)}
        if src is not None:
            selected[name] = src
        else:
            missing.append(name)
    info = {'version': cur['versionId'], 'package': pkg['versionId'], 'fallback': fallback, 'missing': missing}
    return Tree(selected), info


@contextmanager
def client_root():
    yield client_tree()


def find_bundle(tree, prefix, stem):
    """The active bundle `<prefix>/<stem>[.hash].ab` (relative path) or None."""
    names = tree.list(prefix)
    for st in dict.fromkeys((stem, stem.lower())):          # bundle names are lower case (…ambiencesynesthesia#6.ab)
        exact = f'{prefix}/{st}.ab'
        if exact in tree.files:
            return exact
        pat = re.compile(re.escape(f'{prefix}/{st}') + r'\.[^/]{6}\.ab')
        hits = [n for n in names if pat.fullmatch(n)]
        if hits:
            return hits[0]
    return None


def scan_cabs(tree, version):
    """CAB name → bundle file for every bundle of the tree (headers only; cached per client version)."""
    import fx
    CACHE.mkdir(parents=True, exist_ok=True)
    cache = CACHE / f'cabs-{version}.json'
    if cache.is_file():
        rel = json.loads(cache.read_text())
    else:
        import lz4.block
        from aklz4 import decompress_lz4ak
        rel = {}
        for n in tree.names():
            if not n.endswith(('.ab', '.bin')):
                continue
            try:
                for node in fx.bundle_nodes(tree.path(n), lz4.block, decompress_lz4ak):
                    rel.setdefault(node.lower(), n)
            except Exception:
                continue
        write_atomic(cache, json.dumps(rel).encode())
    return {k: str(tree.path(v)) for k, v in rel.items() if v in tree.files}


def asset_env(tree, version):
    import fx
    return fx.AssetEnv(tree, scan_cabs(tree, version))


# ---- parallel stages ---------------------------------------------------------------------------------------------------
def jobs_arg(v):
    return max(1, int(v or os.environ.get('AKLW_JOBS') or 1))


def pool(jobs, initializer=None):
    """A process pool that starts its workers the way Windows has to (spawn), on every system."""
    return multiprocessing.get_context('spawn').Pool(jobs, initializer=initializer)


def run_items(items, work, init, jobs):
    """work(item) for every item, results as they come: in this process for one job, else in a pool (init once per
    worker). work and init must be module-level functions of the stage script."""
    if jobs <= 1:
        init()
        for it in items:
            yield work(it)
        return
    with pool(min(jobs, len(items)) or 1, init) as p:
        yield from p.imap_unordered(work, items)


def read_ids(path):
    return [x.strip() for x in Path(path).read_text(encoding='utf-8').splitlines() if x.strip()]


# ---- tables ------------------------------------------------------------------------------------------------------------
GAMEDATA_TABLES = ('skin_table', 'character_table', 'audio_data', 'display_meta_table')
_tables = {}


def table(name):
    if name not in _tables:
        _tables[name] = json.loads((GD / f'{name}.json').read_text(encoding='utf-8'))
    return _tables[name]


def data_version():
    p = GD / 'data_version.txt'
    return p.read_text(encoding='utf-8').strip().splitlines() if p.is_file() else None


# ---- files -------------------------------------------------------------------------------------------------------------
def write_atomic(path, data):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f'.{path.name}.{os.getpid()}.tmp')
    tmp.write_bytes(data)
    os.replace(tmp, path)


def write_json(path, obj, indent=None):
    body = json.dumps(obj, ensure_ascii=False, indent=indent, separators=None if indent else (',', ':'))
    write_atomic(path, body.encode('utf-8'))


def webp_lossless(img):
    """Lossless WebP bytes; exact=True keeps the RGB under alpha 0 (filtering and premultiplying need it as stored)."""
    buf = io.BytesIO()
    img.save(buf, 'WEBP', lossless=True, quality=100, method=4, exact=True)
    return buf.getvalue()


def rel_assets(path):
    return Path(path).relative_to(ASSETS).as_posix()


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def meta_path(kind, key):
    return META / kind / f'{safe_name(key)}.json'


def save_meta(kind, key, obj):
    write_json(meta_path(kind, key), obj, indent=1)


def f6(v):
    if isinstance(v, float):
        r = round(v, 6)
        return int(r) if r == int(r) and abs(r) < 1e15 else r
    return v


def v2(d):
    return [f6(d.get('x', 0)), f6(d.get('y', 0))] if isinstance(d, dict) else None


def v3(d):
    return [f6(d.get('x', 0)), f6(d.get('y', 0)), f6(d.get('z', 0))] if isinstance(d, dict) else None


def components(env, go):
    """[(type name, object, typetree)] of a GameObject (MonoBehaviours with their script class as `MB:<class>`)."""
    out = []
    for c in env.tt(go).get('m_Component', []):
        f, o = env.resolve(go.assets_file, c.get('component'))
        if o is None or f == 'builtin':
            continue
        t = o.type.name
        if t == 'MonoBehaviour':
            t = 'MB:' + env.script(o)[1]
        out.append((t, o, env.tt(o)))
    return out


def rect_of(td):
    """The RectTransform fields the runtime needs."""
    return {'pos': v2(td.get('m_AnchoredPosition')), 'size': v2(td.get('m_SizeDelta')), 'pivot': v2(td.get('m_Pivot')),
            'anchorMin': v2(td.get('m_AnchorMin')), 'anchorMax': v2(td.get('m_AnchorMax')),
            'scale': v3(td.get('m_LocalScale')), 'localPos': v3(td.get('m_LocalPosition')),
            'rot': [f6(td['m_LocalRotation'][k]) for k in 'xyzw'] if 'm_LocalRotation' in td else None}


def sprite_image(env, so, alpha=None):
    """(PIL RGBA image of the sprite's rect, info) for a Sprite object: the texture region (rect, not the tight mesh), the
    split alpha merged in as alpha (straight). The alpha texture, in order: `alpha` (a Texture2D object the caller found:
    the _AlphaTex of the illust's Torappu/UI/AlphaSplit material), m_RD.alphaTexture, else a texture named X[alpha] in the
    same file — of several (a skinpack also has the battle Spine pages under the same name) the largest whose size is the
    main texture's over a power of two. info: rect, pivot (normalized), pixelsPerUnit, texture size, alpha source."""
    from PIL import Image
    sd = env.tt(so)
    rd = sd.get('m_RD', {})
    tf, to = env.resolve(so.assets_file, rd.get('texture'))
    tex = to.read()
    img = tex.image.convert('RGBA')
    W, Ht = img.size
    alpha_src, how = None, None
    ao = alpha
    if ao is not None:
        how = 'material'
    else:
        af, ao = env.resolve(so.assets_file, rd.get('alphaTexture'))
        if ao is not None and af != 'builtin':
            how = 'm_RD.alphaTexture'
        else:
            ao, best, name = None, None, tex.m_Name
            for o in to.assets_file.objects.values():
                if o.type.name != 'Texture2D':
                    continue
                try:
                    n = o.peek_name()
                except Exception:
                    n = None
                if n not in (f'{name}[alpha]', f'{name}_alpha'):
                    continue
                d = env.tt(o)
                w, h = d.get('m_Width', 0), d.get('m_Height', 0)
                if not w or W % w or Ht % h or W // w != Ht // h or (W // w) & (W // w - 1):
                    continue
                if best is None or w > best:
                    ao, best = o, w
            if ao is not None:
                how = 'name'
    if ao is not None:
        ad = ao.read()
        a = ad.image
        alpha_src = {'name': ad.m_Name, 'size': list(a.size), 'from': how}
        a = a.convert('L')
        if a.size != img.size:
            a = a.resize(img.size, Image.BICUBIC)
        img.putalpha(a)
    # m_RD.textureRect is the sprite's area in the texture (bottom-left origin); m_Rect its full rect (with the
    # transparent margin a tight packing cut). The image is the rect area, placed at textureRectOffset.
    tr = rd.get('textureRect') or sd.get('m_Rect')
    off = rd.get('textureRectOffset') or {'x': 0, 'y': 0}
    full = sd.get('m_Rect')
    x0, y0, w, h = tr['x'], tr['y'], tr['width'], tr['height']
    box = (round(x0), round(Ht - y0 - h), round(x0 + w), round(Ht - y0))
    region = img.crop(box)
    rw, rh = round(full['width']), round(full['height'])
    settings = rd.get('settingsRaw', 0)
    packed, rotation = settings & 1, (settings >> 2) & 0xF
    if (rw, rh) != region.size or round(off['x']) or round(off['y']):
        canvas = Image.new('RGBA', (rw, rh), (0, 0, 0, 0))
        canvas.paste(region, (round(off['x']), rh - round(off['y']) - region.size[1]))
        region = canvas
    pv = sd.get('m_Pivot', {'x': 0.5, 'y': 0.5})
    info = {'rect': [f6(full['x']), f6(full['y']), f6(full['width']), f6(full['height'])],
            'textureRect': [f6(x0), f6(y0), f6(w), f6(h)], 'textureRectOffset': v2(off),
            'pivot': v2(pv), 'pixelsPerUnit': f6(sd.get('m_PixelsToUnits', 100)),
            'border': [f6(sd.get('m_Border', {}).get(k, 0)) for k in 'xyzw'],
            'texture': {'name': tex.m_Name, 'size': [W, Ht]}, 'alpha': alpha_src,
            'packed': bool(packed), 'packingRotation': rotation}
    return region, info
