#!/usr/bin/env python3
"""Install wallpaper/vendor/pixi-spine.js: pixi-spine 4.0.6 from the npm registry, patched.

pixi-spine contains the Spine Runtimes, which are licensed under the Spine Runtimes License (tools/spine/SPINE-LICENSE),
not MIT: each user must obtain their own Spine Editor license. This repository therefore does not ship the bundle; this
script downloads it on your machine, checks it, and applies the wallpaper's patches:

  - fixes in the bundle's Spine 3.7 / 3.8 runtimes (checked against the official spine-ts 3.8 runtime, which pixi-spine
    4.0.6 runs older skeletons on):
      path     PathConstraint.update: a doubled `if (tangents)` leaves the rotation 0 in chain / chain-scale modes
      bone     Bone.updateWorldTransformWith, NoRotationOrReflection: the parent basis divided by the skeleton's scale
               instead of the function's own y-down one (bones mirrored a little)
      ik       IkConstraint.apply1: the same y-down slip for NoRotationOrReflection, and the OnlyTranslation offset
               not flipped for y-down
      spacing  PathConstraint.update, percent spacing under chain scale scaled like fixed spacing
      noScale  Bone.updateWorldTransformWith, NoScale: the reflection test mirrored (a parent scaled to 0 flips a child)
  - the two-colour tint (a slot's dark colour, "tint black"), which pixi-spine 4.x does not draw: tools/spine/
    two-color-tint.js, appended once after the bundle.

Usage:  python tools/get_vendor.py [--dest wallpaper/vendor] [--from-file pixi-spine-4.0.6.tgz | pixi-spine.js] [--force]
Exit code 0 when wallpaper/vendor/pixi-spine.js is in place (already there and correct: nothing is downloaded).
Standard library only.
"""
import argparse
import hashlib
import io
import re
import sys
import tarfile
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
VERSION = '4.0.6'
URL = f'https://registry.npmjs.org/pixi-spine/-/pixi-spine-{VERSION}.tgz'
MEMBER = 'package/dist/pixi-spine.js'
UPSTREAM_SHA256 = '76f45edf421c8bb408ec1be94338862e069e1e7f57cd20628dc60f6e5d009426'   # package/dist/pixi-spine.js
PATCHED_SHA256 = 'f4685a30197298a49cb5488dfc9bd67068106af93cc6afa2aec77b19b6282182'   # the patched bundle
EXPECTED = {'path': 2, 'bone': 1, 'ik': 2, 'spacing': 2, 'noScale': 2, 'tint': 1}
MARK = '/* two-colour tint for pixi-spine 4.x (tools/get_vendor.py, tools/spine/two-color-tint.js) */'
TINT = ROOT / 'tools' / 'spine' / 'two-color-tint.js'
W = r'[A-Za-z0-9_$]+'     # a minified identifier


def sha256(b):
    return hashlib.sha256(b).hexdigest()


