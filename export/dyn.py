"""Dynamic illustrations: arts/dynchars/<dynIllustId minus dyn_illust_>.ab, prefab dyn_illust_* (Torappu.UI.DynIllust +
Spine.Unity.SkeletonAnimation on the root).

  python dyn.py [--all] [--scan] [--ids-file FILE] [--jobs N] [skinId | charId ...]
    --scan   PMA measurement and material survey only (<work>/meta/pma/<skinId>.json, no asset files)

Per skin, under <assets>/dyn/<key>/ (key = dynIllustId without dyn_illust_, '#' → '__'):
  <stem>.skel, <stem>.atlas      Spine 3.8 binary skeleton; atlas with its page lines renamed to the files below
  <page>.webp                    pages as the client has them: _MainTex RGB + _AlphaTex A, lossless (pma says premultiplied)
  scene.json                     the whole prefab (dyn-scene format, nothing trimmed; textures / meshes in fx/tex, fx/mesh)
Metadata: <work>/meta/dyn/<skinId>.json (catalog `dynamic`).
"""
import argparse
import json
import re
import time
import traceback

from common import (ASSETS, META, Missing, client_tree, asset_env, find_bundle, table, write_atomic, write_json, webp_lossless,
                    jobs_arg, read_ids, run_items,
                    save_meta, safe_name, components, f6, v2, v3, log, rel_assets)
from illust import phase_label
import pma as pmalib

ACTIONS = {0: 'idle', 1: 'special', 2: 'start', 3: 'interact'}


def dyn_skins(ids, all_=False):
    cs = table('skin_table')['charSkins']
    return [sid for sid, s in cs.items() if s.get('dynIllustId') and (all_ or sid in ids or s['charId'] in ids)]


def page_lines(atlas):
    """(line index, name) of the page lines of a Spine atlas: the first line, or one after a blank line."""
    lines = atlas.split('\n')
    out = []
    for i, ln in enumerate(lines):
        if ln.strip() and ':' not in ln and not ln[:1].isspace() and (i == 0 or not lines[i - 1].strip()):
            out.append((i, ln.strip()))
    return lines, out


def material_info(env, mo):
    d = env.tt(mo)
    sf, so = env.resolve(mo.assets_file, d.get('m_Shader'))
    shader = None
    if so is not None and sf != 'builtin':
        shader = (env.tt(so).get('m_ParsedForm') or {}).get('m_Name')
    sp = d.get('m_SavedProperties', {})
    floats = {k: f6(v) for k, v in sp.get('m_Floats', [])}
    kw = d.get('m_ValidKeywords') or d.get('m_ShaderKeywords') or []
    if isinstance(kw, str):
        kw = kw.split()
    texs = {k: te for k, te in sp.get('m_TexEnvs', [])}
    return {'name': d.get('m_Name'), 'shader': shader, 'keywords': sorted(kw),
            'floats': {k: v for k, v in floats.items() if re.search(r'alpha|premul|straight|pma|blend|src|dst', k, re.I)},
            'texEnvs': sorted(texs)}, texs


