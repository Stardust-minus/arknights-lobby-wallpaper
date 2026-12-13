"""Static illustrations: prefab illust_<illustId> in chararts/<charId>.ab (default skins) or skinpack/<charId>.ab (others).

  python illust.py [--all] [--ids-file FILE] [--jobs N] [charId | skinId ...]
      a charId = every skin of it with an illustId (skin_table)

Per skin: <assets>/illust/<safe id>/illust.webp (the Image sprite's rect, [alpha] merged as straight alpha, lossless)
and <work>/meta/illust/<skinId>.json: the prefab RectTransform (the home DEFAULT layout), Image.preserveAspect, the
sprite rect / pivot, and `extra`: UICharIllustAdditionOffset._skinOffset, StoreValueComponent values.
"""
import argparse
import time
import traceback

from common import (ASSETS, Missing, client_tree, asset_env, find_bundle, table, write_atomic, webp_lossless, save_meta,
                    safe_name, components, rect_of, sprite_image, f6, v2, log, rel_assets, jobs_arg, read_ids, run_items)


def skins_of(ids, all_=False):
    cs = table('skin_table')['charSkins']
    out = []
    for sid, s in cs.items():
        if not s.get('illustId') or not s['charId'].startswith('char_'):
            continue
        if all_ or sid in ids or s['charId'] in ids:
            out.append(sid)
    return out


PROFESSION = {'WARRIOR': '近卫', 'MEDIC': '医疗', 'CASTER': '术师', 'SNIPER': '狙击', 'PIONEER': '先锋', 'TANK': '重装',
              'SUPPORT': '辅助', 'SPECIAL': '特种'}


PATCH_NAMES = {'char_1001_amiya2': '近卫', 'char_1037_amiya3': '医疗'}   # 升变 forms (char_patch_table is not among the tables read)


def phase_label(char_id, skin_id):
    """「精英0/1」「精英2」… from skin_table.buildinEvolveMap (阿米娅: 0 → #1, 1 → #1+, 2 → #2); a 升变 form (buildinPatchMap,
    tmplId ≠ charId): 「近卫 精英2」 from its skin group; a bought skin: its name."""
    st = table('skin_table')
    s = st['charSkins'][skin_id]
    ev = st['buildinEvolveMap'].get(char_id, {})
    phases = sorted(int(p) for p, k in ev.items() if k == skin_id)
    if phases == [0] and '1' not in ev:
        phases = [0, 1]
    if phases:
        return '精英' + '/'.join(map(str, phases)), phases
    tmpl = s.get('tmplId')
    if tmpl and tmpl != char_id and skin_id in st['buildinPatchMap'].get(char_id, {}).values():
        g = s['displaySkin'].get('skinGroupId') or ''
        ph = [int(g.split('_')[1])] if g.startswith('ILLUST_') else None
        return f"{PATCH_NAMES.get(tmpl, tmpl)} 精英{ph[0] if ph else '?'}", ph
    return s['displaySkin'].get('skinName') or skin_id, None


def illust_key(illust_id):
    return illust_id[len('illust_'):] if illust_id.startswith('illust_') else illust_id


def bundle_chars(s, asset_id):
    """Where a skin's art lives: its tmplId (升变 forms: char_1001_amiya2 under charId char_002_amiya), the char id in the
    asset id, its charId."""
    import re
    m = re.match(r'^(?:illust_|dyn_illust_)?((?:char|token)_\d+_[a-z0-9]+)', asset_id or '')
    out = []
    for c in (s.get('tmplId'), m and m.group(1), s['charId']):
        if c and c not in out:
            out.append(c)
    return out


def find_prefab(env, tree, chars, prefab):
    for char_id in chars:
        for prefix in ('chararts', 'skinpack'):
            rel = find_bundle(tree, prefix, char_id)
            if rel is None:
                continue
            # container paths are lower case (illust_char_172_svrash_ambienceSynesthesia#4 is …ambiencesynesthesia#4)
            pf = {k.lower(): v for k, v in env.prefabs(rel).items()}
            if prefab.lower() in pf:
                return rel, pf[prefab.lower()]
    return None, None


def illust_material_alpha(env, rel, illust_id, main_tex):
    """The _AlphaTex of `illust_<id>_material.mat` (Torappu/UI/AlphaSplit, next to the prefab; the client puts it on the
    Image at runtime), when its _MainTex is the sprite's texture; else None."""
    for sf in env.load_rel(rel):
        for path, obj in (getattr(sf, 'container', None) or {}).items():
            if not path.lower().endswith(f'/{illust_id.lower()}_material.mat'):
                continue
            mo = obj.deref() if hasattr(obj, 'deref') else obj
            texs = {k: te for k, te in env.tt(mo)['m_SavedProperties']['m_TexEnvs']}
            mf, mt = env.resolve(mo.assets_file, (texs.get('_MainTex') or {}).get('m_Texture'))
            af, at = env.resolve(mo.assets_file, (texs.get('_AlphaTex') or {}).get('m_Texture'))
            if at is not None and af != 'builtin' and (mt is None or main_tex is None or mt.path_id == main_tex.path_id):
                return at
    return None


