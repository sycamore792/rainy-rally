// 车辆动力学：刚体 + 四轮射线悬挂 + 摩擦圆轮胎 + 四驱序列变速。纯数学，可在 Node 里测试
import { clamp, lerp, smooth, Noise } from './util.js';

const g = 9.81;
const DT = 1 / 240;

export const SPEC = {
  mass: 1390,
  I: [1800, 2050, 560], // 俯仰、横摆、侧倾
  wheelBase: 2.53,
  a: 1.22, // 质心到前轴
  b: 1.31,
  track: 1.58,
  R: 0.325,
  rest: 0.4,
  top: 0.12,
  k: [37000, 35000],
  bump: [2900, 2800],
  rebound: [4600, 4300],
  arb: [13000, 11000],
  ratios: [14.2, 10.1, 7.7, 6.15, 5.05, 4.25],
  idle: 1500,
  redline: 7300,
  maxSteer: 0.6,
};

const TORQUE = [[800, 120], [1500, 210], [2200, 300], [3000, 392], [3800, 438], [4800, 430], [5600, 398], [6400, 345], [7000, 285], [7500, 190], [7900, 0]];
export function torqueAt(rpm) {
  for (let i = 1; i < TORQUE.length; i++) {
    if (rpm < TORQUE[i][0]) {
      const [a, x] = TORQUE[i - 1];
      const [b, y] = TORQUE[i];
      return lerp(x, y, clamp((rpm - a) / (b - a)));
    }
  }
  return 0;
}

// 辅助档位：lane 循线（松手自动顺路、分担一部分弯道转向），brake 弯前自动控速
export const ASSIST = {
  easy: { abs: true, tc: 0.8, steer: 0.8, stab: 0.85, lane: 0.85, brake: 1, reach: 0.066 },
  std: { abs: true, tc: 0.6, steer: 0.78, stab: 0.75, lane: 0.7, brake: 0, reach: 0.07 },
  pro: { abs: false, tc: 0, steer: 0.55, stab: 0.25, lane: 0, brake: 0, reach: 0.085 },
};

// 归一化摩擦曲线：σ=1 处达到峰值，之后缓慢回落
const grip = (s, C) => Math.sin(C * Math.atan(s * Math.tan(Math.PI / (2 * C))));

export class Car {
  constructor(stage) {
    this.stage = stage;
    this.noise = new Noise(31);
    this.p = [0, 0, 0];
    this.v = [0, 0, 0];
    this.q = [0, 0, 0, 1];
    this.w = [0, 0, 0]; // 车体坐标角速度
    this.wheels = [0, 1, 2, 3].map((i) => ({
      x: (i % 2 ? 1 : -1) * SPEC.track * 0.5, z: i < 2 ? -SPEC.a : SPEC.b, front: i < 2,
      om: 0, c: 0, cv: 0, load: 0, slip: 0, spin: 0, contact: false, surf: null, gr: { s: 0, d: 0, y: 0, u: 0, half: 3, gravel: 0, vw: 1 }, side: 0,
    }));
    this.input = { throttle: 0, brake: 0, steer: 0, hand: 0 };
    this.assist = { ...ASSIST.std, auto: true };
    this.time = 0;
    this.events = [];
    this.damage = 0;
    this.reset(stage.startS, 0);
  }

  reset(s, d = 0) {
    const f = this.stage.frame(s);
    const x = f.x + f.rx * d;
    const z = f.z + f.rz * d;
    const y = this.stage.crossHeight(s, d, x, z);
    this.p = [x, y + 0.53, z];
    this.v = [0, 0, 0];
    this.w = [0, 0, 0];
    const yaw = -f.th - Math.PI / 2;
    const pitch = Math.atan(f.slope);
    const cy = Math.cos(yaw / 2);
    const sy = Math.sin(yaw / 2);
    const cx = Math.cos(pitch / 2);
    const sx = Math.sin(pitch / 2);
    this.q = [cy * sx, sy * cx, -sy * sx, cy * cx];
    for (const w of this.wheels) {
      w.om = 0;
      w.c = 0.1;
      w.cv = 0;
      w.gr.s = s;
    }
    this.s = s;
    this.d = d;
    this.gear = 1;
    this.rpm = SPEC.idle;
    this.boost = 0;
    this.shiftT = 0;
    this.shiftDir = 0;
    this.clutch = 0;
    this.delta = 0;
    this.steerCmd = 0;
    this.gLat = 0;
    this.gLong = 0;
    this.gVert = 1;
    this.air = 0;
    this.speed = 0;
    this.beta = 0;
    this.hold = true;
    this.rolled = 0;
  }

