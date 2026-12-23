// 第一人称的视线：按住画面拖动、触屏滑动或手柄右摇杆转头，松开后回正；
// 没有手动操作时，视线自动看向弯里
import { clamp, lerp, soft } from './util.js';

const YAW = 1.95; // 左右极限（弧度，约 112 度）
const UP = 0.62;
const DOWN = 0.74;

export class Look {
  // el：接收拖动的画面；active()：当前是否处于可以转头的机位；onUse：第一次手动转头时通知
  constructor(el, active, onUse) {
    this.active = active;
    this.onUse = onUse;
    this.yaw = 0; // 最终偏转：左、上为正
    this.pitch = 0;
    this.pad = [0, 0];
    this.reset();
    let id = null;
    let x = 0;
    let y = 0;
    el.addEventListener('pointerdown', (e) => {
      if (id !== null || !active() || (e.pointerType === 'mouse' && e.button > 2)) return;
      id = e.pointerId;
      [x, y] = [e.clientX, e.clientY];
      el.setPointerCapture(id);
      this.drag = true;
      // 从当前视线接着转，不会先跳回正中
      this.raw = [this.m[0], this.m[1]];
      el.style.cursor = 'grabbing';
    });
    el.addEventListener('pointermove', (e) => {
      if (e.pointerId !== id) return;
      // 往哪边拖就往哪边看；拖半个屏幕宽约转 80 度
      const k = (e.pointerType === 'mouse' ? 2.8 : 3.4) / Math.max(innerWidth, 640);
      this.raw[0] = clamp(this.raw[0] - (e.clientX - x) * k, -YAW * 1.5, YAW * 1.5);
      this.raw[1] = clamp(this.raw[1] - (e.clientY - y) * k, -DOWN * 1.5, UP * 1.5);
      [x, y] = [e.clientX, e.clientY];
    });
    const end = (e) => {
      if (e.pointerId !== id) return;
      id = null;
      this.drag = false;
      this.wait = 0.22;
      el.style.cursor = active() ? 'grab' : '';
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('contextmenu', (e) => active() && e.preventDefault());
  }

  reset() {
    this.m = [0, 0]; // 手动偏转及其速度
    this.v = [0, 0];
    this.raw = [0, 0];
    this.a = 0; // 自动看弯
    this.av = 0;
    this.hand = 0; // 手动接管的程度
    this.wait = 0;
    this.drag = false;
    this.used = false;
    this.yaw = this.pitch = 0;
  }

  // auto：建议的自动视线（弧度，左为正）
  update(dt, auto) {
    if (dt <= 0) return;
    const [px, py] = this.active() ? this.pad : [0, 0];
    const stick = Math.hypot(px, py) > 0;
    const on = this.drag || stick;
    let t0 = 0;
    let t1 = 0;
    if (this.drag) {
      t0 = soft(this.raw[0], YAW * 0.72, YAW);
      t1 = this.raw[1] > 0 ? soft(this.raw[1], UP * 0.6, UP) : soft(this.raw[1], DOWN * 0.6, DOWN);
    } else if (stick) {
      const c = (q) => Math.sign(q) * Math.pow(Math.abs(q), 1.4);
      t0 = -c(px) * YAW * 0.92;
      t1 = -c(py) * (py < 0 ? UP : DOWN) * 0.92;
    }
    if (on && !this.used) {
      this.used = true;
      this.onUse?.();
    }
    if (!on && this.wait > 0) {
      // 松手后先停一瞬，再回正
      this.wait -= dt;
      [t0, t1] = this.m;
    }
    // 临界阻尼弹簧：拖动时紧跟，回正时像真的转头，先快后慢
    const w = this.drag ? 26 : stick ? 11 : 6.2;
    const n = Math.max(1, Math.ceil(dt * 120));
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < 2; k++) {
        const t = k ? t1 : t0;
        this.v[k] += ((t - this.m[k]) * w * w - this.v[k] * 2 * w) * h;
        this.m[k] += this.v[k] * h;
      }
      this.av += ((auto - this.a) * 26 - this.av * 9.6) * h;
      this.a += this.av * h;
    }
    const busy = on || Math.hypot(this.m[0], this.m[1]) > 0.06;
    this.hand += ((busy ? 1 : 0) - this.hand) * (1 - Math.exp(-dt * (busy ? 7 : 3)));
    this.yaw = lerp(this.a, 0, this.hand) + this.m[0];
    this.pitch = this.m[1];
  }
}
