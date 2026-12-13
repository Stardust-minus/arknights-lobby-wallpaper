"""Lobby music: the intro / loop clips every home background plays, as the game's own Vorbis in Ogg (fsb_ogg.py), and the
whole music table with each music's bank resolved.

audio_data.musics[id].bank → bgmBanks[name] (through bankAlias when absent) → intro / loop paths
(Audio/Sound_Beta_2/Music/<dir>/<clip>) → AudioClip <clip> in audio/sound_beta_2/music/<dir>/<clip or track>.ab (FSB5).

  python bgm.py [--redo]

Files: <assets>/bgm/<clip>.ogg; metadata <work>/meta/bgm/<clip>.json and <work>/meta/musics.json (every music, with
intro / loop filled in for the clips exported).
"""
import argparse
import json
import re
import time
import traceback

from common import (ASSETS, META, Missing, client_root, asset_env, find_bundle, table, write_atomic, write_json, safe_name,
                    log, rel_assets, meta_path, f6)
import fsb_ogg


def resolve_bank(name):
    a = table('audio_data')
    banks = {b['name']: b for b in a['bgmBanks']}
    seen = []
    while name and name not in banks and name not in seen:
        seen.append(name)
        name = a['bankAlias'].get(name)
    return (name, banks[name]) if name in banks else (None, None)


def lobby_music_ids():
    hb = table('display_meta_table')['homeBackgroundData']
    return {f['bgMusicId'] for b in hb['homeBgDataList'] for f in b.get('multiFormList') or [] if f.get('bgMusicId')}


def clip_raw(clip):
    from UnityPy.helpers.ResourceReader import get_resource_data
    if clip.m_AudioData:
        return bytes(clip.m_AudioData)
    r = clip.m_Resource
    return get_resource_data(r.m_Source, clip.object_reader.assets_file, r.m_Offset, r.m_Size)


def find_clip(env, tree, path):
    """path: a bgmBanks intro / loop → (AudioClip, bundle)."""
    p = path.lower()
    d, stem = p.rsplit('/', 1)
    rel = find_bundle(tree, d, stem) or find_bundle(tree, d, re.sub(r'_(intro|loop)$', '', stem))   # one bundle per track
    if rel is None:
        raise Missing(f'{path}: no bundle')
    names = []
    for sf in env.load_rel(rel):
        for o in sf.objects.values():
            if o.type.name == 'AudioClip':
                c = o.read()
                names.append(c.m_Name)
                if c.m_Name.lower() == stem:
                    return c, rel
    raise Missing(f'{path}: no AudioClip {stem} in {rel} ({names})')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--redo', action='store_true', help='rewrap every clip again')
    a = ap.parse_args()
    musics = table('audio_data')['musics']
    lobby = lobby_music_ids()
    # the clips of the lobby's music; the stream serial numbers follow their sorted order
    want = {}
    for m in musics:
        _, bank = resolve_bank(m['bank'])
        if m['id'] in lobby and bank and bank.get('loop'):
            for part in ('intro', 'loop'):
                if bank.get(part):
                    want[bank[part].lower()] = bank[part]
    done, fails, skipped = {}, [], []
    headers = fsb_ogg.setup_headers()
    t0 = time.time()
    with client_root() as (tree, info):
        env = None
        for path in want.values():
            stem = path.rsplit('/', 1)[1]
            mp = meta_path('bgm', stem)
            if not a.redo and mp.is_file():
                cm = json.loads(mp.read_text(encoding='utf-8'))
                if (ASSETS / cm['file']).is_file() and cm.get('clientVersion') == info['version']:
                    done[path.lower()] = cm
                    continue
            try:
                env = env or asset_env(tree, info['version'])
                clip, rel = find_clip(env, tree, path)
                f = fsb_ogg.fsb5(clip_raw(clip))
                if f['crc'] not in headers:
                    raise RuntimeError(f'{path}: no Vorbis setup header for CRC32 {f["crc"]:#010x}')
                name = safe_name(clip.m_Name)
                done[path.lower()] = {'clip': clip.m_Name, 'path': path, 'name': name, 'bundle': rel, 'f': f}
            except Missing as e:
                skipped.append(str(e))
                log('SKIP', e)
            except Exception:
                fails.append(path)
                log('ERROR', path, traceback.format_exc())
    order = sorted(done.values(), key=lambda m: f"bgm/{m.get('name') or safe_name(m['clip'])}.flac")
    for k, m in enumerate(order):
        if 'f' not in m:
            continue
        f = m.pop('f')
        ogg, npk, last = fsb_ogg.rewrap(f, headers[f['crc']], fsb_ogg.SERIAL_BASE + k)
        if not f['samples'] - 4096 <= last <= f['samples'] + 4096:
            log('  WARN', m['path'], 'packets end at', last, 'for', f['samples'])
        out = ASSETS / 'bgm' / f"{m['name']}.ogg"
        write_atomic(out, ogg)
        m.update({'file': rel_assets(out), 'samples': f['samples'], 'sampleRate': f['rate'], 'channels': f['channels'],
                  'seconds': f6(f['samples'] / f['rate']), 'crc': f['crc'], 'packets': npk, 'lastGranule': last,
                  'bytes': len(ogg), 'clientVersion': info['version']})
        write_json(meta_path('bgm', m['path'].rsplit('/', 1)[1]), m, indent=1)
        log(m['path'], m['samples'], '@', m['sampleRate'], f"{m['bytes'] / 1e6:.1f} MB")
    rows = []
    for m in musics:
        bank_name, bank = resolve_bank(m['bank'])
        row = {'id': m['id'], 'name': m['name'], 'bank': m['bank'], 'bankResolved': bank_name, 'intro': None, 'loop': None,
               'introPath': bank and bank.get('intro'), 'loopPath': bank and bank.get('loop'),
               'volume': bank and bank.get('volume'), 'crossfade': bank and bank.get('crossfade'),
               'delay': bank and bank.get('delay'), 'fadeStyleId': bank and bank.get('fadeStyleId')}
        for part in ('intro', 'loop'):
            cm = done.get((row[f'{part}Path'] or '').lower())
            if cm and 'file' in cm:
                row[part] = {'file': cm['file'], 'samples': cm['samples'], 'sampleRate': cm['sampleRate'],
                             'channels': cm['channels'], 'start': 0}
        rows.append(row)
    write_json(META / 'musics.json', rows, indent=1)
    log('musics', len(rows), 'with audio', sum(1 for r in rows if r['loop']), 'clips', sum(1 for m in done.values() if 'file' in m),
        f'{time.time() - t0:.0f}s', 'skipped', len(skipped))
    if fails:
        log('FAILED', len(fails), fails)
        raise SystemExit(1)


if __name__ == '__main__':
    main()