  // 四元数旋转
  rot(v, o = [0, 0, 0]) {
    const [x, y, z, w] = this.q;
    const tx = 2 * (y * v[2] - z * v[1]);
    const ty = 2 * (z * v[0] - x * v[2]);
    const tz = 2 * (x * v[1] - y * v[0]);
    o[0] = v[0] + w * tx + y * tz - z * ty;
    o[1] = v[1] + w * ty + z * tx - x * tz;
    o[2] = v[2] + w * tz + x * ty - y * tx;
    return o;
  }

  inv(v, o = [0, 0, 0]) {
    const q = this.q;
    this.q = [-q[0], -q[1], -q[2], q[3]];
    this.rot(v, o);
    this.q = q;
    return o;
  }

  shift(dir) {
    if (this.shiftT > 0) return;
    const n = this.gear + dir;
    if (n < -1 || n > SPEC.ratios.length) return;
    if (n === 0 || (this.gear === -1 && dir > 0)) {
      if (Math.abs(this.speed) > 4) return;
      this.gear = this.gear > 0 ? -1 : 1;
    } else this.gear = n;
    this.shiftT = 0.13;
    this.shiftDir = dir;
    this.events.push({ t: 'shift', dir });
  }

  // 循线辅助当前给出的转角（自动驾驶据此扣除，避免重复转向）
  laneBias() {
    return this._lane || 0;
  }

  // 表面属性：抓地、滚阻、颠簸幅度、峰值滑移
  surface(gr) {
    const { u, gravel: gv } = gr;
    const st = this.stage;
    const mud = st.lerpArr(st.mud, gr.s);
    const edge = smooth(-0.7, 0.1, u);
    const mu0 = lerp(0.93, 0.74, gv) - 0.13 * Math.max(edge, smooth(0.62, 1, mud) * 0.7) * (1 - gv);
    const o = (this._s ||= {});
    const off = smooth(0.0, 1.2, u - gr.vw * 0.7);
    const deep = smooth(1, 4, u - gr.vw);
    o.mu = lerp(mu0, lerp(0.56, 0.46, deep), off);
    o.roll = lerp(0.012 + 0.012 * gv, 0.07 + 0.06 * deep, off);
    o.rough = lerp(lerp(0.0035, 0.012, gv), 0.03, off);
    o.peak = lerp(lerp(0.115, 0.17, gv), 0.24, off);
    o.C = lerp(1.42, 1.22, Math.max(gv, off));
    o.type = off > 0.5 ? 2 : gv > 0.5 ? 1 : 0;
    return o;
  }

  // 把一帧平均切成若干子步，画面与物理严格同步，不会抖动
  step(dt) {
    const n = Math.max(1, Math.round(Math.min(dt, 0.1) / DT));
    for (let i = 0; i < n; i++) this.#sub(Math.min(dt, 0.1) / n);
  }

  #sub(h) {
    const { p, v, w, wheels: W, input: In, assist: As } = this;
    this.time += h;
    const F = this.rot([0, 0, -1]);
    const Rt = this.rot([1, 0, 0]);
    const U = this.rot([0, 1, 0]);
    const vf = v[0] * F[0] + v[1] * F[1] + v[2] * F[2];
    const vr = v[0] * Rt[0] + v[1] * Rt[1] + v[2] * Rt[2];
    this.speed = vf;
    const V = Math.hypot(vf, vr);
    this.beta = V > 2 ? Math.atan2(vr, Math.abs(vf)) : 0;

