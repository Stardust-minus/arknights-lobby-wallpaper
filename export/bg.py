"""Home backgrounds: arts/ui/homebackground/wrapper/<bgId>.ab (Torappu.UI.Home.HomeBackgroundAssetsWrapper).

  python bg.py [--images-only] [--ids-file FILE] [bgId ...]   (no id: every bgId of display_meta_table.homeBackgroundData)

Per background, under <assets>/bg/<bgId>/:
  <formId>.left.webp / .right.webp   imgLeft / imgRight, the sprite rect, lossless
  <formId>.preview.webp              imgCompress
  player.webp (+ player.<n>.webp)    playerView's Image sprite(s)
and the effects (effectFront / effectBg / effectCamera) as scene files <assets>/fx/scenes/<bgId>.<front|bg|camera>.json
(textures / meshes in fx/tex, fx/mesh). Metadata: <work>/meta/bg/<bgId>.json.
"""
import argparse
import time
import traceback

from common import (ASSETS, Missing, read_ids, client_root, asset_env, find_bundle, table, write_atomic, write_json, webp_lossless, save_meta,
                    components, rect_of, sprite_image, f6, log, rel_assets)


def bg_table():
    hb = table('display_meta_table')['homeBackgroundData']
    return hb, {b['bgId']: b for b in hb['homeBgDataList']}


def wrapper_of(env, rel):
    for sf in env.load_rel(rel):
        for path, obj in (getattr(sf, 'container', None) or {}).items():
            o = obj.deref() if hasattr(obj, 'deref') else obj
            if o.type.name == 'MonoBehaviour' and env.script(o)[1] == 'HomeBackgroundAssetsWrapper':
                return o, path
    return None, None


def export_sprite(env, sf, pptr, out):
    f, so = env.resolve(sf, pptr)
    if so is None or f == 'builtin':
        return None
    img, info = sprite_image(env, so)
    write_atomic(out, webp_lossless(img))
    info['name'] = env.tt(so).get('m_Name')
    info['file'] = rel_assets(out)
    info['size'] = list(img.size)
    return info


def player_view(env, go, d):
    """The playerView tree: every node with an Image (sprite, RectTransform); the root's RectTransform is the placement."""
    import fx
    nodes, order, n = [], [(go, None)], 0
    while order:
        g, parent = order.pop(0)
        gd = env.tt(g)
        node = {'name': gd.get('m_Name'), 'parent': parent, 'active': bool(gd.get('m_IsActive', 1)), 'layer': gd.get('m_Layer')}
        for t, o, td in components(env, g):
            if t == 'RectTransform':
                node['rect'] = rect_of(td)
            elif t == 'MB:Image':
                out = d / ('player.webp' if n == 0 else f'player.{n}.webp')
                info = export_sprite(env, o.assets_file, td.get('m_Sprite'), out)
                n += 1
                node['image'] = {'sprite': info, 'color': [f6(td['m_Color'][c]) for c in 'rgba'], 'preserveAspect': bool(td.get('m_PreserveAspect')),
                                 'type': td.get('m_Type'), 'material': None if not (td.get('m_Material') or {}).get('m_PathID') else 'custom',
                                 'enabled': bool(td.get('m_Enabled', 1))}
            elif t == 'Canvas':
                node['canvas'] = {'sortingLayerID': td.get('m_SortingLayerID'), 'sortingOrder': td.get('m_SortingOrder'),
                                  'overrideSorting': bool(td.get('m_OverrideSorting'))}
            elif t not in ('Transform', 'CanvasRenderer'):
                node.setdefault('other', []).append(t)
        idx = len(nodes)
        nodes.append(node)
        order[0:0] = [(k, idx) for k in fx.go_children(env, g)]
    root = nodes[0]
    r = root.get('rect') or {}
    img = next((x['image'] for x in nodes if x.get('image')), None)
    return {'img': img['sprite']['file'] if img else None, 'pos': r.get('pos'), 'size': r.get('size'),
            'scale': (r.get('scale') or [1, 1, 1])[:2], 'pivot': r.get('pivot'),
            'anchor': [r.get('anchorMin'), r.get('anchorMax')], 'preserveAspect': img['preserveAspect'] if img else None,
            'color': img['color'] if img else None, 'layer': root.get('layer'), 'nodes': nodes}


