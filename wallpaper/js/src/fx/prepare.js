// fx/prepare.js — scene descriptors made ready before compiling (both mutate the descriptor once, at load).
//   remapLayers(desc, valueOf)   every renderer's sorting layer as its order in the client's layer list (catalog
//                                sortingLayers, read from TagManager): the serialized m_SortingLayer value is the one
//                                saved with the prefab, m_SortingLayerID is what Unity resolves at load.
//   prepareDyn(desc)             a 动态立绘 scene: the DynIllust action groups
//                                (_particles: 0 idle, 1 special, 2 start, 3 interact) start switched off and are listed
//                                for DynIllust's action changes, the Animators the scene drives (those in DynIllust
//                                `_animators` take the action triggers), the bone followers, the Spine parts.

const RENDERERS = ['particleSystemRenderer', 'meshRenderer', 'trailRenderer', 'lineRenderer', 'skinnedMeshRenderer', 'spriteRenderer'];

/**
 * The sorting-layer order of the catalog (sortingLayers: { index, name, uniqueID, id } in TagManager order; `id` is the
 * signed m_SortingLayerID of the renderers): id → value, Default = 0, layers drawn before it negative.
 */
export function layerValues(sortingLayers) {
  const list = (Array.isArray(sortingLayers) ? sortingLayers : []).slice().sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  const ids = list.map((l) => Number(l.id ?? l.uniqueID) | 0);
  let d = ids.indexOf(0);
  if (d < 0) d = list.findIndex((l) => l.name === 'Default');
  if (d < 0) d = 0;
  const map = new Map(ids.map((id, i) => [id, i - d]));
  return (id) => (map.has(Number(id) | 0) ? map.get(Number(id) | 0) : null);
}

export function remapLayers(desc, valueOf) {
  if (!valueOf) return;
  for (const n of desc.nodes || []) {
    for (const k of RENDERERS) {
      const r = n[k];
      if (!r || r.m_SortingLayerID === undefined) continue;
      const v = valueOf(r.m_SortingLayerID);
      if (v !== null) r.m_SortingLayer = v;
    }
  }
}

/** Unity sorts a CanvasRenderer-less node by its renderer; the layer value of an arbitrary renderer record. */
export const rendererLayer = (r) => Number(r?.m_SortingLayer) || 0;