    // ---- 转向：键盘/手柄给的是“想要的前轮侧偏”，叠加车轮回正 ----
    const lim = steerLimit(V, As.reach);
    const fv = V > 3 && vf > 0 ? Math.atan2(vr + w[1] * -SPEC.a, vf) : 0; // 前轴处的速度方向
    let lane = 0;
    this.laneOn = 0;
    if (As.lane > 0 && vf > 4) {
      const st = this.stage;
      const th = st.lerpArr(st.th, this.s);
      const c = Math.cos(th);
      const n = Math.sin(th);
      // 行进方向与车头朝向相对道路的夹角，右偏为正
      const pv = Math.atan2(-v[0] * n + v[2] * c, v[0] * c + v[2] * n);
      const ph = Math.atan2(-F[0] * n + F[2] * c, F[0] * c + F[2] * n);
      const psi = 0.6 * pv + 0.4 * ph;
      const half = st.lerpArr(st.half, this.s);
      const on = smooth(half + 4, half + 0.6, Math.abs(this.d)) * smooth(1.0, 0.6, Math.abs(psi)) * smooth(4, 9, vf);
      const k = st.lerpArr(st.kSmooth, Math.min(this.s + 1.5 + V * 0.24, st.n - 2));
      const ff = k * (SPEC.wheelBase + 0.0062 * V * V);
      // 贴近路边时轻轻推回
      const edge = clamp(Math.abs(this.d) - (half - 1.15), 0, 1.6) * -Math.sign(this.d) * 0.055;
      lane = on * As.lane * (ff * 1.05 - psi * 0.85 + edge);
      this.laneOn = on;
    }
    this._lane = lane;
    const want = clamp(In.steer * lim + lane + fv * As.steer * smooth(3, 9, V), -SPEC.maxSteer, SPEC.maxSteer);
    const rate = lerp(4.6, 3.2, smooth(10, 35, V));
    this.delta += clamp(want - this.delta, -rate * h, rate * h);

    // ---- 发动机与传动 ----
    const dir = this.gear < 0 ? -1 : 1;
    const ratio = (this.gear < 0 ? 13.5 : SPEC.ratios[this.gear - 1]) * dir;
    const omF = (W[0].om + W[1].om) * 0.5;
    const omR = (W[2].om + W[3].om) * 0.5;
    const omD = (omF + omR) * 0.5;
    let rpmW = Math.abs(omD * ratio) * 9.5493;
    let thr = In.throttle;
    if (this.shiftT > 0) {
      this.shiftT -= h;
      thr = this.shiftDir > 0 ? 0 : 0.35;
    }
    const cut = this.rpm > SPEC.redline ? 0 : 1;
    if (!cut && !this._lim) this.events.push({ t: 'limit' });
    this._lim = !cut;
    const launch = this.hold ? 4600 : 3300;
    const slipRpm = thr > 0.05 ? lerp(SPEC.idle, launch, thr) : SPEC.idle;
    const target = Math.max(rpmW, slipRpm);
    this.rpm += (target - this.rpm) * (1 - Math.exp(-h * (rpmW > slipRpm ? 60 : 14)));
    const boostT = thr * smooth(1800, 3400, this.rpm);
    this.boost += (boostT - this.boost) * (1 - Math.exp(-h * (boostT > this.boost ? 5.5 : 3.2)));
    let Te = torqueAt(this.rpm) * thr * cut * (0.5 + 0.5 * this.boost) - (16 + this.rpm * 0.0095) * (1 - thr) * smooth(900, 2200, rpmW);
    if (this.hold) Te = 0;
    // 牵引控制
    const slipMax = Math.max(W[0].spin, W[1].spin, W[2].spin, W[3].spin);
    if (Te > 0) Te *= 1 - As.tc * smooth(1.6, 4.5, slipMax);
    const Tw = Te * ratio * 0.9;
    const eng = 0.11 * ratio * ratio * 0.25 * (this.shiftT > 0 ? 0.2 : 1);
    const Iw = 1.25 + eng;
    this.clutch = clamp((slipRpm - rpmW) / 2500);

