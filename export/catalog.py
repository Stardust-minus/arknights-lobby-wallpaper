"""Merge <work>/meta/** into <assets>/catalog.json (docs/FORMAT.md describes it). Run after any exporter.

  python catalog.py
"""
import json

from common import ASSETS, META, CLIENT, HOT, BASE, table, write_json, data_version, log


def sorting_layers():
    import UnityPy
    env = UnityPy.load(str(CLIENT / 'globalgamemanagers'))
    for o in env.objects:
        if o.type.name == 'TagManager':
            d = o.read_typetree()
            out = []
            for i, s in enumerate(d['m_SortingLayers']):
                u = s['uniqueID'] & 0xFFFFFFFF
                out.append({'index': i, 'name': s['name'], 'uniqueID': u, 'id': u - (1 << 32) if u >= 1 << 31 else u})
            return out, d.get('layers'), d.get('tags')
    raise RuntimeError('no TagManager')


def load_dir(kind):
    out = {}
    for p in sorted((META / kind).glob('*.json')):
        m = json.loads(p.read_text(encoding='utf-8'))
        out[m.get('skinId') or m.get('id')] = m
    return out


def client_info():
    """Versions and sorting layers from the client, cached in <work>/meta/client.json (the catalog can be rebuilt while
    the client directory is away or being re-copied)."""
    cache = META / 'client.json'
    try:
        if CLIENT is None:
            raise OSError('no client directory')
        pkg = json.loads((BASE / 'hot_update_list.json').read_text(encoding='utf-8'))
        hp = HOT / 'hot_update_list.json'
        hot = json.loads(hp.read_text(encoding='utf-8')) if hp.is_file() else pkg
        layers, go_layers, tags = sorting_layers()
        ci = {'version': hot['versionId'], 'package': pkg['versionId'], 'sortingLayers': layers, 'layers': go_layers}
        write_json(cache, ci, indent=1)
    except (OSError, RuntimeError) as e:
        if not cache.is_file():
            raise
        log('client not readable, using', cache, f'({e})')
        ci = json.loads(cache.read_text())
    return ci


def main():
    ci = client_info()
    hb = table('display_meta_table')['homeBackgroundData']
    tp = META / 'thumbs.json'
    thumbs = json.loads(tp.read_text()) if tp.is_file() else {'portraits': {}, 'avatars': {}}
    order = {b['bgId']: i for i, b in enumerate(hb['homeBgDataList'])}
    bgs = []
    for bid, m in sorted(load_dir('bg').items(), key=lambda kv: order.get(kv[0], 999)):
        p = m.get('player')
        bgs.append({
            'id': bid, 'name': m['name'], 'desc': m['desc'], 'type': m['type'], 'sortId': m.get('sortId'),
            'changeRule': m.get('changeRule'),
            'forms': [{k: f[k] for k in ('id', 'music', 'left', 'right', 'preview')} |
                      ({'thumb': thumbs['bgs'][f['id']]} if thumbs.get('bgs', {}).get(f['id']) else {}) |
                      {'size': [f['sprites']['left']['size'][0] + f['sprites']['right']['size'][0], f['sprites']['left']['size'][1]]}
                      for f in m['forms']],
            'timeRule': m['timeRule'],
            'player': ({k: p[k] for k in ('img', 'pos', 'size', 'scale', 'pivot', 'anchor', 'preserveAspect', 'color', 'layer')}
                       | ({'nodes': p['nodes']} if len(p['nodes']) > 1 else {})) if p else None,
            'effects': m['effects'],
            'effectStats': {k: {x: v[x] for x in ('nodes', 'particleSystems', 'meshRenderers', 'animators', 'textures', 'meshes')}
                            for k, v in (m.get('effectInfo') or {}).items()},
            **({'effectsPending': True} if m.get('effectsPending') else {}),
        })
    musics = json.loads((META / 'musics.json').read_text()) if (META / 'musics.json').is_file() else []
    mus = []
    for r in musics:                # audio only for the lobby's music (bgm.py); the rest keeps its metadata
        lp = r['loop']
        it = r['intro'] if lp else None
        src = lp or it or {}
        m = {'id': r['id'], 'name': r['name'], 'bank': r['bank'], 'bankResolved': r['bankResolved'],
             'intro': it and it['file'], 'loop': lp and lp['file'],
             'introSamples': it and it['samples'], 'loopSamples': lp and lp['samples'],
             'sampleRate': src.get('sampleRate'), 'channels': src.get('channels'),
             'volume': r['volume'], 'crossfade': r['crossfade'], 'delay': r['delay'], 'fadeStyleId': r['fadeStyleId'],
             'introPath': r['introPath'], 'loopPath': r['loopPath']}
        for k, part in (('intro', it), ('loop', lp)):
            if part:
                m[k + 'Start'] = part.get('start', 0)
        mus.append(m)
    st = load_dir('illust')
    dy = load_dir('dyn')
    cs = table('skin_table')['charSkins']
    ct = table('character_table')
    chars = {}
    for sid in sorted(set(st) | set(dy)):
        s = cs[sid]
        c = s['charId']
        sm, dm = st.get(sid), dy.get(sid)
        ent = {'id': (sm or dm)['id'], 'label': (sm or dm)['label'], 'skinId': sid}
        if s.get('tmplId') and s['tmplId'] != c:
            ent['tmplId'] = s['tmplId']
        ent['phases'] = (sm or dm).get('phases')
        ent['brand'] = s['displaySkin'].get('skinGroupName')
        if thumbs['portraits'].get(s.get('portraitId')):
            ent['portrait'] = thumbs['portraits'][s['portraitId']]
        if thumbs['avatars'].get(s.get('avatarId')):
            ent['avatar'] = thumbs['avatars'][s['avatarId']]
        if sm:
            ent['static'] = sm['static']
        if dm:
            ent['dynamic'] = dm['dynamic']
        ds = s['displaySkin']
        key = (bool(s.get('isBuySkin')), min(ent['phases'] or [9]), ds.get('getTime') or 0, ds.get('sortId') or 0, sid)
        chars.setdefault(c, []).append((key, ent))
    ops = []
    for c, items in sorted(chars.items()):
        cd = ct.get(c, {})
        r = str(cd.get('rarity') or '')
        ops.append({'charId': c, 'name': cd.get('name', c), 'appellation': cd.get('appellation'),
                    'rarity': int(r.split('_')[-1]) if r.startswith('TIER_') else (r if isinstance(r, int) else None),
                    'profession': cd.get('profession'),
                    **({'avatar': thumbs['avatars'][c]} if thumbs['avatars'].get(c) else {}),
                    'illusts': [e for _, e in sorted(items, key=lambda x: x[0])]})
    cat = {
        'format': 'home-wallpaper-catalog', 'version': 1,
        'client': {'version': ci['version'], 'package': ci['package'], 'data': data_version()},
        'sortingLayers': ci['sortingLayers'], 'layers': ci['layers'],
        'backgrounds': bgs, 'musics': mus, 'operators': ops, 'professionIcons': thumbs.get('professions', {}),
        'defaults': {'background': hb.get('defaultBackgroundId'), 'music': hb.get('defaultBgMusicId')},
    }
    write_json(ASSETS / 'catalog.json', cat, indent=1)
    log('catalog: backgrounds', len(bgs), 'musics', len(mus), f"(with audio {sum(1 for m in mus if m['loop'])})",
        'operators', len(ops), 'illusts', sum(len(o['illusts']) for o in ops), 'dynamic', sum(1 for o in ops for i in o['illusts'] if 'dynamic' in i))


if __name__ == '__main__':
    main()
