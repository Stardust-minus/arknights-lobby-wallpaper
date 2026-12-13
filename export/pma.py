"""Is a Spine page premultiplied? (Some dynamic illustrations ship premultiplied pages, most straight ones: drawn the
wrong way, the first get dark dashes on the seams and the others fall apart.)

The measurement: at the soft edge of an even, bright, opaque area, a semi-transparent pixel of a premultiplied page is
that area's colour dimmed by its own alpha (k = bright / near ≈ alpha), of a straight page the colour itself (k ≈ 1).
`straight` = median over those edge pixels of (k − a) / (1 − a): ≈ 0 premultiplied, ≈ 1 straight. `kLo` = median k for
alpha ≤ 64 (small means premultiplied).
"""
import numpy as np

THRESHOLD = 0.5


def _box(v, r):
    """Sum over the (2r+1)² square around each pixel (zero padded)."""
    p = np.pad(v, r).astype(np.float64)
    c = p.cumsum(0).cumsum(1)
    c = np.pad(c, ((1, 0), (1, 0)))
    n = 2 * r + 1
    return c[n:, n:] - c[:-n, n:] - c[n:, :-n] + c[:-n, :-n]


def page_metrics(img, r=1):
    p = np.asarray(img.convert('RGBA'))
    a = p[..., 3].astype(np.float64)
    b = p[..., :3].max(axis=2).astype(np.float64)
    solid = (a >= 250) & (b >= 64)
    cnt = _box(solid, r)
    with np.errstate(invalid='ignore', divide='ignore'):
        near = _box(b * solid, r) / cnt
        var = _box(b * b * solid, r) / cnt - near ** 2
    edge = (a >= 8) & (a <= 200) & (cnt >= 3) & (near >= 96) & (var <= 24 * 24)
    n = int(edge.sum())
    if n < 200:
        return {'edgePixels': n, 'straight': None, 'kLo': None, 'zeroAlphaRgb': None}
    af = a[edge] / 255
    k = b[edge] / near[edge]
    s = float(np.median((k - af) / (1 - af)))
    lo = af <= 64 / 255
    zero = a == 0
    return {'edgePixels': n, 'straight': round(s, 4), 'kLo': round(float(np.median(k[lo])), 4) if lo.sum() >= 50 else None,
            'zeroAlphaRgb': round(float(b[zero].mean()), 2) if zero.any() else None,
            # premultiplied colour can never exceed its alpha: the share of semi-transparent pixels that do
            'overAlpha': round(float(((b > a + 8) & (a > 0) & (a < 255)).sum() / max(1, ((a > 0) & (a < 255)).sum())), 4)}


def page_pma(m):
    """Premultiplied colour never exceeds its alpha, and is black where alpha is 0: a page is premultiplied when (almost)
    no semi-transparent pixel is brighter than its alpha (overAlpha < 0.03; lossy blocks allow a little) and the alpha-0
    pixels are black (zeroAlphaRgb < 4). Straight pages of the PC client bleed colour under alpha 0 (mean 50–180)."""
    if m.get('overAlpha') is None:
        return None
    return m['overAlpha'] < 0.03 and (m.get('zeroAlphaRgb') is None or m['zeroAlphaRgb'] < 4)


def material_pma(materials):
    """The Torappu/Spine/L2D/Skeleton-AlphaSplit material says it too: `_USEBLEED_ON` (straight input with colour bleed,
    one RGBA texture) on every straight set; none on the premultiplied ones (mostly DXT1 + an [alpha] texture,
    _UseAlphaTex 1)."""
    if not materials:
        return None
    bleed = [('_USEBLEED_ON' in (m.get('keywords') or [])) for m in materials]
    return None if any(bleed) and not all(bleed) else not bleed[0]


def verdict(pages, materials=None):
    """(pma, detail): pma from the pixels (page_pma, every page agreeing), checked against the material rule."""
    per = [page_pma(m) for m in pages]
    vals = {v for v in per if v is not None}
    px = vals.pop() if len(vals) == 1 else None
    mat = material_pma(materials)
    w = [(m['straight'], m['edgePixels']) for m in pages if m.get('straight') is not None]
    s = round(sum(x * n for x, n in w) / sum(n for _, n in w), 4) if w else None
    return (px if px is not None else mat), {'pixels': px, 'material': mat, 'agree': px == mat, 'straightness': s}