    // ---- 悬挂与接地 ----
    const Fw = [0, 0, 0];
    const Tb = [0, 0, 0]; // 车体坐标力矩
    const comp = [0, 0, 0, 0];
    let grounded = 0;
    for (let i = 0; i < 4; i++) {
      const k = W[i];
      const A = this.rot([k.x, SPEC.top, k.z]);
      const ax = p[0] + A[0];
      const ay = p[1] + A[1];
      const az = p[2] + A[2];
      const gr = this.stage.ground(ax - U[0] * 0.5, az - U[2] * 0.5, k.gr.s, k.gr);
      const sf = this.surface(gr);
      k.sf = { ...sf };
      const n1 = this.noise.n2(ax * 1.9 + i, az * 1.9);
      const n2 = this.noise.n2(ax * 0.5, az * 0.5 + 7);
      const yg = gr.y + sf.rough * (n1 * 0.9 + n2 * 1.5);
      const hgt = (ay - yg) / Math.max(U[1], 0.35);
      const c = clamp(SPEC.rest + SPEC.R - hgt, 0, 0.32);
      k.cv = (c - k.c) / h;
      k.c = c;
      k.contact = c > 0 && U[1] > 0.2;
      comp[i] = c;
    }
    for (let i = 0; i < 4; i++) {
      const k = W[i];
      const ax = k.front ? 0 : 1;
      k.load = 0;
      if (!k.contact) continue;
      grounded++;
      const cv = clamp(k.cv, -4, 4);
      let N = SPEC.k[ax] * k.c + (cv > 0 ? SPEC.bump[ax] : SPEC.rebound[ax]) * cv;
      N += SPEC.arb[ax] * (k.c - comp[i ^ 1]);
      if (k.c > 0.2) N += (k.c - 0.2) * 190000;
      k.load = clamp(N, 0, 26000);
    }
    this.air = grounded === 0 ? this.air + h : 0;