def spine_pages(env, sda, out_dir=None):
    """SkeletonDataAsset → (skel bytes, skel name, atlas text (pages renamed), [page meta], [material meta]).
    out_dir None: no files (scan)."""
    from PIL import Image
    t = env.tt(sda)
    sf, so = env.resolve(sda.assets_file, t.get('skeletonJSON'))
    ta = so.read()
    raw = ta.m_Script
    skel = raw.encode('utf-8', 'surrogateescape') if isinstance(raw, str) else bytes(raw)
    texts, mats, pages = [], [], {}
    for aref in t.get('atlasAssets') or []:
        af, aa = env.resolve(sda.assets_file, aref)
        if aa is None:
            continue
        at = env.tt(aa)
        ff, fo = env.resolve(aa.assets_file, at.get('atlasFile'))
        if fo is not None:
            r = fo.read().m_Script
            texts.append(r if isinstance(r, str) else bytes(r).decode('utf-8', 'replace'))
        for mref in at.get('materials') or []:
            mf, mo = env.resolve(aa.assets_file, mref)
            if mo is None:
                continue
            mi, texs = material_info(env, mo)
            mats.append(mi)
            mt, mto = env.resolve(mo.assets_file, (texs.get('_MainTex') or {}).get('m_Texture'))
            xt, ato = env.resolve(mo.assets_file, (texs.get('_AlphaTex') or {}).get('m_Texture'))
            if mto is None:
                continue
            md = mto.read()
            img = md.image.convert('RGBA')
            pm = {'texture': md.m_Name, 'size': list(img.size), 'format': env.tt(mto).get('m_TextureFormat'), 'material': mi['name']}
            if ato is not None and xt != 'builtin':
                ad = ato.read()
                a = ad.image.convert('L')
                pm['alphaTexture'] = {'name': ad.m_Name, 'size': list(a.size)}
                if a.size != img.size:
                    a = a.resize(img.size, Image.BICUBIC)
                img.putalpha(a)
            pages[md.m_Name] = (img, pm)
    atlas = '\n'.join(x.strip('\n') + '\n' for x in texts)
    lines, plines = page_lines(atlas)
    out_pages = []
    for i, name in plines:
        stem = re.sub(r'\.(png|jpg|webp)$', '', name, flags=re.I)
        hit = pages.get(stem) or (next(iter(pages.values())) if len(plines) == 1 and len(pages) == 1 else None)
        if hit is None:
            raise RuntimeError(f'atlas page {name}: no texture ({list(pages)})')
        img, pm = hit
        # the atlas size line under it
        size = None
        for ln in lines[i + 1:i + 6]:
            m = re.match(r'\s*size:\s*(\d+)\s*,\s*(\d+)', ln)
            if m:
                size = [int(m.group(1)), int(m.group(2))]
                break
        fname = safe_name(stem) + '.webp'
        lines[i] = fname
        pm = dict(pm, atlasName=name, atlasSize=size, file=fname, metrics=pmalib.page_metrics(img))
        if size and size != pm['size']:
            pm['scaled'] = True
        if out_dir is not None:
            write_atomic(out_dir / fname, webp_lossless(img))
        out_pages.append(pm)
    return skel, ta.m_Name, '\n'.join(lines), out_pages, mats


def tree_spines(env, root):
    """Every SkeletonAnimation / SkeletonRenderer / SkeletonGraphic under root: [(node index, class, fields, sda object)]."""
    import fx
    out, order, idx = [], [root], 0
    while order:
        go = order.pop(0)
        for t, o, d in components(env, go):
            if t.startswith('MB:') and 'skeletonDataAsset' in d:
                sf, sda = env.resolve(o.assets_file, d['skeletonDataAsset'])
                out.append((idx, t[3:], d, sda))
        idx += 1
        order[0:0] = list(fx.go_children(env, go))
    return out


def animator_default(env, go):
    """(default state name, its clip name) of the GameObject's Animator controller's first layer, or None."""
    gd = env.tt(go)
    for c in gd.get('m_Component', []):
        f, o = env.resolve(go.assets_file, c.get('component'))
        if o is None or f == 'builtin' or o.type.name != 'Animator':
            continue
        cf, co = env.resolve(o.assets_file, env.tt(o).get('m_Controller'))
        if co is None or cf == 'builtin':
            return None
        cd = env.tt(co)
        tos = {k: v for k, v in cd.get('m_TOS', [])}
        clips = []
        for cp in cd.get('m_AnimationClips', []):
            kf, ko = env.resolve(co.assets_file, cp)
            clips.append(env.tt(ko).get('m_Name') if ko is not None and kf != 'builtin' else None)
        ctl = cd.get('m_Controller', {})
        sms = ctl.get('m_StateMachineArray', [])
        if not sms:
            return None
        sm = sms[0].get('data', sms[0])
        states = sm.get('m_StateConstantArray', [])
        di = sm.get('m_DefaultState', 0)
        names = []
        for st in states:
            st = st.get('data', st)
            nm = tos.get(st.get('m_NameID'), st.get('m_NameID'))
            cl = None
            for bt in st.get('m_BlendTreeConstantArray', []):
                bt = bt.get('data', bt)
                for nd in bt.get('m_NodeArray', []):
                    nd = nd.get('data', nd)
                    cid = nd.get('m_ClipID')
                    if isinstance(cid, int) and 0 <= cid < len(clips):
                        cl = clips[cid]
                        break
                if cl:
                    break
            names.append({'state': nm, 'clip': cl, 'speed': st.get('m_Speed', 1), 'loop': bool(st.get('m_Loop', 0))})
        if not names:
            return None
        return {'default': names[min(di, len(names) - 1)], 'states': names}
    return None


