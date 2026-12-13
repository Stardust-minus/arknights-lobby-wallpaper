// main.js — the wallpaper: Arknights' PC lobby (front view) with its background, assistant illustration and BGM.
// Pixi 7 + pixi-spine (vendor/, classic scripts) draw; js/wallpaper.js is this bundle (tools/build.mjs: one classic
// script, Wallpaper Engine loads the page from file://). The test hooks are on window.__wp.
import { loadJson } from './util/load.js';
import { layerValues } from './fx/prepare.js';
import { Lobby } from './lobby/lobby.js';
import { Background } from './lobby/background.js';
import { StaticIllustView } from './illust/staticIllust.js';
import { DynIllustView } from './illust/dynIllust.js';
import { Bgm, checkJoin } from './audio.js';
import { Settings } from './settings.js';
import { Panel } from './panel.js';
import { initials } from './util/pinyin.js';
import { store } from './fx/library.js';
import { fxContext } from './fx/context.js';

const P = globalThis.PIXI;
const MAX_STEP = 0.25;

// Wallpaper Engine calls the listener as soon as the page has loaded — before the catalog is in: calls wait in a queue
const weQueue = [];
let weTarget = null;
globalThis.wallpaperPropertyListener = {
  applyUserProperties: (p) => (weTarget ? weTarget.applyUserProperties(p) : weQueue.push(['applyUserProperties', p])),
  applyGeneralProperties: (p) => (weTarget ? weTarget.applyGeneralProperties(p) : weQueue.push(['applyGeneralProperties', p])),
  setPaused: (p) => (weTarget ? weTarget.setPaused(p) : weQueue.push(['setPaused', p])),
};

