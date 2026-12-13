"""The client's UI fonts for the selection panel (Arknights_Data/sharedassets*.assets, Font.m_FontData, OpenType as
shipped): Novecento wide (the English captions), NotoSansHans-Medium (the Chinese UI text), SourceHanSansCN-Heavy (big
titles), Bender (numbers).

  python uifonts.py [--redo]   → <assets>/ui/fonts/<name>.otf|ttf, <work>/meta/uifonts.json
"""
import argparse
import json

import UnityPy

from common import ASSETS, CLIENT, META, write_atomic, log

WANT = ('Novecentowide-Bold', 'Novecentowide-Medium', 'NotoSansHans-Medium', 'SourceHanSansCN-Heavy', 'JovannyLemonad-Bender')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--redo', action='store_true')
    a = ap.parse_args()
    mp = META / 'uifonts.json'
    if not a.redo and mp.is_file():
        prev = json.loads(mp.read_text(encoding='utf-8'))
        if all(n in prev and (ASSETS / prev[n]['file']).is_file() for n in WANT):
            log('uifonts: all', len(WANT), 'fonts already exported')
            return
    out = {}
    for p in sorted(CLIENT.glob('sharedassets*.assets')):
        f = str(p)
        env = UnityPy.load(f)
        for o in env.objects:
            if o.type.name != 'Font':
                continue
            d = o.read()
            if d.m_Name not in WANT or d.m_Name in out:
                continue
            data = bytes(d.m_FontData)
            ext = 'otf' if data[:4] == b'OTTO' else 'ttf'
            dst = ASSETS / 'ui' / 'fonts' / f'{d.m_Name}.{ext}'
            write_atomic(dst, data)
            out[d.m_Name] = {'file': f'ui/fonts/{d.m_Name}.{ext}', 'bytes': len(data), 'from': p.name}
    mp.parent.mkdir(parents=True, exist_ok=True)
    mp.write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding='utf-8')
    log('uifonts', {k: v['bytes'] for k, v in out.items()}, 'missing', [n for n in WANT if n not in out])


if __name__ == '__main__':
    main()
