// settings.js — what is shown and played: the page's own choices (the selection panel) kept in localStorage, and
// Wallpaper Engine's user properties (project.json general.properties) on top — a property the user changes in
// Wallpaper Engine wins; one merely re-sent unchanged at start-up (WE sends them all on every load) does not undo a
// choice made in the page since.

const KEY = 'ark-home-wallpaper.v1';

export const DEFAULTS = Object.freeze({
  bg: 'bg_rhodes_day',          // a background id, 'random' or 'cycle' (按时间轮换)
  bgCycleMin: 30,
  musicMode: 'follow',          // 'follow' | 'pick' | 'off'
  music: null,
  volume: 0.8,
  parallax: true,
  parallaxStrength: 1,
  onlyChar: false,
  dynIllust: true,              // 动态立绘: off → every outfit shows its static illustration (the client's 「关闭」)
  illust: null,                 // { id: illust id, mode: 'static' | 'dynamic' }
  favorites: [],                // [{ id, mode }]
  rotateMin: 0,
  fps: 60,
  showPanel: false,             // WE 属性「显示选择面板」
  inputDebug: false,            // WE 属性「鼠标输入诊断」
  illustQuery: '',              // WE 属性「立绘（输入名字）」
  uiScale: 1,                   // 面板大小 (× the drawer's size, which follows the window height)
  illustScale: 1,               // 立绘大小 (× the game's layout; about the screen's bottom edge)
  sceneScale: 1,                // 立绘背景大小: a dynamic illustration's own scene background
  scaleLink: true,              // 联动: the two move together
  showFps: false,               // 显示帧率 (a test overlay)
  illustX: 0,                   // 立绘位置: offset in screen heights (x right, y down)
  illustY: 0,
});

/** WE property key → { key in the state, from WE value }. */
export const WE_PROPS = Object.freeze({
  background: { key: 'bg', from: (v) => String(v) },
  bgcycle: { key: 'bgCycleMin', from: (v) => Math.max(1, Number(v) || 30) },
  musicmode: { key: 'musicMode', from: (v) => (['follow', 'pick', 'off'].includes(v) ? v : 'follow') },
  music: { key: 'music', from: (v) => (v ? String(v) : null) },
  volume: { key: 'volume', from: (v) => Math.max(0, Math.min(100, Number(v) || 0)) / 100 },
  parallax: { key: 'parallax', from: (v) => !!v },
  parallaxstrength: { key: 'parallaxStrength', from: (v) => Math.max(0, Number(v) || 0) },
  onlychar: { key: 'onlyChar', from: (v) => !!v },
  dynillust: { key: 'dynIllust', from: (v) => !!v },
  rotateinterval: { key: 'rotateMin', from: (v) => Math.max(0, Number(v) || 0) },
  showpanel: { key: 'showPanel', from: (v) => !!v },
  inputdebug: { key: 'inputDebug', from: (v) => !!v },
  illustquery: { key: 'illustQuery', from: (v) => String(v || '').trim() },
  uiscale: { key: 'uiScale', from: (v) => Math.max(50, Math.min(200, Number(v) || 100)) / 100 },
});

export class Settings {
  constructor() {
    this.listeners = new Set();
    let saved = {};
    try { saved = JSON.parse(globalThis.localStorage?.getItem(KEY) || '{}') || {}; } catch { saved = {}; }
    this.state = { ...DEFAULTS, ...(saved.state || {}) };
    this.weSeen = saved.weSeen || {};
  }

  save() {
    try { globalThis.localStorage?.setItem(KEY, JSON.stringify({ state: this.state, weSeen: this.weSeen })); } catch { /* storage off */ }
  }

  /** Change from the page (quiet: not written to localStorage yet — a drag in progress; save() at its end). */
  set(patch, quiet = false) {
    const changed = {};
    for (const [k, v] of Object.entries(patch)) if (JSON.stringify(this.state[k]) !== JSON.stringify(v)) { this.state[k] = v; changed[k] = true; }
    if (Object.keys(changed).length) { if (!quiet) this.save(); this._emit(changed); }
  }

  /** wallpaperPropertyListener.applyUserProperties: only values that differ from the last ones WE sent apply. */
  applyWe(props) {
    const patch = {};
    for (const [name, p] of Object.entries(props || {})) {
      const map = WE_PROPS[name];
      if (!map || !p || !('value' in p)) continue;
      const raw = p.value;
      if (JSON.stringify(this.weSeen[name]) === JSON.stringify(raw)) continue;
      this.weSeen[name] = raw;
      patch[map.key] = map.from(raw);
    }
    this.save();
    if (Object.keys(patch).length) this.set(patch);
  }

  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  _emit(changed) { for (const fn of this.listeners) { try { fn(changed, this.state); } catch (e) { console.error(e); } } }
}
