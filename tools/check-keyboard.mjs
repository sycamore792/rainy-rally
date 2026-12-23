// 用“真人键盘”跑全程：按键只有开/关，并带反应延迟，检验操控容错
import { Car, Autopilot } from '../src/car.js';
import { clamp } from '../src/util.js';

const step = (v, tg, up, dn, dt) => {
  const r = Math.abs(tg) > Math.abs(v) && Math.sign(tg) === Math.sign(v || tg) ? up : dn;
  return v + clamp(tg - v, -r * dt, r * dt);
};

export function keyboardRun(st, { pace, delay, dead, look, assist }) {
  const car = new Car(st);
  Object.assign(car.assist, assist);
  const ap = new Autopilot(st, { pace });
  for (let i = 0; i < 60; i++) car.step(1 / 60);
  car.hold = false;
  const dt = 1 / 60;
  const q = [];
  let steer = 0;
  let thr = 0;
  let brk = 0;
  let still = 0;
  let was = false;
  const r = { t: 0, offs: 0, off: 0, beta: 0, resets: 0 };
  while (car.s < st.finishS && r.t < 600) {
    const V = Math.max(car.speed, 3);
    const s1 = Math.min(car.s + V * look, st.n - 3);
    const f = st.frame(s1);
    const px = car.p[0] + car.v[0] * look;
    const pz = car.p[2] + car.v[2] * look;
    const e = -((px - f.x) * f.rx + (pz - f.z) * f.rz - ap.line[Math.floor(s1)]);
    const vt = ap.V[Math.min(st.n - 1, Math.floor(car.s + 3 + V * 0.35))];
    q.push([e, vt - car.speed]);
    const [err, dv] = q.length > delay * 60 ? q.shift() : [0, 5];
    const key = err > dead ? 1 : err < -dead ? -1 : 0;
    steer = step(steer, key, 3.4 - clamp(Math.abs(car.speed) / 36) * 1.3, 6.5, dt);
    thr = step(thr, dv > 0.5 ? 1 : 0, 5.5, 9, dt);
    brk = step(brk, dv < -2.2 ? 1 : 0, 4.6, 10, dt);
    Object.assign(car.input, { throttle: thr, brake: brk, steer, hand: 0 });
    car.step(dt);
    car.events.length = 0;
    r.t += dt;
    const o = Math.abs(car.d) > st.half[Math.floor(car.s)] + 0.9;
    if (o) r.off += dt;
    if (o && !was) r.offs++;
    was = o;
    r.beta = Math.max(r.beta, Math.abs(car.beta));
    still = Math.abs(car.speed) < 0.7 ? still + dt : 0;
    if (car.rolled > 1.5 || still > 2.5 || Math.abs(car.d) > 14) {
      car.reset(car.s);
      car.hold = false;
      r.t += 5;
      steer = 0;
      still = 0;
      r.resets++;
    }
  }
  return r;
}