export function prepareDyn(desc, valueOf) {
  remapLayers(desc, valueOf);
  const N = desc.nodes || [], dyn = desc.dyn || {}, root = N[0] || {};
  const beh = (cls) => (root.behaviours || []).find((b) => b.class === cls);
  const il = beh('DynIllust')?.fields || {};
  // action groups: node → action; switched off until their action is applied (the Idle's on the first Update)
  const actions = [];
  for (const p of il._particles || []) {
    const n = p?.particle?.node;
    if (n != null && N[n] && Number.isInteger(Number(p.action)) && Number(p.action) >= 0) { actions.push({ node: n, action: Number(p.action), active: N[n].active !== false }); N[n].active = false; }
  }
  const trig = new Set((il._animators || []).map((a) => a?.node).filter((x) => x != null));
  const actionNodes = new Set(actions.map((a) => a.node));
  const off = new Uint8Array(N.length);
  for (let i = 0; i < N.length; i++) { const p = N[i].parent; off[i] = actionNodes.has(i) || (p != null && off[p]) ? 1 : 0; }
  // the Animators outside the action groups: driven by the scene (fx/dynScene.js), from their default state, the
  // DynIllust `_animators` among them switching state on the action triggers; those inside a group play their default
  // state from the group's activation (vfx/effect.js)
  const drive = [];
  for (const [nid, st] of Object.entries(dyn.animatorStates || {})) {
    const i = Number(nid), n = N[i];
    if (!n?.animator) continue;
    const clipOf = (name) => (n.animator.clips || []).find((c) => desc.clips?.[c]?.name === name);
    const ci = clipOf(st.default?.clip);
    const states = (st.states || []).map((s) => ({ state: s.state, clip: clipOf(s.clip), speed: Number(s.speed) || 1, loop: !!s.loop })).filter((s) => s.clip != null);
    if (ci == null && !states.length) continue;
    if (ci != null) n.animator.default = ci;
    // an action group's Animator plays from the group's activation (Effect samples it from there)
    if (off[i]) continue;
    n.animator.enabled = false;
    drive.push({ node: i, clip: ci, speed: Number(st.default?.speed) || 1, states, trig: trig.has(i) });
  }
  const bones = [];
  for (let i = 0; i < N.length; i++) {
    for (const b of N[i].behaviours || []) {
      if (b.class !== 'BoneFollower' || b.enabled === false) continue;
      const f = b.fields || {};
      bones.push({ node: i, bone: String(f.boneName || ''), xy: !!f.followXYPosition, z: !!f.followZPosition, rot: !!f.followBoneRotation,
        flip: !!f.followSkeletonFlip, scale: !!f.followLocalScale });
    }
  }
  const sep = beh('SkeletonRenderSeparator'), sk = beh('SkeletonAnimation');
  const sepSlots = Array.isArray(sk?.fields?.separatorSlotNames) ? sk.fields.separatorSlotNames : [];
  const partNodes = (sep?.fields?.partsRenderers || []).map((p) => p?.node).filter((x) => x != null && N[x]);
  const mr = (n) => N[n].meshRenderer || {};
  const parts = (partNodes.length ? partNodes : [0]).map((n) => ({ node: n, order: Number(mr(n).m_SortingOrder) || 0, layer: Number(mr(n).m_SortingLayer) || 0 }));
  const writesDepth = (desc.materials || []).some((m) => (m?.passes || []).some((p) => p?.zWrite));
  const grabs = (desc.materials || []).some((m) => /grab/i.test(String(m?.shader || '')) || (m?.passes || []).some((p) => p?.grab));
  const rootScale = [0, 1, 2].map((k) => (Array.isArray(root.scale) && Number(root.scale[k])) || 1);
  return { actions, drive, bones, parts, sepSlots, writesDepth, grabs, camSize: Number(dyn.illust?.cameraSize) || Number(il._cameraSize) || 10,
    rootPos: Array.isArray(root.pos) ? root.pos.slice(0, 3) : [0, 0, 0], rootScale, skelScale: Number(dyn.spine?.scale) || 0.01,
    adjustes: Array.isArray(il._adjustes) ? il._adjustes : null, maxSize: il._maxSize || dyn.illust?.maxSize || null,
    fixFxDelay: Number(il._fixFxDelay) || 0, animTimeFixed: Number(il._animTimeFixed) || 0 };
}

/** A lobby effect scene: its layers, and the Animators' default states driven like Unity's (each on its own loop). */
export function prepareLobby(desc, valueOf) {
  remapLayers(desc, valueOf);
  const N = desc.nodes || [], dyn = desc.dyn || {};
  const drive = [];
  for (const [nid, st] of Object.entries(dyn.animatorStates || {})) {
    const i = Number(nid), n = N[i];
    if (!n?.animator) continue;
    const ci = (n.animator.clips || []).find((c) => desc.clips?.[c]?.name === st.default?.clip);
    if (ci == null) continue;
    n.animator.default = ci;
    n.animator.enabled = false;
    drive.push({ node: i, clip: ci, speed: Number(st.default?.speed) || 1, loop: !!st.default?.loop });
  }
  const root = N[0] || {};
  // Torappu.UI.UIAnimationClipHolder on the root (星迹: one 10 s clip, day at 0 s, night at 5 s): the forms' clip
  const holder = (root.behaviours || []).find((b) => b.class === 'UIAnimationClipHolder');
  const hc = holder?.fields?._clips?.[0]?.clip;
  return { drive, rootPos: Array.isArray(root.pos) ? root.pos.slice(0, 3) : [0, 0, 0],
    rootRot: Array.isArray(root.rot) ? root.rot.slice(0, 4) : null, formClip: Number.isInteger(hc) && desc.clips?.[hc] ? hc : null };
}