async function boot() {
  const q = new URLSearchParams(location.search);
  const catalog = await loadJson('catalog.json');
  const layerValue = layerValues(catalog.sortingLayers);
  const settings = new Settings();
  if (q.has('reset')) { settings.state = { ...settings.state, ...JSON.parse(q.get('reset') || '{}') }; }

  const canvas = document.getElementById('view');
  const renderer = new P.Renderer({
    view: canvas, resizeTo: undefined, width: innerWidth, height: innerHeight,
    resolution: globalThis.devicePixelRatio || 1, autoDensity: true, antialias: true,
    backgroundColor: 0x000000, backgroundAlpha: 1, premultipliedAlpha: true, powerPreference: 'high-performance', hello: false,
  });
  const lobby = new Lobby(P, renderer);
  const bgm = new Bgm();

  const bgById = new Map((catalog.backgrounds || []).map((b) => [b.id, b]));
  const musicById = new Map((catalog.musics || []).map((m) => [m.id, m]));
  const illById = new Map();
  for (const op of catalog.operators || []) for (const il of op.illusts || []) illById.set(il.id, { op, il });

  // ---- background
  let bgWanted = null, bgLoading = null, cycleIndex = -1;
  const bgIds = [...bgById.keys()];
  function pickBg(st, advance) {
    if (st.bg === 'random') return bgIds[Math.floor(Math.random() * bgIds.length)];
    if (st.bg === 'cycle') {
      const per = Math.max(1, st.bgCycleMin) * 60000;
      const i = Math.floor(Date.now() / per) % bgIds.length;
      if (advance || cycleIndex < 0) cycleIndex = i;
      return bgIds[cycleIndex];
    }
    return bgById.has(st.bg) ? st.bg : bgIds[0];
  }
  async function showBg(id) {
    if (!id || id === bgWanted) return;
    bgWanted = id;
    const b = new Background(P, renderer, lobby.holder, bgById.get(id), { layerValue });
    bgLoading = b;
    try {
      if (!(await b.load()) || bgWanted !== id) { b.destroy(); return; }
      lobby.setBackground(b);
      musicFollow();
      panel?.sync();
    } catch (e) { console.error('[bg] load failed', id, e); b.destroy(); }
  }

  // ---- illustration
  // 「动态立绘」 (the client's setting: 0 all / 1 home only → the lobby shows a skin's dynamic illustration, 2 off →
  // static only): off shows every outfit's static illustration; on, the selection's own static / dynamic choice
  let illWanted = null;
  // HomeIllustView.PlayOpenVoice: the first entry to the lobby (here the page's load) plays Start once, on the
  // illustration shown then; later assistants never do
  let entryStart = true;
  function illustKey(sel) { return sel ? `${sel.id}|${sel.mode}` : null; }
  function illustMode(sel, il) {
    const dyn = sel.mode === 'dynamic' && il.dynamic && settings.state.dynIllust !== false;
    return dyn ? 'dynamic' : il.static ? 'static' : 'dynamic';
  }
  async function showIllust(sel) {
    const found = sel && illById.get(sel.id);
    if (!found) return;
    const mode = illustMode(sel, found.il);
    const key = `${sel.id}|${mode}`;
    if (key === illWanted) return;
    illWanted = key;
    const v = mode === 'dynamic' ? new DynIllustView(P, renderer, found.il.dynamic, { layerValue, holder: lobby.holder }) : new StaticIllustView(P, lobby.holder, found.il.static);
    try {
      if (!(await v.load()) || illWanted !== key) { v.destroy(); return; }
      v.hideBehind = !!settings.state.onlyChar;
      setIllust(v);
    } catch (e) { console.error('[illust] load failed', key, e); v.destroy(); }
  }
  function setIllust(v) {
    if (entryStart) { entryStart = false; v.wantStart = true; startLog.push({ id: v.d?.key || v.s?.img || null, dynamic: !!v.ctrl }); }
    lobby.setIllust(v);
  }
  const startLog = [];
  function defaultIllust() {
    const op = (catalog.operators || [])[0];
    const il = op?.illusts?.[0];
    return il ? { id: il.id, mode: il.static ? 'static' : 'dynamic' } : null;
  }

  // ---- music
  function musicFollow() {
    const st = settings.state;
    if (st.musicMode === 'off') { bgm.play(null); return; }
    const id = st.musicMode === 'pick' && st.music ? st.music : lobby.bg?.music;
    const m = musicById.get(id);
    bgm.play(m && m.loop ? m : null);
    nowMusic = m && m.loop ? m.id : null;
    panel?.sync();
  }
  let nowMusic = null;

  // ---- settings → scene
  function apply(changed, st) {
    lobby.gyro.enabled = !!st.parallax;
    lobby.gyro.strength = Number(st.parallaxStrength) || 0;
    lobby.illustScale = Math.max(0.3, Math.min(2, Number(st.illustScale) || 1));
    lobby.sceneScale = Math.max(0.3, Math.min(2, Number(st.sceneScale) || 1));
    lobby.illustX = Math.max(-1, Math.min(1, Number(st.illustX) || 0));
    lobby.illustY = Math.max(-1, Math.min(1, Number(st.illustY) || 0));
    if (lobby.illust) lobby.illust.hideBehind = !!st.onlyChar;
    bgm.setVolume(st.volume);
    if (!changed || changed.bg || changed.bgCycleMin) showBg(pickBg(st, true));
    if (!changed || changed.illust || changed.dynIllust) showIllust(st.illust || defaultIllust());
    if (!changed || changed.musicMode || changed.music) musicFollow();
    fpsLimit = Number(st.fps) || 0;
    if (changed?.showPanel && panel) { if (st.showPanel) panel.open(); else panel.close(); }
    if (changed?.illustQuery && st.illustQuery) {
      const hit = findIllust(st.illustQuery, st);
      if (hit) settings.set({ illust: hit });
    }
  }
  // 立绘（输入名字）: the first operator matching every word (name / id / an illustration's label); in it the
  // illustration whose label matches most words, else its first; dynamic when it has one and 动态立绘 is on
  // (a word 静态 / 动态 forces the mode)
  function findIllust(q, st) {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const wantMode = words.includes('静态') ? 'static' : words.includes('动态') ? 'dynamic' : null;
    const ws = words.filter((w) => w !== '静态' && w !== '动态');
    for (const op of catalog.operators || []) {
      const all = `${op.name || ''} ${initials(op.name)} ${op.appellation || ''} ${op.charId} ${(op.illusts || []).map((i) => (i.label || '') + ' ' + i.id).join(' ')}`.toLowerCase();
      if (!ws.every((w) => all.includes(w))) continue;
      const score = (il) => ws.filter((w) => `${il.label || ''} ${il.id}`.toLowerCase().includes(w)).length;
      const rank = (il) => score(il) * 2 + (wantMode && il[wantMode] ? 1 : 0);
      const il = [...(op.illusts || [])].sort((a, b) => rank(b) - rank(a))[0];
      if (!il) continue;
      let mode = wantMode || (il.dynamic && st.dynIllust !== false ? 'dynamic' : 'static');
      if (!il[mode]) mode = il.static ? 'static' : 'dynamic';
      return { id: il.id, mode };
    }
    return null;
  }
  let fpsLimit = 60;
  // 显示帧率 (设置 → 界面): frames drawn per second, their interval (mean, longest), the CPU time of update + render,
  // WebGL draw calls per frame (the context's draw functions counted while it is on), particles; twice a second
  let fpsOn = false, fpsT0 = 0, fpsN = 0, fpsPrev = 0, fpsMaxGap = 0, fpsCpu = 0, glDraws = 0, glWrapped = false;
  function wrapGl() {
    const gl = renderer.gl;
    if (glWrapped || !gl) return;
    glWrapped = true;
    for (const f of ['drawElements', 'drawArrays', 'drawElementsInstanced', 'drawArraysInstanced']) {
      const orig = gl[f];
      if (typeof orig === 'function') gl[f] = function (...a) { glDraws++; return orig.apply(this, a); };
    }
  }
  function fpsFrame(now, cpu) {
    if (fpsPrev) fpsMaxGap = Math.max(fpsMaxGap, now - fpsPrev);
    fpsPrev = now; fpsN++; fpsCpu += cpu;
    if (!fpsT0) { fpsT0 = now; fpsN = 0; fpsCpu = 0; glDraws = 0; return; }
    const span = now - fpsT0;
    if (span < 500) return;
    const fps = (fpsN * 1000) / span, st = lobby.stats || {}, r = renderer;
    fpsEl.textContent = [
      `FPS ${fps.toFixed(1)}   上限 ${fpsLimit > 0 ? fpsLimit : '无'}`,
      `帧间隔 平均 ${(span / Math.max(1, fpsN)).toFixed(1)} ms  最长 ${fpsMaxGap.toFixed(1)} ms`,
      `CPU ${(fpsCpu / Math.max(1, fpsN)).toFixed(2)} ms/帧`,
      `绘制调用 ${(glDraws / Math.max(1, fpsN)).toFixed(0)}/帧  粒子 ${st.particles ?? '-'}`,
      `画布 ${Math.round(r.width)}×${Math.round(r.height)}  (${r.resolution}x)`,
    ].join('\n');
    fpsT0 = now; fpsN = 0; fpsCpu = 0; fpsMaxGap = 0; glDraws = 0;
  }
  const showFps = () => {
    fpsOn = !!settings.state.showFps;
    fpsEl.style.display = fpsOn ? 'block' : 'none';
    if (fpsOn) { wrapGl(); if (!fpsEl.textContent) fpsEl.textContent = 'FPS 测量中…'; fpsT0 = 0; fpsPrev = 0; }
  };
  settings.on(showFps);
  let panel = null;
  settings.on(apply);

  // ---- Wallpaper Engine
  let paused = false;
  weTarget = {
    applyUserProperties: (p) => settings.applyWe(p),
    applyGeneralProperties: (p) => { if (p && p.fps !== undefined) { settings.state.fps = Number(p.fps) || 0; fpsLimit = settings.state.fps; } },
    setPaused: (p) => { paused = !!p; bgm.setPaused(paused); if (!paused) { last = 0; schedule(); } },
  };

  // ---- input
  // 鼠标输入诊断 (WE property inputdebug): what reaches the page
  const diagEl = document.createElement('div');
  // the test overlays (top left, stacked): 显示帧率 above 鼠标输入诊断
  const hud = document.createElement('div');
  hud.style.cssText = 'position:fixed;left:12px;top:12px;z-index:40;display:flex;flex-direction:column;align-items:flex-start;gap:6px;pointer-events:none';
  document.body.append(hud);
  const fpsEl = document.createElement('div');
  fpsEl.style.cssText = 'padding:6px 9px;background:rgba(0,0,0,.72);color:#7cf;font:12px/1.5 monospace;white-space:pre;display:none';
  diagEl.style.cssText = 'padding:8px 10px;background:rgba(0,0,0,.72);color:#9f9;font:12px/1.5 monospace;white-space:pre;display:none';
  hud.append(fpsEl, diagEl);
  const hudFont = () => { const px = `${Math.max(11, 12 * innerHeight / 1080).toFixed(1)}px`; fpsEl.style.fontSize = px; diagEl.style.fontSize = px; };
  hudFont(); addEventListener('resize', hudFont);
  showFps();
  const diagN = {}; let diagLast = '', diagButtons = '-', held = false;
  addEventListener('keydown', (e) => diag('keydown', e), true);
  function diag(kind, e) {
    diagN[kind] = (diagN[kind] || 0) + 1;
    if (kind !== 'mousemove') diagLast = `${kind} @${Math.round(e.clientX)},${Math.round(e.clientY)} btn${e.button} → ${e.target && (e.target.id || e.target.className || e.target.tagName)}`;
    if (held && kind === 'mousemove') diagN['按住时 mousemove'] = (diagN['按住时 mousemove'] || 0) + 1;
    if (kind === 'mousemove') diagButtons = e.buttons;
    if (settings.state.inputDebug) diagEl.textContent = `鼠标输入诊断\n${Object.entries(diagN).map(([k, v]) => `${k}: ${v}`).join('\n')}\nmousemove 的 buttons: ${diagButtons}\n最后: ${diagLast}`;
  }
  const showDiag = () => { diagEl.style.display = settings.state.inputDebug ? 'block' : 'none'; if (settings.state.inputDebug && !diagEl.textContent) diagEl.textContent = '鼠标输入诊断\n（等待鼠标事件）'; };
  settings.on(showDiag); showDiag();
  addEventListener('mousemove', (e) => { diag('mousemove', e); lobby.gyro.mouse(e.clientX, e.clientY, innerWidth, innerHeight); });
  // HomeIllustView.ExistIllustText (panel_illustration's PointerClick): 0.5 s apart (unscaled time), else ignored; a
  // dynamic illustration then plays Interact unless an Interact or Start is playing (the client toggles the line box
  // then; the lines and voices are not part of the wallpaper)
  let lastClick = -Infinity;
  function clickIllust(x, y, now = performance.now() / 1000) {
    const il = lobby.illust;
    if (!il?.ready || !il.hit(x, y)) return 'miss';
    if (Math.abs(now - lastClick) <= 0.5) return 'cooldown';
    lastClick = now;
    return il.interact ? il.interact() : 'static';
  }
  panel = new Panel(catalog, settings, { status: () => ({ bg: lobby.bg?.bg?.id || null, music: nowMusic }) });
  // Wallpaper Engine forwards the desktop's mouse to the page through CEF; it may not make a browser dblclick (each
  // press arrives as a single click) and, on some setups, no click either — so: a double press is detected here (two
  // primary presses ≤ 450 ms and ≤ 16 px apart, outside the panel), and a press + release on one element of the panel
  // not followed by a click within 80 ms is clicked here. A native dblclick right after our own toggle is ignored.
  const inPanel = (t) => !!(t && t.closest && (t.closest('#akp') || t.closest('#akp-btn')));
  let lastDown = null, lastToggle = -1e9, downEl = null, clickTimer = 0, lastPressT = -1e9;
  function press(e) {
    if (e.button !== 0) return;
    held = true;
    if (panel?.adjusting) return;                   // 调整立绘: the drag is the panel's
    // the press's own time (when the page is busy, two slow presses could be handled back to back)
    const t = e.timeStamp > 0 ? e.timeStamp : performance.now();
    if (t - lastPressT < 30) return;                  // pointerdown + its compatibility mousedown
    lastPressT = t;
    downEl = e.target;
    if (inPanel(e.target)) { lastDown = null; return; }
    clickIllust(e.clientX, e.clientY);
    if (lastDown && t - lastDown.t <= 450 && Math.hypot(e.clientX - lastDown.x, e.clientY - lastDown.y) <= 16) {
      lastDown = null; lastToggle = t; panel.toggle();
    } else lastDown = { t, x: e.clientX, y: e.clientY };
  }
  addEventListener('pointerdown', (e) => { diag('pointerdown', e); press(e); }, true);
  addEventListener('mousedown', (e) => { diag('mousedown', e); press(e); }, true);
  addEventListener('pointerup', (e) => diag('pointerup', e), true);
  addEventListener('wheel', (e) => diag('wheel', e), { capture: true, passive: true });
  addEventListener('mouseup', (e) => {
    held = false;
    diag('mouseup', e);
    if (e.button !== 0 || !downEl || !inPanel(e.target)) return;
    const el = e.target === downEl || downEl.contains?.(e.target) ? downEl : null;
    clearTimeout(clickTimer);
    if (el) clickTimer = setTimeout(() => { diag('click(补)', e); el.click?.(); }, 80);
  }, true);
  addEventListener('click', (e) => { diag('click', e); clearTimeout(clickTimer); }, true);
  addEventListener('dblclick', (e) => { diag('dblclick', e); if (!inPanel(e.target) && !panel.adjusting && !e.target.closest?.('#akp-adj') && performance.now() - lastToggle > 600) { lastToggle = performance.now(); panel.toggle(); } });

  // ---- resize
  function resize() {
    const dpr = globalThis.devicePixelRatio || 1;
    if (renderer.resolution !== dpr) renderer.resolution = dpr;
    renderer.resize(innerWidth, innerHeight);
  }
  addEventListener('resize', resize);

  // ---- rotation timers
  let rotIndex = -1;
  setInterval(() => {
    const st = settings.state;
    if (st.bg === 'cycle') showBg(pickBg(st, true));
    lobby.bg?.checkForm(new Date()).then((ch) => { if (ch) musicFollow(); });
  }, 15000);
  let lastRotate = Date.now();
  setInterval(() => {
    const st = settings.state;
    if (!(st.rotateMin > 0) || !st.favorites.length) { lastRotate = Date.now(); return; }
    if (Date.now() - lastRotate < st.rotateMin * 60000) return;
    lastRotate = Date.now();
    const cur = st.favorites.findIndex((f) => illustKey(f) === illustKey(st.illust));
    rotIndex = (Math.max(rotIndex, cur) + 1) % st.favorites.length;
    settings.set({ illust: { ...st.favorites[rotIndex] } });
  }, 5000);

  // ---- loop
  let raf = 0, last = 0, acc = 0;
  function schedule() { if (!raf && !paused) raf = requestAnimationFrame(tick); }
  function tick(now) {
    raf = 0;
    if (paused) return;
    const dtRaw = last ? (now - last) / 1000 : 0;
    if (fpsLimit > 0 && last) {
      acc += dtRaw;
      // a frame every 1/fps (a little early is fine: the display's own frames are the clock)
      if (acc < 1 / fpsLimit - 0.002) { last = now; schedule(); return; }
    } else acc = dtRaw;
    last = now;
    const dt = Math.min(MAX_STEP, acc);
    acc = 0;
    const c0 = performance.now();
    lobby.update(dt);
    lobby.render();
    frames++;
    if (fpsOn) fpsFrame(now, performance.now() - c0);
    schedule();
  }
  let frames = 0;

  // what Wallpaper Engine sent while the catalog loaded, then the first scene
  for (const [k, p] of weQueue.splice(0)) weTarget[k](p);
  apply(null, settings.state);
  schedule();

  // ---- test hooks
  globalThis.__wp = {
    P, renderer, lobby, bgm, settings, catalog, store,
    get frames() { return frames; },
    gpu() { const c = fxContext(renderer); return c ? { textures: c.glr.textures.size, texMB: Math.round(c.glr.stats.texBytes / 1048576), meshes: c.glr.meshes.size } : null; },
    ready() { return !!(lobby.bg?.ready && lobby.illust?.ready && lobby.bg === bgLoadingDone()); },
    showBg, showIllust, checkJoin, clickIllust, DynIllustView, startLog,
    resetClickClock() { lastClick = -Infinity; },
    /** A dynamic entry shown directly (tests before the catalog lists it). */
    async showDyn(d, onlyChar = false) {
      const v = new DynIllustView(P, renderer, d, { layerValue, holder: lobby.holder });
      if (!(await v.load())) return false;
      v.hideBehind = onlyChar; illWanted = 'test'; setIllust(v); return true;
    },
    /** Step the scene by hand (screenshots): n frames of dt each, then one render. */
    step(n = 1, dt = 1 / 60) { for (let i = 0; i < n; i++) lobby.update(dt); lobby.render(); },
    pause() { paused = true; },
  };
  function bgLoadingDone() { return bgLoading; }
}

boot().catch((e) => { console.error('[wallpaper] boot failed', e); const d = document.createElement('pre'); d.style.cssText = 'color:#f88;position:fixed;left:8px;top:8px;font:12px monospace;white-space:pre-wrap'; d.textContent = String(e?.stack || e); document.body.append(d); });
