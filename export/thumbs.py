"""Selection-panel thumbnails: the client's own operator card (spritepack/char_portrait_*.ab, 180 × 360, the portraitId
of skin_table) and avatar (spritepack/ui_char_avatar_*.ab, the avatarId) for every skin the catalog lists (meta/illust +
meta/dyn), plus each operator's default avatar (its charId), and the eight white profession icons
(arts/profession_large_hub: icon_profession_<x>_large_white, 108 × 109) for the panel's filter, and a card
picture per background form (bg_thumbs).

  python thumbs.py [--redo]        (without --redo, thumbnails already on disk are kept)

Output: <assets>/thumb/{portrait,avatar}/<safe name>.webp (the sprite rect, its own alpha, lossless) and
<work>/meta/thumbs.json {portraits: {portraitId: file}, avatars: {avatarId: file}, professions: {PROFESSION: file},
missing: [...]}; thumb/prof/<profession>.webp.
"""
import argparse
import json
import os

from common import (ASSETS, META, client_root, asset_env, find_bundle, table, write_atomic, webp_lossless, safe_name,
                    sprite_image, log, rel_assets, write_json)

PACKS = (('portrait', 'char_portrait_'), ('avatar', 'ui_char_avatar_'))
REDO = os.environ.get('THUMBS_REDO') == '1'


def wanted():
    cs = table('skin_table')['charSkins']
    skins = set()
    for kind in ('illust', 'dyn'):
        for p in (META / kind).glob('*.json'):
            m = json.loads(p.read_text(encoding='utf-8'))
            skins.add(m.get('skinId') or m.get('id'))
    want = {'portrait': set(), 'avatar': set()}
    for sid in skins:
        s = cs.get(sid)
        if not s:
            continue
        if s.get('portraitId'):
            want['portrait'].add(s['portraitId'])
        if s.get('avatarId'):
            want['avatar'].add(s['avatarId'])
        want['avatar'].add(s['charId'])
    return want


def bg_thumbs(width=768):
    """A sharp card picture per background form: the two exported halves side by side, scaled to `width` (the client's
    own preview sprite is a blurred 500 × 281); lossy WebP q90 (a thumbnail)."""
    import io
    from PIL import Image
    out = {}
    for p in sorted((META / 'bg').glob('*.json')):
        m = json.loads(p.read_text(encoding='utf-8'))
        for f in m.get('forms') or []:
            if not f.get('left') or not f.get('right'):
                continue
            a, b = Image.open(ASSETS / f['left']).convert('RGB'), Image.open(ASSETS / f['right']).convert('RGB')
            full = Image.new('RGB', (a.width + b.width, max(a.height, b.height)))
            full.paste(a, (0, 0)); full.paste(b, (a.width, 0))
            img = full.resize((width, round(full.height * width / full.width)), Image.LANCZOS)
            buf = io.BytesIO(); img.save(buf, 'WEBP', quality=90, method=6)
            dst = ASSETS / 'thumb' / 'bg' / f'{safe_name(f["id"])}.webp'
            write_atomic(dst, buf.getvalue())
            out[f['id']] = rel_assets(dst)
    return out


def main():
    global REDO
    ap = argparse.ArgumentParser()
    ap.add_argument('--redo', action='store_true')
    REDO = ap.parse_args().redo or REDO
    want = wanted()
    out = {'portraits': {}, 'avatars': {}}
    done = {'portrait': out['portraits'], 'avatar': out['avatars']}
    with client_root() as (tree, info):
        for kind, prefix in PACKS:
            for rel in tree.list('spritepack'):
                if not rel.rsplit('/', 1)[1].startswith(prefix):
                    continue
                env = asset_env(tree, info['version'])           # one bundle at a time: memory stays flat
                for sf in env.load_rel(rel):
                    for o in list(sf.objects.values()):
                        if o.type.name != 'Sprite':
                            continue
                        name = env.tt(o).get('m_Name')
                        if name not in want[kind] or name in done[kind]:
                            continue
                        dst = ASSETS / 'thumb' / kind / f'{safe_name(name)}.webp'
                        if not REDO and dst.is_file():          # already exported (--redo: again)
                            done[kind][name] = rel_assets(dst)
                            continue
                        img, si = sprite_image(env, o)
                        write_atomic(dst, webp_lossless(img))
                        done[kind][name] = rel_assets(dst)
                log(kind, rel, len(done[kind]), '/', len(want[kind]))
        env = asset_env(tree, info['version'])
        out['professions'] = {}
        for sf in env.load_rel(find_bundle(tree, 'arts', 'profession_large_hub')):
            for o in list(sf.objects.values()):
                name = env.tt(o).get('m_Name') if o.type.name == 'Sprite' else None
                if not name or not name.startswith('icon_profession_') or not name.endswith('_large_white'):
                    continue
                prof = name[len('icon_profession_'):-len('_large_white')]
                img, _ = sprite_image(env, o)
                dst = ASSETS / 'thumb' / 'prof' / f'{prof}.webp'
                write_atomic(dst, webp_lossless(img))
                out['professions'][prof.upper()] = rel_assets(dst)
    out['bgs'] = bg_thumbs()
    out['missing'] = sorted(f'{k}:{n}' for k in want for n in want[k] if n not in done[k])
    write_json(META / 'thumbs.json', out, indent=1)
    log('thumbs: portraits', len(out['portraits']), 'avatars', len(out['avatars']), 'professions', len(out['professions']), 'bgs', len(out['bgs']), 'missing', out['missing'])


if __name__ == '__main__':
    main()
