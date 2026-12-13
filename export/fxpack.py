"""fx.py's Exporter set up for the wallpaper (lossless textures, no half-size copies, files straight into <assets>/fx)
and the packing of its descriptors into scene files: every node, clip, material, texture and mesh stays (the home
effects are all always-on; a dyn illust's action groups are switched by the runtime). Paths in a scene file are
relative to <assets>/.

Added to each node of the descriptor (fx.py does not keep them): `layer` (GameObject.m_Layer), `tag`, and for components
fx.py ignores: `sortingGroup` {layerID, order, enabled}, `canvas` {renderMode, sortingLayerID, sortingOrder,
overrideSorting, planeDistance}, `canvasGroup` {alpha}, `image` / `rawImage` (UI graphic on an effect node: sprite or
texture key, color, material).
"""
import json
from pathlib import Path

from common import ASSETS, write_json, webp_lossless, components, f6, v2, sprite_image, log

import fx

fx.HALF_MIN = 1 << 30          # no half-size copies: the scenes draw the full textures


def _save_texture(img, path, encoding='webp'):
    if encoding == 'webp':
        fx.write_atomic(path, webp_lossless(img))
    else:
        import io
        buf = io.BytesIO()
        img.save(buf, 'PNG', compress_level=9)
        fx.write_atomic(path, buf.getvalue())


fx.save_texture = _save_texture

# An AnimationClip named by a behaviour (Torappu.UI.UIAnimationClipHolder._clips on bg_lonetrail_1's root) is decoded by
# fx.py with no owner, so none of its curve paths resolve. Its owner is the node holding the behaviour (the holder plays
# it on that GameObject's Animator): the clip's paths are relative to it.
_orig_node, _orig_clip = fx.PrefabCtx.node, fx.PrefabCtx.clip


def _node(self, n, go, stats):
    self._cur_node = n['id']
    return _orig_node(self, n, go, stats)


def _clip(self, f, o, owner):
    return _orig_clip(self, f, o, getattr(self, '_cur_node', None) if owner is None else owner)


fx.PrefabCtx.node, fx.PrefabCtx.clip = _node, _clip