def export_bg(env, tree, info, bg_id, rec, hb, images_only=False):
    from fxpack import Packer, scene_bytes
    rel = find_bundle(tree, 'arts/ui/homebackground/wrapper', bg_id)
    if rel is None:
        raise Missing(f'{bg_id}: no wrapper bundle')
    mb, cpath = wrapper_of(env, rel)
    if mb is None:
        raise RuntimeError(f'{bg_id}: no HomeBackgroundAssetsWrapper in {rel}')
    w = env.tt(mb)
    sf = mb.assets_file
    d = ASSETS / 'bg' / bg_id
    music = {f['multiFormBgId']: f.get('bgMusicId') for f in rec.get('multiFormList') or []}
    forms, seen = [], set()
    for bf in w.get('backgroundForms') or []:
        fid = bf.get('bgFormId')
        if fid in seen:              # bg_lonetrail_1 lists each form twice (same sprites)
            continue
        seen.add(fid)
        L = export_sprite(env, sf, bf.get('imgLeft'), d / f'{fid}.left.webp')
        R = export_sprite(env, sf, bf.get('imgRight'), d / f'{fid}.right.webp')
        P = export_sprite(env, sf, bf.get('imgCompress'), d / f'{fid}.preview.webp')
        forms.append({'id': fid, 'music': music.get(fid), 'left': L and L['file'], 'right': R and R['file'],
                      'preview': P and P['file'], 'sprites': {'left': L, 'right': R, 'preview': P}})
    player = None
    pf, po = env.resolve(sf, w.get('playerView'))
    if po is not None and pf != 'builtin':
        player = player_view(env, po, d)
    effects, effect_info = {'front': None, 'bg': None, 'camera': None}, {}
    if not images_only:
        pk = Packer(env)
        for slot, field in (('front', 'effectFront'), ('bg', 'effectBg'), ('camera', 'effectCamera')):
            gf, go = env.resolve(sf, w.get(field))
            if go is None or gf == 'builtin':
                continue
            key = f'{bg_id}.{slot}'
            scene, ignored = pk.scene(key, go, rel)
            out = ASSETS / 'fx' / 'scenes' / f'{key}.json'
            write_json(out, scene)
            effects[slot] = rel_assets(out)
            st = scene['prefab']['stats']
            effect_info[slot] = {'root': env.tt(go).get('m_Name'), 'nodes': st['nodes'], 'particleSystems': st['particleSystems'],
                                 'meshRenderers': sum(1 for n in scene['prefab']['nodes'] if 'meshRenderer' in n),
                                 'animators': sum(1 for n in scene['prefab']['nodes'] if 'animator' in n),
                                 'textures': len(scene['textures']), 'meshes': len(scene['meshes']),
                                 'sceneBytes': out.stat().st_size, 'depBytes': scene_bytes(scene), 'ignored': ignored}
    tr = hb.get('timeRuleData', {}).get(bg_id)
    meta = {'id': bg_id, 'name': rec.get('bgName'), 'desc': rec.get('bgDes'), 'type': rec.get('bgType'),
            'usage': rec.get('bgUsage'), 'sortId': rec.get('bgSortId'), 'changeRule': rec.get('changeRule'),
            'obtain': rec.get('obtainApproach'), 'forms': forms,
            'timeRule': [{'form': x['id'], 'startHour': x['startHour']} for x in tr] if tr else None,
            'player': player, 'effects': effects, 'effectInfo': effect_info,
            'wrapperForms': len(w.get('backgroundForms') or []),
            'source': {'bundle': rel, 'container': cpath, 'fallback': info['fallback'].get(rel)}}
    if images_only:
        meta['effectsPending'] = True
    save_meta('bg', bg_id, meta)
    return meta


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('ids', nargs='*')
    ap.add_argument('--images-only', action='store_true')
    ap.add_argument('--ids-file')
    a = ap.parse_args()
    hb, recs = bg_table()
    ids = a.ids + (read_ids(a.ids_file) if a.ids_file else []) or list(recs)
    fails = []
    with client_root() as (tree, info):
        log('client', info['version'], 'package', info['package'])
        env = asset_env(tree, info['version'])
        for bg_id in ids:
            t = time.time()
            try:
                m = export_bg(env, tree, info, bg_id, recs[bg_id], hb, a.images_only)
                log(bg_id, 'forms', len(m['forms']), 'player', bool(m['player']),
                    {k: v for k, v in m['effectInfo'].items()}, f'{time.time() - t:.1f}s')
            except Missing as e:
                log('SKIP', e)
            except Exception:
                fails.append(bg_id)
                log('ERROR', bg_id, traceback.format_exc())
    if fails:
        log('FAILED', fails)
        raise SystemExit(1)


if __name__ == '__main__':
    main()
