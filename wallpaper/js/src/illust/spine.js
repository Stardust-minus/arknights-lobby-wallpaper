// illust/spine.js — a 动态立绘's skeleton: the atlas text and its pages read here (XHR: file://), the pages kept
// premultiplied on the GPU (a straight page premultiplied while decoding, a PMA one as it is — catalog `pma`), the
// .skel parsed by pixi-spine's own loader parser (the bundle exports no SkeletonBinary). pixi-spine is the vendored
// bundle patched by tools/get_vendor.py (bone / IK / path fixes, two-colour tint).
import { assetUrl, loadText, loadBytes, loadBitmap } from '../util/load.js';

function spineParser(P) {
  const list = P.Assets?.loader?.parsers || [];
  return list.find((p) => typeof p.test === 'function' && p.test('x.skel') && typeof p.parse === 'function') || null;
}

/** Atlas page name → the catalog's page path (by file name; else the page list in order). */
function pagePath(name, pages, i) {
  const base = String(name).split('/').pop();
  return pages.find((p) => String(p).split('/').pop() === base) || pages[i] || null;
}

/**
 * Whether a page is stored premultiplied, when the catalog does not say: a straight page has colour where alpha is
 * small (bled edges); a premultiplied one never has a channel above its alpha.
 */
async function looksPremultiplied(path) {
  try {
    const bmp = await loadBitmap(path, { premultiply: false });
    const W = bmp.width, H = bmp.height;
    const cv = new OffscreenCanvas(W, H);
    const g = cv.getContext('2d', { willReadFrequently: true });
    g.drawImage(bmp, 0, 0);
    bmp.close();
    const d = g.getImageData(0, 0, W, H).data;
    let over = 0, seen = 0;
    for (let i = 0; i < d.length; i += 4 * 7) {
      const a = d[i + 3];
      if (a === 0 || a === 255) continue;
      seen++;
      if (Math.max(d[i], d[i + 1], d[i + 2]) > a + 2) over++;
    }
    return seen > 0 ? over / seen < 0.01 : true;
  } catch { return true; }
}

/**
 * @param {any} P PIXI with pixi-spine
 * @param {{ skel: string, atlas: string, pages: string[], pma?: boolean }} d catalog `dynamic`
 * @returns {Promise<{ data: any, textures: any[] }>}
 */
export async function loadSpine(P, d) {
  const [atlasText, bytes] = await Promise.all([loadText(d.atlas), loadBytes(d.skel)]);
  const pages = Array.isArray(d.pages) ? d.pages : [];
  const pma = typeof d.pma === 'boolean' ? d.pma : pages.length ? await looksPremultiplied(pages[0]) : true;
  if (typeof d.pma !== 'boolean') console.info('[spine] pages', pma ? 'premultiplied' : 'straight', '(detected)', d.skel);
  const textures = [];
  let pageNo = 0;
  const loads = [];
  const atlas = await new Promise((resolve, reject) => {
    let done = false;
    const a = new P.spine.TextureAtlas(atlasText, (name, cb) => {
      const path = pagePath(name, pages, pageNo++);
      const job = (path ? loadBitmap(path, { premultiply: !pma }) : Promise.reject(new Error(`no page ${name}`))).then((bmp) => {
        const base = new P.BaseTexture(bmp, { alphaMode: P.ALPHA_MODES.PMA, scaleMode: P.SCALE_MODES.LINEAR });
        textures.push(base);
        cb(base);
      });
      job.catch((e) => { if (!done) { done = true; reject(e); } });
      loads.push(job);
    }, (obj) => { if (!done) { done = true; resolve(obj || a); } });
  });
  await Promise.all(loads);
  const parser = spineParser(P);
  if (!parser) throw new Error('pixi-spine loader missing');
  // some skeletons ship as Spine JSON under the .skel name (char_4058_pepe_2, char_1016_agoat2_epoque#34, …):
  // pixi-spine picks its JSON parser by a .json src holding an object with bones, else reads the bytes as binary
  let skel = bytes, src = assetUrl(d.skel);
  const head = new Uint8Array(bytes, 0, Math.min(8, bytes.byteLength));
  let k = 0;
  while (k < head.length && (head[k] === 0x20 || head[k] === 0x09 || head[k] === 0x0a || head[k] === 0x0d || head[k] === 0xef || head[k] === 0xbb || head[k] === 0xbf)) k++;
  if (head[k] === 0x7b) { skel = JSON.parse(new TextDecoder().decode(bytes)); src = src.replace(/\.skel$/i, '') + '.json'; }
  const res = await parser.parse(skel, { src, data: { spineAtlas: atlas } }, P.Assets.loader);
  const data = res?.spineData || res;
  if (!data || !Array.isArray(data.animations)) throw new Error(`bad skeleton ${d.skel}`);
  return { data, textures };
}

/**
 * pixi-spine 4.0.6 opens a clip for a slot whose setup attachment is a ClippingAttachment even after the animation put a
 * mesh there: such a slot starts on the Idle's t = 0 attachment.
 */
export function fixStaleClips(data, idle) {
  const anim = data?.animations?.find((a) => a.name === idle) || data?.animations?.find((a) => /^idle$/i.test(a.name)) || data?.animations?.[0];
  const skin = data?.defaultSkin;
  if (!anim || !skin) return [];
  const isClip = (a) => !!a && (a.type === 6 || 'endSlot' in a);
  const changed = [];
  for (const tl of anim.timelines || []) {
    if (!Array.isArray(tl.attachmentNames) && !ArrayBuffer.isView(tl.attachmentNames)) continue;
    const slot = data.slots?.[tl.slotIndex];
    if (!slot || !(tl.frames?.[0] === 0)) continue;
    const at0 = tl.attachmentNames[0];
    if (!at0 || at0 === slot.attachmentName) continue;
    if (isClip(skin.getAttachment(tl.slotIndex, slot.attachmentName)) && !isClip(skin.getAttachment(tl.slotIndex, at0))) { slot.attachmentName = at0; changed.push(slot.name); }
  }
  return changed;
}

/** The animation names of a skeleton by role (Idle / Interact / Special / Start), case-insensitively. */
export function animRoles(data) {
  const names = data.animations.map((a) => a.name);
  const find = (re) => names.find((n) => re.test(n)) || null;
  return { idle: find(/^idle$/i) || names[0], interact: find(/^interact$/i), special: find(/^special$/i), start: find(/^start$/i), names };
}
