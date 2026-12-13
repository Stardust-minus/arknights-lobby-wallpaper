// illust/dynActions.js — the lobby's 动态立绘 actions, the client's way (Torappu.UI.DynIllust /
// DynIllustBase):
//
// DynActor = DynIllust (the prefab's component). ChangeAction(action, speed) remembers the request and applies it
//   (_ApplyAnimation); when the skeleton has no such animation the previous action stays. Applying:
//     Spine track 0 ← "Idle" / "Special" / "Start" / "Interact" (DynIllustActNames), looping when speed ≤ 0;
//     playEnd = Time.time + duration × speed (never for a loop) — Update puts the Idle back (speed −1) once it passes;
//     DynIllust._particles: the groups of this action SetActive(true), every other group SetActive(false) (with
//       `_fixFxDelay`, FxDelay.ForceToEnd first — a group's FxDelay waits again from its next activation either way);
//     the `_animators` that are active get the action's trigger (s_animatorTriggerDict) — fx/dynScene.js `trigger`;
//     the idle-continuous timer: a looping Idle keeps the time it began, anything else clears it. When the Idle's
//       Spine loop completes after ≥ 90 s of it (IDLE_COMPLETE_SYNC_THRESHOLD_SECONDS), the Idle is applied again (the
//       animators get the Idle trigger, back in step with the skeleton).
//   LateUpdate: with `_animTimeFixed`, a non-looping action whose track time reached its duration → Idle.
//   playingTime = AnimationState.GetCurrent(0).trackTime (TrackEntry +0x88).
//
// DynIllustCtrl = UICharacterDynIllust (the home page's driver). States DEACTIVATED, JUST_ACTIVATED, IDLE,
//   INTERACTION, START. Special plays by itself: its timer is set on activation to 3–8 s from now (SP_IDLE_TIME.INIT
//   (3, 9), Random.Range of ints, plus the Idle's rounded track time) and after every Special / Interact / Start to
//   10–23 s (RESUME (10, 24)) of Idle track time — it only runs while the playing action is the Idle. PlayInteraction
//   only from IDLE (an Interact may cut a Special short); PlayStart from IDLE or INTERACTION.

export const ACT = Object.freeze({ NONE: -1, IDLE: 0, SPECIAL: 1, START: 2, INTERACT: 3 });
/** DynIllustActNames by DynIllustAction. */
export const ACT_NAMES = Object.freeze(['Idle', 'Special', 'Start', 'Interact']);
export const STATE = Object.freeze({ DEACTIVATED: 0, JUST_ACTIVATED: 1, IDLE: 2, INTERACTION: 3, START: 4 });
export const SP_IDLE_TIME = Object.freeze({ INIT: [3, 9], RESUME: [10, 24] });
export const IDLE_COMPLETE_SYNC_THRESHOLD_SECONDS = 90;

/** System.Math.Round (to even). */
export function roundHalfEven(x) {
  const f = Math.floor(x), d = x - f;
  if (d < 0.5) return f;
  if (d > 0.5) return f + 1;
  return f % 2 === 0 ? f : f + 1;
}

/** A uniform [0, 1) that leaves Math.random alone (the effects' seeds come from it). */
export function cryptoRandom() {
  const a = new Uint32Array(1);
  globalThis.crypto.getRandomValues(a);
  return a[0] / 4294967296;
}

/** UnityEngine.Random.Range(int min, int max): max exclusive. */
export const rangeInt = (rng, min, max) => (max <= min ? min : min + Math.min(max - min - 1, Math.floor(rng() * (max - min))));

export class DynActor {
  /**
   * @param {any} spine PIXI.spine.Spine (autoUpdate off; this updates it)
   * @param {{ scene?: any, fixFxDelay?: boolean, animTimeFixed?: boolean, onApply?: Function }} o
   *   scene: fx/dynScene.js DynScene (applyAction, trigger) or null
   */
  constructor(spine, o = {}) {
    this.spine = spine; this.o = o;
    this.time = 0;                 // Time.time of this illustration
    this.action = ACT.NONE;        // m_action (the last request)
    this.speed = -1;
    this.playingAction = ACT.NONE;
    this.playingAnim = null;
    this.trackEntry = null;
    this.playEnd = 0;              // the first Update applies the Idle
    this.idleStart = -1;           // m_idleContinuousStartTime
    this.resyncEligible = true;    // IsIdleResyncEligible(context) [ASSUMED] true in the lobby
    this.log = null;               // tests: [{ t, action, ok }]
    spine.state.addListener({ complete: (e) => this._onComplete(e) });
  }

  /** The animation of an action: the exact DynIllustActNames name, else the same name in another case. */
  animationOf(action) {
    const name = ACT_NAMES[action];
    if (!name) return null;
    const data = this.spine.spineData;
    return data.findAnimation(name) || data.animations.find((a) => a.name.toLowerCase() === name.toLowerCase()) || null;
  }

  get playingTime() {
    if (!this.playingAnim) return 0;
    const e = this.spine.state.getCurrent(0);
    return e ? e.trackTime : 0;
  }