    // ---- 轮胎 ----
    const steerSign = [this.delta, this.delta, 0, 0];
    const torqueLock = (a, b, c, mx) => clamp((a - b) * c, -mx, mx);
    const cFR = In.hand > 0.3 ? 0 : torqueLock(omF, omR, 420, 1700);
    const cF = torqueLock(W[0].om, W[1].om, 130, 520);
    const cR = torqueLock(W[2].om, W[3].om, 190, 900);
    const wW = this.rot(w); // 世界坐标角速度
    let fxSum = 0;
    let fySum = 0;
    for (let i = 0; i < 4; i++) {
      const k = W[i];
      const cs = Math.cos(steerSign[i]);
      const sn = Math.sin(steerSign[i]);
      // 地面法线
      const gx = k.gr;
      const e = 0.35;
      let nx = 0;
      let ny = 1;
      let nz = 0;
      const rc = this.rot([k.x, SPEC.top - (SPEC.rest + SPEC.R - k.c), k.z]);
      if (k.contact) {
        const st = this.stage;
        const px = p[0] + rc[0];
        const pz = p[2] + rc[2];
        const go = (this._g ||= {});
        const y1 = st.ground(px + e, pz, gx.s, go).y;
        const y2 = st.ground(px, pz + e, gx.s, go).y;
        const y0 = st.ground(px, pz, gx.s, go).y;
        nx = (y0 - y1) / e;
        nz = (y0 - y2) / e;
        const L = Math.hypot(nx, 1, nz);
        nx /= L;
        ny = 1 / L;
        nz /= L;
      }
      // 轮平面方向
      let tx = F[0] * cs + Rt[0] * sn;
      let ty = F[1] * cs + Rt[1] * sn;
      let tz = F[2] * cs + Rt[2] * sn;
      const dn = tx * nx + ty * ny + tz * nz;
      tx -= nx * dn;
      ty -= ny * dn;
      tz -= nz * dn;
      const tl = Math.hypot(tx, ty, tz) || 1;
      tx /= tl;
      ty /= tl;
      tz /= tl;
      const sx = ty * nz - tz * ny;
      const sy = tz * nx - tx * nz;
      const sz = tx * ny - ty * nx;
      const vx = v[0] + wW[1] * rc[2] - wW[2] * rc[1];
      const vy = v[1] + wW[2] * rc[0] - wW[0] * rc[2];
      const vz = v[2] + wW[0] * rc[1] - wW[1] * rc[0];
      const vl = vx * tx + vy * ty + vz * tz;
      const vs = vx * sx + vy * sy + vz * sz;
      const sf = k.sf;
      const v0 = 0.7;
      const bx = Math.abs(vl) * sf.peak + v0;
      const by = Math.abs(vl) * sf.peak * 1.12 + v0;
      const mu = sf.mu * (1 - 0.06 * clamp((k.load - 3400) / 3400, -0.5, 1.5));

      // 本轮扭矩
      let T = Tw * (k.front ? 0.27 : 0.23);
      if (k.front) T += (i ? cF : -cF) - cFR * 0.5;
      else T += (i === 3 ? cR : -cR) + cFR * 0.5;
      const sxN0 = (k.om * SPEC.R - vl) / bx;
      let Tbk = In.brake * (k.front ? 2380 : 1120);
      if (As.abs && In.brake > 0 && Math.abs(vl) > 2.5) Tbk *= 1 - 0.92 * smooth(0.75, 1.5, -sxN0 * Math.sign(vl));
      if (!k.front) Tbk += In.hand * 2900;
      if (this.hold) Tbk = 4000;
      Tbk += k.load * sf.roll * SPEC.R;

      let Fx = 0;
      let Fy = 0;
      if (k.contact && k.load > 0) {
        const sN = (k.om * SPEC.R - vl) / bx;
        const yN = vs / by;
        const sig = Math.hypot(sN, yN);
        const m = sig > 1e-5 ? (mu * k.load * grip(sig, sf.C)) / sig : 0;
        Fx = m * sN;
        Fy = -m * yN;
        k.slip = Math.hypot(k.om * SPEC.R - vl, vs);
        k.spin = Math.abs(sN);
        k.side = yN;
        // 半隐式更新轮速
        const K = (m / bx) * SPEC.R * SPEC.R;
        const num = k.om + (h / Iw) * (T - Fx * SPEC.R + K * k.om);
        k.om = num / (1 + (h / Iw) * K);
      } else {
        k.slip = 0;
        k.spin = 0;
        k.side = 0;
        k.om += (h / Iw) * T;
      }
      const db = (h / Iw) * Tbk;
      if (Math.abs(k.om) <= db) k.om = 0;
      else k.om -= Math.sign(k.om) * db;

      if (!k.contact) continue;
      const fx = tx * Fx + sx * Fy + nx * k.load;
      const fy = ty * Fx + sy * Fy + ny * k.load;
      const fz = tz * Fx + sz * Fy + nz * k.load;
      Fw[0] += fx;
      Fw[1] += fy;
      Fw[2] += fz;
      fxSum += Fx;
      fySum += Fy;
      // 力臂抬高一点，减弱键盘操作时的翻滚倾向
      const r1 = rc[1] * 0.78;
      const mx = r1 * fz - rc[2] * fy;
      const my = rc[2] * fx - rc[0] * fz;
      const mz = rc[0] * fy - r1 * fx;
      const b = this.inv([mx, my, mz]);
      Tb[0] += b[0];
      Tb[1] += b[1];
      Tb[2] += b[2];
    }

