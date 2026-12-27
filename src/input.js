// 输入：键盘、手柄、触屏，统一成油门/刹车/转向/手刹
import { clamp } from './util.js';

const KEYS = {
  KeyW: 'up', ArrowUp: 'up', KeyS: 'down', ArrowDown: 'down', KeyA: 'left', ArrowLeft: 'left', KeyD: 'right', ArrowRight: 'right', Space: 'hand',
};

export class Input {
  constructor(onAction) {
    this.k = {};
    this.steer = 0;
    this.thr = 0;
    this.brk = 0;
    this.touch = { steer: 0, thr: 0, brk: 0, hand: 0, on: false };
    this.pad = null;
    this.view = [0, 0]; // 右摇杆：转头
    this.padBtn = [];
    this.onAction = onAction;
    const act = {
      KeyC: 'camera', KeyR: 'reset', KeyP: 'pause', Escape: 'pause', KeyH: 'hud', KeyM: 'mute', KeyE: 'gearUp', KeyQ: 'gearDown', ShiftLeft: 'gearUp', ControlLeft: 'gearDown', Enter: 'confirm',
    };
    addEventListener('keydown', (e) => {
      if (e.target.closest?.('input,select,textarea')) return;
      const m = KEYS[e.code];
      if (m) {
        this.k[m] = true;
        this.source = 'key';
        if (!e.target.closest?.('button') || e.code !== 'Space') e.preventDefault();
      }
      if (act[e.code] && !e.repeat) onAction(act[e.code], e);
    });
    addEventListener('keyup', (e) => {
      const m = KEYS[e.code];
      if (m) this.k[m] = false;
    });
    addEventListener('blur', () => (this.k = {}));
  }

  poll(paused = false) {
    const p = navigator.getGamepads ? [...navigator.getGamepads()].find((g) => g && g.connected && g.axes.length >= 2) : null;
    if (!p) {
      if (!paused) this.view[0] = this.view[1] = 0;
      return null;
    }
    const b = (i) => p.buttons[i]?.value || 0;
    // 暂停期间及切换当帧只响应暂停键，其他按键也要记下状态，避免继续时误触
    const pauseOnly = paused || (b(9) > 0.5 && !this.padBtn[9]);
    const map = { 3: 'camera', 8: 'reset', 9: 'pause', 1: 'gearUp', 2: 'gearDown', 5: 'gearUp', 4: 'gearDown', 0: 'confirm' };
    for (const i in map) {
      const on = b(i) > 0.5;
      if (on && !this.padBtn[i] && (!pauseOnly || map[i] === 'pause')) this.onAction(map[i], null);
      this.padBtn[i] = on;
    }
    if (pauseOnly) return null;
    const vx = p.axes[2] || 0;
    const vy = p.axes[3] || 0;
    const l = Math.hypot(vx, vy);
    const g = l < 0.16 ? 0 : Math.min(1, (l - 0.16) / 0.8) / l;
    this.view[0] = vx * g;
    this.view[1] = vy * g;
    let s = p.axes[0] || 0;
    s = Math.abs(s) < 0.06 ? 0 : (s - Math.sign(s) * 0.06) / 0.94;
    if (Math.abs(s) > 0.1 || b(7) > 0.1 || b(6) > 0.1) this.source = 'pad';
    return { steer: Math.sign(s) * Math.pow(Math.abs(s), 1.35), thr: b(7), brk: b(6), hand: Math.max(b(0), b(12)) };
  }

  update(dt, speed) {
    const k = this.k;
    const pad = this.poll();
    const step = (v, t, up, dn) => {
      const r = Math.abs(t) > Math.abs(v) && Math.sign(t) === Math.sign(v || t) ? up : dn;
      return v + clamp(t - v, -r * dt, r * dt);
    };
    const ks = (k.right ? 1 : 0) - (k.left ? 1 : 0);
    // 键盘转向：按得越久越深，高速时更柔和
    const q = 3.4 - clamp(speed / 36) * 1.3;
    this.steer = step(this.steer, ks, q, 6.5);
    this.thr = step(this.thr, k.up ? 1 : 0, 5.5, 9);
    this.brk = step(this.brk, k.down ? 1 : 0, 4.6, 10);
    const t = this.touch;
    const pick = (a, b2, c) => [a, b2, c].reduce((m, v) => (Math.abs(v) > Math.abs(m) ? v : m), 0);
    return {
      steer: clamp(pick(this.steer, pad?.steer || 0, t.steer), -1, 1),
      throttle: Math.max(this.thr, pad?.thr || 0, t.thr),
      brake: Math.max(this.brk, pad?.brk || 0, t.brk),
      hand: Math.max(k.hand ? 1 : 0, pad?.hand || 0, t.hand),
    };
  }
}