class Packer:
    """One Exporter (one AssetEnv) for many prefabs; scene() exports a GameObject tree and returns the scene file dict."""

    def __init__(self, env):
        self.env = env
        self.ex = fx.Exporter(env, str(ASSETS), log=self._log, texture_format='webp')
        self.logs = []
        self._ui_sprites = {}

    def _log(self, m):
        self.logs.append(m)
        log(m)

    def _walk(self, root):
        out, order = [], [root]
        while order:
            go = order.pop(0)
            out.append(go)
            order[0:0] = list(fx.go_children(self.env, go))
        return out

    def _ui_texture(self, so):
        """A UI sprite on an effect node → a texture entry (the sprite's rect, alpha merged), content-addressed."""
        k = (id(so.assets_file), so.path_id)
        if k in self._ui_sprites:
            return self._ui_sprites[k]
        import hashlib
        img, info = sprite_image(self.env, so)
        h = hashlib.sha1(f'{img.mode}:{img.size}'.encode())
        h.update(img.tobytes())
        name = fx.FX_SAFE.sub('_', self.env.tt(so).get('m_Name') or 'sprite').strip('._') or 'sprite'
        key = f'{name}-{h.hexdigest()[:8]}'
        if key not in self.ex.textures:
            fx.write_atomic(self.ex.out / 'tex' / f'{key}.webp', webp_lossless(img))
            self.ex.textures[key] = {'name': name, 'w': img.size[0], 'h': img.size[1], 'format': 'sprite', 'mips': 1,
                                     'srgb': True, 'alpha': True, 'file': f'tex/{key}.webp', 'half': None,
                                     'wrapU': 'clamp', 'wrapV': 'clamp', 'filter': 'bilinear', 'aniso': 0, 'sprite': info}
        self._ui_sprites[k] = key
        return key

    def scene(self, key, root, bundle, extra=None):
        """Export the tree under GameObject `root` as scene `key`: returns (scene dict, the descriptor's prefab doc)."""
        env, ex = self.env, self.ex
        entry = ex.prefab(key, root, bundle)
        pf = ex.out / entry['file']
        desc = json.loads(pf.read_text(encoding='utf-8'))
        pf.unlink()
        try:
            pf.parent.rmdir()
        except OSError:
            pass
        gos = self._walk(root)
        assert len(gos) == len(desc['nodes'])
        ignored = set()
        for nid, go in enumerate(gos):
            n = desc['nodes'][nid]
            gd = env.tt(go)
            n['layer'] = gd.get('m_Layer', 0)
            if gd.get('m_TagString') not in (None, '', 'Untagged'):
                n['tag'] = gd.get('m_TagString')
            for t, o, d in components(env, go):
                if t == 'SortingGroup':
                    n['sortingGroup'] = {'layerID': d.get('m_SortingLayerID'), 'order': d.get('m_SortingOrder'),
                                         'enabled': bool(d.get('m_Enabled', 1))}
                elif t == 'Canvas':
                    n['canvas'] = {'renderMode': d.get('m_RenderMode'), 'sortingLayerID': d.get('m_SortingLayerID'),
                                   'sortingOrder': d.get('m_SortingOrder'), 'overrideSorting': bool(d.get('m_OverrideSorting')),
                                   'planeDistance': f6(d.get('m_PlaneDistance')), 'enabled': bool(d.get('m_Enabled', 1))}
                elif t == 'CanvasGroup':
                    n['canvasGroup'] = {'alpha': f6(d.get('m_Alpha', 1)), 'enabled': bool(d.get('m_Enabled', 1))}
                elif t == 'RectTransform':
                    n['rect'] = {'anchorMin': v2(d.get('m_AnchorMin')), 'anchorMax': v2(d.get('m_AnchorMax')),
                                 'pos': v2(d.get('m_AnchoredPosition')), 'size': v2(d.get('m_SizeDelta')), 'pivot': v2(d.get('m_Pivot'))}
                elif t in ('MB:Image', 'MB:RawImage'):
                    g = {'color': [f6(d['m_Color'][c]) for c in 'rgba'] if 'm_Color' in d else None,
                         'enabled': bool(d.get('m_Enabled', 1)), 'type': d.get('m_Type'), 'preserveAspect': bool(d.get('m_PreserveAspect'))}
                    sf, so = env.resolve(o.assets_file, d.get('m_Sprite') or d.get('m_Texture'))
                    if so is not None and sf != 'builtin':
                        g['tex'] = self._ui_texture(so) if so.type.name == 'Sprite' else ex.texture(sf, so)
                        if g['tex']:
                            desc['textures'] = sorted(set(desc['textures']) | {g['tex']})
                    mf, mo = env.resolve(o.assets_file, d.get('m_Material'))
                    if mo is not None and mf != 'builtin':
                        m = ex.material(mf, mo)
                        desc['materials'].append(m)
                        g['material'] = len(desc['materials']) - 1
                        for tv in m['textures'].values():
                            if tv.get('tex') and not str(tv['tex']).startswith('builtin:'):
                                desc['textures'] = sorted(set(desc['textures']) | {tv['tex']})
                    n['image' if t == 'MB:Image' else 'rawImage'] = g
            for t in n.get('ignored', []):
                ignored.add(t)
        if extra:
            desc.update(extra)
        textures, meshes = {}, {}
        for k in desc.get('textures', []):
            m = ex.textures.get(k)
            if not m or not m.get('file'):
                raise RuntimeError(f'{key}: texture {k} has no file')
            textures[k] = {'path': f'fx/{m["file"]}', 'w': m['w'], 'h': m['h'], 'wrapU': m.get('wrapU'), 'wrapV': m.get('wrapV'),
                           'filter': m.get('filter'), 'mips': m.get('mips'), 'srgb': m.get('srgb'), 'alpha': m.get('alpha'),
                           'format': m.get('format')}
        for k in desc.get('meshes', []):
            if k.startswith('builtin:'):
                continue
            m = ex.meshes.get(k)
            if not m:
                raise RuntimeError(f'{key}: mesh {k} has no file')
            meshes[k] = f'fx/{m["file"]}'
        scene = {'format': 'dyn-scene', 'version': 1, 'key': key, 'prefab': desc, 'textures': textures, 'meshes': meshes}
        return scene, sorted(ignored)


def scene_bytes(scene):
    return sum((ASSETS / t['path']).stat().st_size for t in scene['textures'].values()) + \
        sum((ASSETS / p).stat().st_size for p in scene['meshes'].values())