def export_dyn(env, tree, info, skin_id, scan=False):
    from fxpack import Packer, scene_bytes
    cs = table('skin_table')['charSkins']
    s = cs[skin_id]
    dyn_id = s['dynIllustId']
    key = dyn_id[len('dyn_illust_'):]
    rel = find_bundle(tree, 'arts/dynchars', key)
    if rel is None:
        raise Missing(f'{skin_id}: no bundle for {dyn_id}')
    prefabs = env.prefabs(rel)
    go = prefabs.get(dyn_id) or next((v for k, v in prefabs.items() if k.lower() == dyn_id.lower()), None)
    if go is None:
        raise Missing(f'{skin_id}: no prefab {dyn_id} in {rel} ({sorted(prefabs)})')
    d = ASSETS / 'dyn' / safe_name(key)
    spines = tree_spines(env, go)
    if not spines:
        raise RuntimeError(f'{skin_id}: no skeleton')
    skels, seen = [], {}
    for nid, cls, fields, sda in spines:
        k = (id(sda.assets_file), sda.path_id)
        if k not in seen:
            skel, sname, atlas, pages, mats = spine_pages(env, sda, None if scan else d)
            stem = safe_name(re.sub(r'\.skel$', '', sname))
            if not scan:
                write_atomic(d / f'{stem}.skel', skel)
                write_atomic(d / f'{stem}.atlas', atlas.encode('utf-8'))
            seen[k] = len(skels)
            skels.append({'stem': stem, 'skel': f'dyn/{safe_name(key)}/{stem}.skel', 'atlas': f'dyn/{safe_name(key)}/{stem}.atlas',
                          'pages': [f'dyn/{safe_name(key)}/{p["file"]}' for p in pages], 'pageInfo': pages, 'materials': mats,
                          'scale': f6(env.tt(sda).get('scale')), 'skelBytes': len(skel), 'users': []})
        skels[seen[k]]['users'].append({'node': nid, 'class': cls, 'animation': fields.get('_animationName') or fields.get('startingAnimation'),
                                       'loop': bool(fields.get('loop', fields.get('startingLoop', 1))),
                                       'timeScale': f6(fields.get('timeScale', 1)),
                                       'pmaVertexColors': bool(fields.get('pmaVertexColors', (fields.get('meshGenerator') or {}).get('settings', {}).get('pmaVertexColors', 0))),
                                       'tintBlack': bool(fields.get('tintBlack', 0)), 'initialSkin': fields.get('initialSkinName'),
                                       'separatorSlotNames': fields.get('separatorSlotNames') or [], 'zSpacing': f6(fields.get('zSpacing', 0)),
                                       'useClipping': bool(fields.get('useClipping', 1))})
    all_pages = [p for sk in skels for p in sk['pageInfo']]
    all_mats = [m for sk in skels for m in sk['materials']]
    pma, why = pmalib.verdict([p['metrics'] for p in all_pages], all_mats)
    main = skels[0]
    mu = main['users'][0]
    rec = {'skinId': skin_id, 'charId': s['charId'], 'dynIllustId': dyn_id, 'key': key, 'pma': pma, 'why': why,
           'pages': [{k: p[k] for k in ('texture', 'size', 'atlasSize', 'format', 'alphaTexture', 'metrics') if k in p} for p in all_pages],
           'materials': all_mats, 'pmaVertexColors': mu['pmaVertexColors'], 'bundle': rel}
    if scan:
        write_json(META / 'pma' / f'{safe_name(skin_id)}.json', rec, indent=1)
        return rec
    pk = Packer(env)
    ex = pk.ex
    orig_material, orig_texture = ex.material, ex.texture
    state = {'skip': False}

    def material(f, o):                    # a Spine material's pages are the skeleton's own (exported above)
        dd = env.tt(o)
        sf2, so2 = env.resolve(o.assets_file, dd.get('m_Shader'))
        name = ex.shader_info(sf2, so2)['name'] if so2 is not None and sf2 != 'builtin' else None
        state['skip'] = bool(name and re.search(r'spine|skeleton', name, re.I))
        try:
            return orig_material(f, o)
        finally:
            state['skip'] = False

    def texture(f, o):
        return None if state['skip'] else orig_texture(f, o)

    ex.material, ex.texture = material, texture
    scene, ignored = pk.scene(key, go, rel)
    desc = scene['prefab']
    # what the runtime needs besides the descriptor: Animator default states, camera, Spine node, render separator
    gos = pk._walk(go)
    dx = {'animatorStates': {}}
    for nid, g in enumerate(gos):
        if 'animator' in desc['nodes'][nid]:
            a = animator_default(env, g)
            if a:
                dx['animatorStates'][nid] = a
    il = None
    for b in desc['nodes'][0].get('behaviours', []):
        f = b['fields']
        if '_cameraSize' in f:
            il = f
            dx['illust'] = {'class': b['class'], 'cameraSize': f.get('_cameraSize'), 'maxSize': f.get('_maxSize'),
                            'actionRoots': [p.get('particle', {}).get('node') for p in f.get('_particles') or [] if isinstance(p, dict) and isinstance(p.get('particle'), dict)]}
        if 'skeletonDataAsset' in f:
            dx['spine'] = {'class': b['class'], 'data': (f.get('skeletonDataAsset') or {}).get('name'), 'animation': f.get('_animationName'),
                           'separatorSlotNames': f.get('separatorSlotNames'), 'tintBlack': f.get('tintBlack'), 'pma': f.get('pmaVertexColors'),
                           'scale': main['scale']}
        if 'partsRenderers' in f:
            dx['separator'] = {'class': b['class'], 'parts': [p.get('node') if isinstance(p, dict) else None for p in f.get('partsRenderers') or []]}
    for n in desc['nodes']:
        for b in n.get('behaviours', []):
            if 'partsRenderers' in b['fields'] and 'separator' not in dx:
                dx['separator'] = {'class': b['class'], 'node': n['id'],
                                   'parts': [p.get('node') if isinstance(p, dict) else None for p in b['fields'].get('partsRenderers') or []]}
    dx['skeletons'] = [{'stem': sk['stem'], 'skel': sk['skel'], 'atlas': sk['atlas'], 'pages': sk['pages'], 'users': sk['users']} for sk in skels]
    desc['dyn'] = dx
    out = d / 'scene.json'
    write_json(out, scene)
    if il is None:
        raise RuntimeError(f'{skin_id}: no DynIllust on the root')
    actions = {}
    for p in il.get('_particles') or []:
        if isinstance(p, dict) and isinstance(p.get('particle'), dict):
            actions.setdefault(ACTIONS.get(p.get('action'), str(p.get('action'))), []).append(p['particle'].get('node'))
    animators = [x.get('node') for x in il.get('_animators') or [] if isinstance(x, dict)]
    n0 = desc['nodes'][0]
    ms = il.get('_maxSize') or {}
    label, phases = phase_label(s['charId'], skin_id)
    dynamic = {
        'key': key, 'skel': main['skel'], 'atlas': main['atlas'], 'pages': main['pages'], 'scene': rel_assets(out),
        'cameraSize': f6(il.get('_cameraSize')), 'maxSize': ms if isinstance(ms, list) else [ms.get('x'), ms.get('y')] if isinstance(ms, dict) else ms,
        'adjustes': [{'offset': a.get('offset'), 'size': a.get('size')} for a in il.get('_adjustes') or []],
        'rootPos': n0.get('pos'), 'rootRot': n0.get('rot'), 'rootScale': n0.get('scale'), 'layer': n0.get('layer'),
        'animation': mu['animation'], 'loop': mu['loop'], 'timeScale': mu['timeScale'],
        'pma': pma, 'pmaVertexColors': mu['pmaVertexColors'], 'tintBlack': mu['tintBlack'],
        'separatorSlotNames': mu['separatorSlotNames'], 'skeletonScale': main['scale'],
        'actions': actions, 'animators': animators, 'holders': il.get('_holders'),
        'fixFxDelay': il.get('_fixFxDelay'), 'animTimeFixed': il.get('_animTimeFixed'), 'extraTrackAnimations': il.get('_extraTrackAnimations'),
        'pageSizes': [p['size'] for p in main['pageInfo']], 'atlasSizes': [p.get('atlasSize') for p in main['pageInfo']],
        **({'skeletons': dx['skeletons']} if len(skels) > 1 else {}),
    }
    meta = {'skinId': skin_id, 'charId': s['charId'], 'id': (s.get('illustId') or dyn_id).replace('illust_', '', 1), 'label': label,
            'phases': phases, 'dynamic': dynamic, 'pma': rec,
            'stats': {'nodes': len(desc['nodes']), 'particleSystems': desc['stats']['particleSystems'],
                      'textures': len(scene['textures']), 'meshes': len(scene['meshes']), 'sceneBytes': out.stat().st_size,
                      'depBytes': scene_bytes(scene), 'ignored': ignored},
            'source': {'bundle': rel, 'fallback': info['fallback'].get(rel)}}
    save_meta('dyn', skin_id, meta)
    return meta