  /** DynIllust.ChangeAction: the request applied, or the previous one kept when it cannot be. */
  changeAction(action, speed) {
    const prev = this.action, prevSpeed = this.speed;
    this.action = action; this.speed = speed;
    const ok = this._apply();
    if (!ok) { this.action = prev; this.speed = prevSpeed; }
    if (this.log) this.log.push({ t: this.time, action, speed, ok });
    return ok;
  }

  _apply() {
    const anim = this.animationOf(this.action);
    if (!anim) return false;
    // _RefreshIdleContinuousTimerOnActionApply
    if (this.action === ACT.IDLE && !(this.speed > 0)) { if (this.idleStart < 0) this.idleStart = this.time; } else this.idleStart = -1;
    this.playingAnim = anim;
    const loop = !(this.speed > 0);
    this.spine.state.setAnimation(0, anim.name, loop);
    this.trackEntry = this.spine.state.getCurrent(0);
    this.playingAction = this.action;
    this.playEnd = loop ? Infinity : this.time + anim.duration * this.speed;
    this.o.scene?.applyAction(this.action, !!this.o.fixFxDelay);
    this.o.scene?.trigger(this.action);
    this.o.onApply?.(this.action);
    return true;
  }

  /** Update (the Idle back after a one-shot), the skeleton, LateUpdate. */
  update(dt) {
    this.time += dt;
    if (this.time >= this.playEnd) this.changeAction(ACT.IDLE, -1);
    this.spine.update(dt);
    const e = this.trackEntry;
    if (this.o.animTimeFixed && e && !e.loop && e.animation && e.trackTime >= e.animation.duration) this.changeAction(ACT.IDLE, -1);
  }

  /** _OnSpineAnimationComplete: the Idle applied again after 90 s of it (at a loop's end). */
  _onComplete(e) {
    if (!e || e.trackIndex !== 0 || e !== this.trackEntry || !this.resyncEligible) return;
    if (this.playingAction !== ACT.IDLE || this.speed > 0 || this.idleStart < 0) return;
    if (this.time - this.idleStart < IDLE_COMPLETE_SYNC_THRESHOLD_SECONDS) return;
    this.idleStart = this.time;
    this.changeAction(ACT.IDLE, -1);
  }
}

export class DynIllustCtrl {
  /** @param {DynActor} actor @param {() => number} [rng] */
  constructor(actor, rng = cryptoRandom) {
    this.actor = actor; this.rng = rng;
    this.state = STATE.DEACTIVATED;
    this.timer = null;             // { min, max, target }
    this.autoIdleSpecialDisable = false;
    this.log = null;               // tests
  }

  onActivated() { this.state = STATE.JUST_ACTIVATED; }

  get isPlayingInteraction() { return this.state === STATE.INTERACTION; }
  get isPlayingStart() { return this.state === STATE.START; }

  _reset(type) {
    let [min, max] = SP_IDLE_TIME[type];
    if (type === 'INIT' && this.actor.playingAction === ACT.IDLE) {
      // _UniformSPActionTime: from now
      const r = roundHalfEven(this.actor.playingTime);
      min += r; max += r;
    }
    this.timer = { type, min, max, target: rangeInt(this.rng, min, max) };
    if (this.log) this.log.push({ t: this.actor.time, timer: { ...this.timer } });
  }

  _promote() {
    this._reset('INIT');
    const p = this.actor.playingAction;
    this.state = p === ACT.INTERACT ? STATE.INTERACTION : p === ACT.START ? STATE.START : STATE.IDLE;
  }

  /** OnTick → _UpdateState. */
  tick() {
    const a = this.actor;
    switch (this.state) {
      case STATE.JUST_ACTIVATED: this._promote(); break;
      case STATE.IDLE:
        if (this.autoIdleSpecialDisable || a.playingAction !== ACT.IDLE) break;
        if (this.timer && a.playingTime >= this.timer.target) {
          a.changeAction(ACT.SPECIAL, 1);
          this._reset('RESUME');
        }
        break;
      case STATE.INTERACTION: if (a.playingAction !== ACT.INTERACT) { this._reset('RESUME'); this.state = STATE.IDLE; } break;
      case STATE.START: if (a.playingAction !== ACT.START) { this._reset('RESUME'); this.state = STATE.IDLE; } break;
      default: break;
    }
  }

  /** PlayInteraction (the home page's click): only from IDLE. */
  playInteraction() {
    if (this.state === STATE.JUST_ACTIVATED) this._promote();   // _EnsureManualActionState [ASSUMED]
    if (this.state !== STATE.IDLE) return false;
    this.actor.changeAction(ACT.INTERACT, 1);
    this.state = STATE.INTERACTION;
    return true;
  }

  /** PlayStart (the first entry to the lobby): from IDLE or INTERACTION. */
  playStart() {
    if (this.state !== STATE.IDLE && this.state !== STATE.INTERACTION) return false;
    this.actor.changeAction(ACT.START, 1);
    this.state = STATE.START;
    return true;
  }
}