def export_static(env, tree, info, skin_id):
    cs = table('skin_table')['charSkins']
    s = cs[skin_id]
    char_id, illust_id = s['charId'], s['illustId']
    rel, go = find_prefab(env, tree, bundle_chars(s, illust_id), illust_id)
    if go is None:
        raise Missing(f'{skin_id}: prefab {illust_id} not found')
    key = illust_key(illust_id)
    d = ASSETS / 'illust' / safe_name(key)
    rect, img_meta, extra = None, None, {}
    for t, o, td in components(env, go):
        if t == 'RectTransform':
            rect = rect_of(td)
        elif t == 'MB:Image':
            sf, so = env.resolve(o.assets_file, td.get('m_Sprite'))
            tf, to = env.resolve(so.assets_file, env.tt(so)['m_RD'].get('texture'))
            img, si = sprite_image(env, so, illust_material_alpha(env, rel, illust_id, to))
            out = d / 'illust.webp'
            write_atomic(out, webp_lossless(img))
            img_meta = {'file': rel_assets(out), 'imageSize': list(img.size), 'sprite': si, 'spriteName': env.tt(so).get('m_Name'),
                        'preserveAspect': bool(td.get('m_PreserveAspect')), 'color': [f6(td['m_Color'][c]) for c in 'rgba'],
                        'type': td.get('m_Type'), 'material': bool((td.get('m_Material') or {}).get('m_PathID'))}
        elif t == 'MB:UICharIllustAdditionOffset':
            so_ = td.get('_skinOffset') or {}
            extra['skinOffset'] = {'enablePos': bool(so_.get('enablePos')), 'pos': v2(so_.get('position')),
                                   'enableSize': bool(so_.get('enableSize')), 'size': v2(so_.get('size'))}
        elif t == 'MB:StoreValueComponent':
            extra['storeValues'] = {x['key']: x['value'] for x in td.get('_values') or []}
            vals = extra['storeValues']
            for k, name in (('ILLUST_OFFSET', 'illustOffset'), ('ILLUST_SIZE', 'illustSize')):
                if k in vals:
                    try:
                        extra[name] = [f6(float(x)) for x in vals[k].split(',')][:2]
                    except ValueError:
                        pass
        elif t not in ('Transform', 'CanvasRenderer'):
            extra.setdefault('components', []).append(t)
    if img_meta is None:
        raise RuntimeError(f'{skin_id}: no Image on {illust_id}')
    label, phases = phase_label(char_id, skin_id)
    sp = img_meta['sprite']
    meta = {'skinId': skin_id, 'charId': char_id, 'tmplId': s.get('tmplId'), 'id': key, 'illustId': illust_id, 'label': label, 'phases': phases,
            'static': {'img': img_meta['file'], 'pos': rect['pos'], 'size': rect['size'], 'pivot': rect['pivot'],
                       'scale': rect['scale'][:2], 'anchor': [rect['anchorMin'], rect['anchorMax']],
                       'preserveAspect': img_meta['preserveAspect'], 'color': img_meta['color'],
                       'spriteRect': sp['rect'], 'spritePivot': sp['pivot'], 'imageSize': img_meta['imageSize'],
                       'extra': extra},
            'source': {'bundle': rel, 'prefab': illust_id, 'sprite': img_meta['spriteName'], 'texture': sp['texture'],
                       'alpha': sp['alpha'], 'fallback': info['fallback'].get(rel)}}
    save_meta('illust', skin_id, meta)
    return meta


G = {}


def _init():
    tree, info = client_tree()
    G.update(tree=tree, info=info, env=asset_env(tree, info['version']))


def _work(sids):
    """One operator's skins: [(skinId, meta, problem line or None, seconds)]."""
    out = []
    for sid in sids:
        t = time.time()
        try:
            out.append((sid, export_static(G['env'], G['tree'], G['info'], sid), None, time.time() - t))
        except Missing as e:
            out.append((sid, None, f'SKIP {e}', time.time() - t))
        except Exception:
            out.append((sid, None, f'ERROR {sid} {traceback.format_exc()}', time.time() - t))
    if len(G['env'].loaded) > 40:
        G['env'] = asset_env(G['tree'], G['info']['version'])          # keep memory flat over a full run
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('ids', nargs='*')
    ap.add_argument('--all', action='store_true')
    ap.add_argument('--ids-file')
    ap.add_argument('--jobs', type=int)
    a = ap.parse_args()
    skins = skins_of(set(a.ids) | set(read_ids(a.ids_file) if a.ids_file else []), a.all)
    cs = table('skin_table')['charSkins']
    groups = {}
    for sid in skins:                       # one task per operator: its skins share bundles
        groups.setdefault(cs[sid]['charId'], []).append(sid)
    log(len(skins), 'skins')
    fails = []
    for res in run_items(list(groups.values()), _work, _init, jobs_arg(a.jobs)):
        for sid, m, problem, dt in res:
            if problem:
                log(problem)
                if problem.startswith('ERROR'):
                    fails.append(sid)
                continue
            st = m['static']
            log(sid, m['label'], st['imageSize'], 'pos', st['pos'], 'size', st['size'], f'{dt:.1f}s')
    if fails:
        log('FAILED', len(fails), fails)
        raise SystemExit(1)


if __name__ == '__main__':
    main()