def patch(src, tint_src, mark=MARK):
    """The patched bundle and how many of each patch applied (see the module docstring)."""
    n = dict.fromkeys(EXPECTED, 0)

    def path_fix(m):
        n['path'] += 1
        t, r, positions, p = m.groups()
        return f'if(({t}?{r}={positions}[{p}-1]:'
    out = re.sub(rf'if\(({W})&&\(\1\?({W})=({W})\[({W})-1\]:', path_fix, src)

    before = out

    def bone_fix(m):
        # the function's own sx / sy: `o=this.skeleton.scaleX,d=zt.yDown?-this.skeleton.scaleY:this.skeleton.scaleY`
        head = before[max(0, m.start() - 2000):m.start()]
        own = list(re.finditer(rf'({W})=this\.skeleton\.scaleX,({W})={W}\.yDown\?-this\.skeleton\.scaleY:this\.skeleton\.scaleY', head))
        if not own:
            return m.group(0)
        n['bone'] += 1
        return f'{m.group(1)}/={own[-1].group(1)},{m.group(2)}/={own[-1].group(2)}'
    out = re.sub(rf'({W})/=this\.skeleton\.scaleX,({W})/=this\.skeleton\.scaleY', bone_fix, out)

    st = re.search(rf'({W})\.yDown\?-this\.skeleton\.scaleY', out)
    if st:
        settings = st.group(1)

        def ik_fix(m):
            n['ik'] += 1
            sa, pa, t, sc, pc, pb, s, pd = m.groups()
            sy = f'({settings}.yDown?-{t}.skeleton.scaleY:{t}.skeleton.scaleY)'
            return f'{sa}={pa}/{t}.skeleton.scaleX,{sc}={pc}/{sy};{pb}=-{sc}*{s}*{t}.skeleton.scaleX,{pd}={sa}*{s}*{sy}'
        out = re.sub(rf'({W})=({W})/({W})\.skeleton\.scaleX,({W})=({W})/\3\.skeleton\.scaleY;({W})=-\4\*({W})\*\3\.skeleton\.scaleX,({W})=\1\*\7\*\3\.skeleton\.scaleY', ik_fix, out)

        def ik_translate(m):
            n['ik'] += 1
            mode, tx, x, b, ty, y = m.groups()
            return (f'case {mode}.OnlyTranslation:{tx}={x}-{b}.worldX,{ty}={settings}.yDown?{b}.worldY-{y}:{y}-{b}.worldY;'
                    f'break;case {mode}.NoRotationOrReflection:const')
        out = re.sub(rf'case ({W})\.OnlyTranslation:({W})=({W})-({W})\.worldX,({W})=({W})-\4\.worldY;break;case \1\.NoRotationOrReflection:const', ik_translate, out)

        def no_scale(m):
            n['noScale'] += 1
            a, d, b, c, y_down = m.groups()
            det = f'{a}*{d}-{b}*{c}'
            return f'({y_down}.yDown?-({det}):{det})<0!=(this.skeleton.scaleX<0!=this.skeleton.scaleY<0)'
        out = re.sub(rf'({W})\*({W})-({W})\*({W})<0!=\(({W})\.yDown\?this\.skeleton\.scaleX<0!=this\.skeleton\.scaleY>0:this\.skeleton\.scaleX<0!=this\.skeleton\.scaleY<0\)', no_scale, out)

    def spacing_fix(m):
        n['spacing'] += 1
        mode, data, length, kinds, mid, scale, loop, spaces, i, setup, value, world = m.groups()
        return (f'{mode}={data}.spacingMode,{length}={mode}=={kinds}.Length,{mid}if({scale}||{mode}!={kinds}.Percent){{{loop}'
                f'{spaces}[++{i}]={mode}=={kinds}.Percent?{value}:({length}?{setup}+{value}:{value})*{world}/{setup}}}}}}}else')
    out = re.sub(rf'({W})=({W})\.spacingMode,({W})=\1==({W})\.Length,([\s\S]{{0,200}}?)if\(({W})\|\|\3\)\{{([\s\S]{{0,400}}?)({W})\[\+\+({W})\]=\(\3\?({W})\+({W}):\11\)\*({W})/\10\}}\}}\}}else',
                 spacing_fix, out)

    if (mark not in out and re.search(rf'\.SpineBase={W}', out) and re.search(rf'\bcreateSprite\({W},{W},{W}\)\{{', out)
            and re.search(rf'\bnewMesh\({W},{W},{W},{W},{W}\)\{{', out)):
        n['tint'] += 1
        block = f'\n{mark}\n;({tint_src})(this.PIXI);'
        at = out.rfind('\n//# sourceMappingURL=')
        out = out[:at] + block + out[at:] if at >= 0 else f'{out}{block}\n'
    return out, n


def upstream_bytes(from_file):
    if from_file:
        data = Path(from_file).read_bytes()
    else:
        print(f'downloading {URL}')
        with urllib.request.urlopen(URL, timeout=60) as r:
            data = r.read()
    if data[:2] == b'\x1f\x8b':                                   # the npm tarball
        with tarfile.open(fileobj=io.BytesIO(data), mode='r:gz') as tf:
            data = tf.extractfile(tf.getmember(MEMBER)).read()
    if sha256(data) != UPSTREAM_SHA256:
        raise SystemExit(f'{MEMBER}: unexpected content (sha256 {sha256(data)}); expected pixi-spine {VERSION}')
    return data


def build(from_file=None):
    src = upstream_bytes(from_file).decode('utf-8')
    tint = TINT.read_text(encoding='utf-8')
    tint = tint[:-1] if tint.endswith('\n') else tint
    out, n = patch(src, tint)
    if n != EXPECTED:
        raise SystemExit(f'patches applied {n}, expected {EXPECTED}')
    return out.encode('utf-8')


def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    ap.add_argument('--dest', default=str(ROOT / 'wallpaper' / 'vendor'))
    ap.add_argument('--from-file', help='a local pixi-spine-4.0.6.tgz or its package/dist/pixi-spine.js (no download)')
    ap.add_argument('--force', action='store_true', help='rebuild even if the installed file is correct')
    a = ap.parse_args()
    dest = Path(a.dest) / 'pixi-spine.js'
    if not a.force and dest.is_file() and sha256(dest.read_bytes()) == PATCHED_SHA256:
        print(f'{dest}: up to date')
        return 0
    data = build(a.from_file)
    if PATCHED_SHA256 and sha256(data) != PATCHED_SHA256:
        raise SystemExit(f'patched bundle: sha256 {sha256(data)}, expected {PATCHED_SHA256}')
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_bytes(data)
    print(f'{dest}: pixi-spine {VERSION} patched ({len(data)} bytes)')
    return 0


if __name__ == '__main__':
    sys.exit(main())