    // ---- 空气与重力 ----
    const drag = 0.56 * V;
    Fw[0] -= v[0] * drag;
    Fw[2] -= v[2] * drag;
    const down = 0.75 * V * V;
    Fw[0] -= U[0] * down;
    Fw[1] -= U[1] * down + SPEC.mass * g;
    Fw[2] -= U[2] * down;
    // 稳定辅助：轻微抑制过大的横摆
    if (V > 5 && grounded > 1) {
      const over = clamp(Math.abs(this.beta) - 0.16, 0, 0.8);
      Tb[1] -= As.stab * (w[1] * 1500 * (0.35 + 3.2 * over) + Math.sign(this.beta) * over * 5200 * smooth(5, 14, V) * -1 * -1);
    }

    // ---- 车身触地 ----
    for (const c of BODY) {
      const r = this.rot(c);
      const x = p[0] + r[0];
      const y = p[1] + r[1];
      const z = p[2] + r[2];
      const go = (this._g2 ||= {});
      const yg = this.stage.ground(x, z, this.s, go).y;
      const pen = yg - y;
      if (pen <= 0) continue;
      const vx = v[0] + wW[1] * r[2] - wW[2] * r[1];
      const vy = v[1] + wW[2] * r[0] - wW[0] * r[2];
      const vz = v[2] + wW[0] * r[1] - wW[1] * r[0];
      const N = clamp(pen * 90000 - vy * 5200, 0, 42000);
      const vh = Math.hypot(vx, vz) + 0.3;
      const f = [(-vx / vh) * N * 0.45, N, (-vz / vh) * N * 0.45];
      Fw[0] += f[0];
      Fw[1] += f[1];
      Fw[2] += f[2];
      const b = this.inv([r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]]);
      Tb[0] += b[0];
      Tb[1] += b[1];
      Tb[2] += b[2];
      if (N > 9000 && this.time - (this._scr || 0) > 0.25) {
        this._scr = this.time;
        this.events.push({ t: 'scrape', k: clamp(N / 30000) });
      }
    }

    // ---- 积分 ----
    const m = SPEC.mass;
    const ax = Fw[0] / m;
    const ay = Fw[1] / m;
    const az = Fw[2] / m;
    v[0] += ax * h;
    v[1] += ay * h;
    v[2] += az * h;
    p[0] += v[0] * h;
    p[1] += v[1] * h;
    p[2] += v[2] * h;
    const I = SPEC.I;
    w[0] += ((Tb[0] - (I[2] - I[1]) * w[1] * w[2]) / I[0]) * h;
    w[1] += ((Tb[1] - (I[0] - I[2]) * w[2] * w[0]) / I[1]) * h;
    w[2] += ((Tb[2] - (I[1] - I[0]) * w[0] * w[1]) / I[2]) * h;
    const damp = Math.exp(-h * 0.25);
    w[0] *= damp;
    w[1] *= damp;
    w[2] *= damp;
    const q = this.q;
    const hx = w[0] * h * 0.5;
    const hy = w[1] * h * 0.5;
    const hz = w[2] * h * 0.5;
    const nq = [
      q[0] + q[3] * hx + q[1] * hz - q[2] * hy,
      q[1] + q[3] * hy + q[2] * hx - q[0] * hz,
      q[2] + q[3] * hz + q[0] * hy - q[1] * hx,
      q[3] - q[0] * hx - q[1] * hy - q[2] * hz,
    ];
    const L = Math.hypot(...nq);
    this.q = nq.map((c) => c / L);

    const kf = 1 - Math.exp(-h * 14);
    this.gLat += ((ax * Rt[0] + ay * Rt[1] + az * Rt[2]) / g - this.gLat) * kf;
    this.gLong += ((ax * F[0] + ay * F[1] + az * F[2]) / g - this.gLong) * kf;
    const gv = (ay + g) / g;
    if (gv > 2.6 && this.gVert < 2.2) this.events.push({ t: 'land', k: clamp((gv - 2) / 4) });
    this.gVert += (gv - this.gVert) * (1 - Math.exp(-h * 40));

    const pr = this.stage.project(p[0], p[2], this.s);
    this.s = pr.s;
    this.d = pr.d;
    this.rolled = U[1] < 0.45 ? this.rolled + h : 0;

    // ---- 自动换挡 ----
    if (As.auto && this.shiftT <= 0 && this.gear > 0 && !this.hold && this.air < 0.05) {
      const now = this.time;
      const up = lerp(5200, 6900, clamp(In.throttle));
      const spinning = slipMax > 2.2;
      if (rpmW > up && this.gear < SPEC.ratios.length && now - (this._st || 0) > 0.38 && !(spinning && V < this.gear * 7)) {
        this._st = now;
        this.shift(1);
      } else if (this.gear > 1 && now - (this._st || 0) > 0.3) {
        const lower = Math.abs(vf / SPEC.R) * SPEC.ratios[this.gear - 2] * 9.5493;
        if (lower < lerp(3700, 5200, Math.max(In.throttle, In.brake))) {
          this._st = now;
          this.shift(-1);
        }
      }
    }
  }

  // 与树、桩等圆柱体碰撞：车身视为水平矩形
  collide(solids) {
    const F = this.rot([0, 0, -1]);
    const Rt = this.rot([1, 0, 0]);
    const fx = F[0];
    const fz = F[2];
    const rx = Rt[0];
    const rz = Rt[2];
    for (const o of solids) {
      const dx = o.x - this.p[0];
      const dz = o.z - this.p[2];
      if (dx * dx + dz * dz > 9) continue;
      const lf = dx * fx + dz * fz;
      const lr = dx * rx + dz * rz;
      const cx = clamp(lr, -0.9, 0.9);
      const cy = clamp(lf, -1.95, 2.1);
      let ex = lr - cx;
      let ey = lf - cy;
      let e = Math.hypot(ex, ey);
      if (e > o.r) continue;
      if (e < 1e-4) {
        // 圆心在车内：从最近边推出
        const px = 0.9 - Math.abs(lr);
        const py = lf > 0 ? 2.1 - lf : 1.95 + lf;
        if (px < py) {
          ex = Math.sign(lr) || 1;
          ey = 0;
        } else {
          ex = 0;
          ey = Math.sign(lf) || 1;
        }
        e = -Math.min(px, py);
      } else {
        ex /= e;
        ey /= e;
      }
      const nx = rx * ex + fx * ey; // 由车指向障碍物
      const nz = rz * ex + fz * ey;
      const rX = rx * cx + fx * cy;
      const rZ = rz * cx + fz * cy;
      const wy = this.w[1];
      const vx = this.v[0] + wy * rZ;
      const vz = this.v[2] - wy * rX;
      const vn = vx * nx + vz * nz;
      if (o.soft) {
        // 小树、标桩：撞倒，只损失少量速度
        if (!o.down) {
          o.down = true;
          this.events.push({ t: 'hit', k: 0.25, soft: true, o });
          this.v[0] *= 0.965;
          this.v[2] *= 0.965;
        }
        continue;
      }
      const pen = o.r - e;
      this.p[0] -= nx * pen;
      this.p[2] -= nz * pen;
      if (vn <= 0) continue;
      const rn = rZ * nx - rX * nz;
      const im = 1 / SPEC.mass + (rn * rn) / SPEC.I[1];
      const J = (1.18 * vn) / im;
      const txx = vx - vn * nx;
      const tzz = vz - vn * nz;
      const tv = Math.hypot(txx, tzz) + 1e-6;
      const Jt = Math.min(0.35 * J, (tv / im) * 0.8);
      const Jx = -J * nx - (Jt * txx) / tv;
      const Jz = -J * nz - (Jt * tzz) / tv;
      this.v[0] += Jx / SPEC.mass;
      this.v[2] += Jz / SPEC.mass;
      this.w[1] += (rZ * Jx - rX * Jz) / SPEC.I[1];
      this.w[2] += clamp((ex * vn) * 0.05, -0.8, 0.8);
      this.w[0] += clamp((ey * vn) * -0.03, -0.6, 0.6);
      const k = clamp(vn / 14);
      this.damage = Math.min(1, this.damage + k * 0.3);
      if (vn > 0.8) this.events.push({ t: 'hit', k, x: ex, y: ey, o });
    }
  }
}