G = {}


def _init():
    tree, info = client_tree()
    G.update(tree=tree, info=info, env=asset_env(tree, info['version']))


def _job(args):
    sid, scan = args
    t = time.time()
    try:
        m = export_dyn(G['env'], G['tree'], G['info'], sid, scan)
        if len(G['env'].loaded) > 30:
            G['env'] = asset_env(G['tree'], G['info']['version'])
        return sid, m, None, time.time() - t
    except Missing as e:
        return sid, None, f'SKIP {e}', time.time() - t
    except Exception:
        return sid, None, f'ERROR {sid} {traceback.format_exc()}', time.time() - t


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('ids', nargs='*')
    ap.add_argument('--all', action='store_true')
    ap.add_argument('--scan', action='store_true')
    ap.add_argument('--ids-file')
    ap.add_argument('--jobs', type=int)
    a = ap.parse_args()
    skins = dyn_skins(set(a.ids) | set(read_ids(a.ids_file) if a.ids_file else []), a.all)
    log(len(skins), 'dyn skins', '(scan)' if a.scan else '')
    fails = []
    if skins:
        for sid, m, err, dt in run_items([(s, a.scan) for s in skins], _job, _init, jobs_arg(a.jobs)):
            if err:
                log(err)
                if err.startswith('ERROR'):
                    fails.append(sid)
                continue
            if a.scan:
                log(sid, 'pma', m['pma'], m['why'], [(p['size'], p.get('format'), bool(p.get('alphaTexture')), p['metrics'].get('overAlpha'), p['metrics'].get('zeroAlphaRgb')) for p in m['pages']],
                    sorted({k for x in m['materials'] for k in x['keywords']}), f'{dt:.1f}s')
            else:
                dd = m['dynamic']
                log(sid, m['label'], 'pma', dd['pma'], m['pma']['why'], 'pages', dd['pageSizes'], 'atlas', dd['atlasSizes'],
                    'actions', {k: len(v) for k, v in dd['actions'].items()}, m['stats'], f'{dt:.1f}s')
    if fails:
        log('FAILED', len(fails), fails)
        raise SystemExit(1)


if __name__ == '__main__':
    main()
