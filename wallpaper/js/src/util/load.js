// util/load.js — every file the wallpaper reads, through XMLHttpRequest: Wallpaper Engine opens the page from file://,
// where fetch() is refused and only XHR reads sibling files (Chrome needs --allow-file-access-from-files for the same).
// Paths in the catalog and the scene files are relative to assets/ (docs/FORMAT.md); an absolute
// "/assets/…" is the same folder.

/** A catalog / scene path → a URL relative to index.html. */
export function assetUrl(p) {
  if (typeof p !== 'string' || !p) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(p)) return p;
  const s = p.replace(/^\/+/, '').replace(/#/g, '%23');
  return s.startsWith('assets/') ? s : 'assets/' + s;
}

/** GET as `type` ('json' | 'arraybuffer' | 'blob' | 'text'). file:// answers with status 0. */
export function xhr(url, type = 'arraybuffer') {
  return new Promise((resolve, reject) => {
    const r = new XMLHttpRequest();
    r.open('GET', url, true);
    r.responseType = type === 'json' ? 'text' : type;
    r.onload = () => {
      const ok = r.status === 200 || (r.status === 0 && r.response != null && (type !== 'text' && type !== 'json' || r.response !== ''));
      if (!ok) { reject(new Error(`load ${r.status} ${url}`)); return; }
      if (type === 'json') {
        try { resolve(JSON.parse(r.response)); } catch (e) { reject(new Error(`bad json ${url}: ${e.message}`)); }
      } else resolve(r.response);
    };
    r.onerror = () => reject(new Error(`load failed ${url}`));
    r.send();
  });
}

export const loadJson = (p) => xhr(assetUrl(p), 'json');
export const loadText = (p) => xhr(assetUrl(p), 'text');
export const loadBytes = (p) => xhr(assetUrl(p), 'arraybuffer');

/**
 * Decode a picture without the browser touching its values: no colour-space conversion, alpha as stored, unless
 * `premultiply` (a straight-alpha picture Pixi is to blend as premultiplied). flipY: an upload for Unity-style
 * sampling (v = 0 at the bottom row).
 */
export async function loadBitmap(p, { premultiply = false, flipY = false } = {}) {
  const blob = await xhr(assetUrl(p), 'blob');
  return createImageBitmap(blob, {
    premultiplyAlpha: premultiply ? 'premultiply' : 'none',
    colorSpaceConversion: 'none',
    imageOrientation: flipY ? 'flipY' : 'from-image',
  });
}

/** A Pixi texture of a picture, kept premultiplied on the GPU (the straight ones premultiplied while decoding). */
export async function loadPixiTexture(P, p, { pma = false, mipmap = true } = {}) {
  const bmp = await loadBitmap(p, { premultiply: !pma });
  const base = new P.BaseTexture(bmp, {
    alphaMode: P.ALPHA_MODES.PMA,
    mipmap: mipmap ? P.MIPMAP_MODES.ON : P.MIPMAP_MODES.OFF,
    scaleMode: P.SCALE_MODES.LINEAR,
    anisotropicLevel: mipmap ? 16 : 0,
  });
  return new P.Texture(base);
}