export const steerLimit = (V, reach = 0.1) => Math.min(SPEC.maxSteer, reach + (SPEC.wheelBase * 7.4) / Math.max(V * V, 12));

const BODY = [
  [-0.8, -0.3, -2.0], [0.8, -0.3, -2.0], [-0.8, -0.3, 1.85], [0.8, -0.3, 1.85], [0, -0.34, 0],
  [-0.62, 0.86, -0.3], [0.62, 0.86, -0.3], [-0.62, 0.86, 0.9], [0.62, 0.86, 0.9],
  [-0.9, 0.2, -1.2], [0.9, 0.2, -1.2], [-0.9, 0.2, 1.2], [0.9, 0.2, 1.2],
];

// ---------------------------------------------------------------- 自动驾驶（演示画面与测试用）
export class Autopilot {
  constructor(stage, { pace = 0.86 } = {}) {
    this.stage = stage;
    const n = stage.n;
    // 行车线：弯中靠内，出入弯靠外，再平滑
    const off = new Float64Array(n);
    for (let i = 0; i < n; i++) off[i] = clamp(stage.kSmooth[i] * 42, -1, 1) * (stage.half[i] - 1.25);
    const line = new Float64Array(n);
    const R = 11;
    for (let i = 0; i < n; i++) {
      let s = 0;
      let c = 0;
      for (let j = -R; j <= R; j++) {
        const q = i + j;
        if (q < 0 || q >= n) continue;
        s += off[q];
        c++;
      }
      line[i] = s / c;
    }
    this.line = line;
    const V = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const gv = stage.gravel[i];
      const mu = lerp(0.93, 0.74, gv) * pace;
      const k = Math.abs(stage.kSmooth[i]) + 1e-4;
      let v = Math.sqrt((mu * g) / k);
      const y2 = i > 6 && i < n - 6 ? stage.py[i + 6] - 2 * stage.py[i] + stage.py[i - 6] : 0;
      if (y2 < -0.18) v = Math.min(v, Math.sqrt((9.0 * 36) / -y2));
      V[i] = Math.min(v, 46);
    }
    for (let i = n - 2; i >= 0; i--) V[i] = Math.min(V[i], Math.sqrt(V[i + 1] ** 2 + 2 * 5.4 * pace));
    this.V = V;
    this.out = { throttle: 0, brake: 0, steer: 0, hand: 0 };
  }

  drive(car) {
    const st = this.stage;
    const V = Math.max(car.speed, 0);
    const look = 4.5 + V * 0.42;
    const s = Math.min(car.s + look, st.n - 2);
    const f = st.frame(s, (this._f ||= {}));
    const L = lerp(this.line[Math.floor(s)], this.line[Math.min(st.n - 1, Math.floor(s) + 1)], s % 1);
    const dx = f.x + f.rx * L - car.p[0];
    const dz = f.z + f.rz * L - car.p[2];
    const l = car.inv([dx, 0, dz]);
    const ang = Math.atan2(l[0], -l[2]);
    const want = Math.atan2(2 * SPEC.wheelBase * Math.sin(ang), Math.hypot(l[0], l[2])) + ang * 0.25;
    const lim = steerLimit(V, car.assist.reach);
    const o = this.out;
    o.steer = clamp((want - car.laneBias()) / lim, -1, 1);
    const vt = this.V[Math.min(st.n - 1, Math.floor(car.s + 2 + V * 0.12))];
    const e = vt - V;
    o.throttle = clamp(e * 0.45 + 0.12) * (1 - 0.55 * clamp(Math.abs(car.beta) * 2.2 - 0.25));
    o.brake = clamp(-e * 0.3 - 0.12);
    if (o.brake > 0.05) o.throttle = 0;
    o.hand = 0;
    return o;
  }
}
