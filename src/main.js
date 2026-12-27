// 疾雨拉力赛：入口、主循环与比赛流程
import * as THREE from 'three';
import { clamp, lerp, smooth, soft, Noise, fmtTime } from './util.js';
import { World } from './world.js';
import { Exterior } from './pipeline.js';
import { Cabin } from './cabin.js';
import { Windshield } from './glass.js';
import { Compositor, RainStreaks } from './compose.js';
import { Car, Autopilot, ASSIST } from './car.js';
import { CoDriver } from './codriver.js';
import { Sound } from './audio.js';
import { Input } from './input.js';
import { Look } from './look.js';
import { noteText } from './stage.js';
import { UI } from './ui.js';
import { G } from './glsl.js';
import { t as tr, lang, setLang, onLang } from './i18n.js';

const query = new URLSearchParams(location.search);
const DEV = query.has('dev');
const STORE = DEV ? 'rainy-rally-dev' : 'rainy-rally-v1'; // 测试模式不碰玩家纪录
const SPLITS = [0.25, 0.5, 0.75, 1];
const PENALTY = 5;

const WEATHER = {
  light: { rain: 0.38, fog: 0.0033, col: [0.5, 0.54, 0.54], sky: [1.02, 1.07, 1.12] },
  heavy: { rain: 0.88, fog: 0.0034, col: [0.385, 0.415, 0.408], sky: [0.9, 0.95, 1.0] },
  fog: { rain: 0.2, fog: 0.0092, col: [0.56, 0.585, 0.58], sky: [0.9, 0.94, 0.97] },
};

// 机位：位置（车体坐标，米）、偏航/俯仰（度）、水平视角
const CAMS = {
  shoulder: { p: [0.1, 1.252, 0.57], yaw: 9.6, pitch: -8.6, hf: 70, cabin: true },
  driver: { p: [-0.36, 1.25, 0.13], yaw: -1.5, pitch: -9.2, hf: 80, cabin: true },
  nose: { p: [0.0, 0.86, -1.95], yaw: 0, pitch: -3.2, hf: 80, cabin: false },
};

// 画质档：主画面与车外画面的像素预算（百万像素）
const LEVELS = [[3.2, 2.0], [2.4, 1.6], [1.9, 1.3], [1.5, 1.05], [1.2, 0.85], [0.95, 0.66], [0.72, 0.5], [0.52, 0.36]];

const load = () => {
  try {
    return JSON.parse(localStorage.getItem(STORE)) || {};
  } catch {
    return {};
  }
};
const save = (o) => {
  try {
    localStorage.setItem(STORE, JSON.stringify(o));
  } catch {
    /* 无法存储时只影响记录保存 */
  }
};

class Game {
  constructor() {
    const s = load();
    this.best = s.best || {};
    this.set = { weather: 'heavy', camera: 'shoulder', gearbox: 'auto', assist: 'std', quality: 'auto', voice: 'on', volume: 0.8, ...(s.set || {}), lang: lang() };
    this.state = 'boot';
    this.noise = new Noise(77);
    this.sound = new Sound();
    this.ui = new UI(this.set, (a, d) => this.action(a, d));
    this.input = new Input((a) => this.action(a));
    // 第一人称转头。手动转头后画面各处都可能露出来，不再裁掉仪表台后面的部分
    this.look = new Look(document.getElementById('view'), () => this.set.camera === 'driver' && this.state !== 'pause', () => {
      this.lookTip = true;
      this.lens();
    });
    this.ui.bindTouch(this.input.touch);
    this.time = 0;
    this.shake = { t: 0, hit: 0 };
    this.arm = { t: 9, target: 0, hb: 0 };
    this.level = 2;
    this.ft = [];
  }

  async init() {
    const canvas = document.getElementById('view');
    let r;
    try {
      r = this.r = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, powerPreference: 'high-performance', preserveDrawingBuffer: DEV });
    } catch {
      this.ui.fail(tr('fail.webgl'));
      return;
    }
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.dead = true;
      this.sound.muted = true;
      this.ui.fail(tr('fail.lost'));
    });
    r.outputColorSpace = THREE.LinearSRGBColorSpace;
    r.toneMapping = THREE.NoToneMapping;
    r.autoClear = false;
    r.info.autoReset = false;
    const tick = () => new Promise((f) => setTimeout(f, 0));
    const low = this.set.quality === 'low';
    const w = (this.world = await World.create(r, { seed: 7, quality: low ? 'low' : 'high' }, (p, k) => this.ui.boot(p, tr(k))));
    this.stage = w.stage;
    this.ui.boot(0.74, tr('boot.cabin'));
    await tick();
    // 领航员的本子上写着本赛段开头的真实路书
    this.cabin = new Cabin(r, () => this.stage.notes.slice(0, 24).map((n) => noteText(n) + (n.gap >= 40 ? `  ${Math.round(n.gap / 10) * 10}` : '')));
    this.glass = new Windshield(r, this.cabin);
    this.ui.boot(0.86, tr('boot.sound'));
    await tick();
    this.sound.prepare();
    this.ext = new Exterior(r);
    this.comp = new Compositor(r);
    this.streaks = new RainStreaks();
    this.car = new Car(this.stage);
    this.pilot = new Autopilot(this.stage, { pace: 0.7 });
    this.co = new CoDriver(this.stage);
    this.ui.stage(tr('stage', this.stage.length));
    onLang(() => {
      this.ui.stage(tr('stage', this.stage.length));
      if (this.ui.cur === 'menu') this.ui.menu(this.menuInfo());
    });
    this.applySettings();
    this.resize();
    addEventListener('resize', () => this.resize());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && this.state === 'run') this.action('pause');
    });
    this.ui.boot(0.94, tr('boot.warm'));
    await tick();
    this.toMenu(true);
    // 预热：编译着色器并让时域画面稳定
    for (let i = 0; i < 6; i++) {
      this.tick(1 / 60);
      await tick();
    }
    this.ui.boot(1, tr('boot.ready'));
    this.ui.menu(this.menuInfo());
    if (!DEV || query.get('run')) this.loop();
  }

  menuInfo() {
    const b = this.best[this.bestKey()];
    return tr('info', this.stage.length, this.set.weather, b && fmtTime(b.time), fmtTime(this.medals()[2][1]));
  }

  medals() {
    // 参照自动驾驶稳态成绩（约 3:26）划定
    return [['gold', 212], ['silver', 228], ['bronze', 252]];
  }

  bestKey() {
    return `${this.stage.seed}-${this.set.weather}`;
  }

  applySettings(k) {
    const s = this.set;
    const W = WEATHER[s.weather];
    this.rain = W.rain;
    G.uRain.value = W.rain;
    G.uFogD.value = W.fog;
    G.uFogCol.value.set(...W.col);
    G.uSky.value.set(...W.sky);
    this.car.assist = { ...(ASSIST[s.assist] || ASSIST.std), auto: s.gearbox === 'auto' };
    this.sound.volume = s.volume;
    this.sound.voiceOn = s.voice === 'on';
    if (k === 'quality' || !k) {
      this.level = { auto: 2, high: 0, mid: 3, low: 6 }[s.quality];
      this.floor = 0;
      this.good = 0;
      this.ft.length = 0;
      this.resize();
    }
    this.setCamera(s.camera);
    if (k === 'lang') setLang(s.lang);
    save({ best: this.best, set: s });
  }

  setCamera(c) {
    this.set.camera = c;
    this.cam = CAMS[c];
    this.cabin.setView(c);
    this.look?.reset();
    document.getElementById('view').style.cursor = c === 'driver' ? 'grab' : '';
    if (this.ext) this.ext.reset = true;
    this.lens();
  }

  // 第一人称：头绕颈部转动，眼睛在前上方
  eye(yaw, pitch, out) {
    const { p } = this.cam;
    e0.set((this.cam.pitch * Math.PI) / 180 + pitch, (this.cam.yaw * Math.PI) / 180 + yaw, 0, 'YXZ');
    out.set(0, 0.085, -0.095).applyEuler(e0);
    e0.set((this.cam.pitch * Math.PI) / 180, (this.cam.yaw * Math.PI) / 180, 0, 'YXZ');
    return out.sub(v1.set(0, 0.085, -0.095).applyEuler(e0)).add(v1.set(...p));
  }

  // 视线建议：看向前方约一秒半处、偏弯心一侧的路面；侧滑时看车身实际前进的方向
  gaze() {
    const { car, stage } = this;
    const v = Math.abs(car.speed);
    const s = clamp(car.s + clamp(v * 1.6, 13, 58), 0, stage.n - 2);
    const f = stage.frame(s);
    const i = Math.floor(s);
    const off = clamp(stage.kSmooth[i] * 45, -1, 1) * stage.half[i] * 0.6;
    const e = M.elements;
    const dx = f.x + f.rx * off - car.p[0];
    const dz = f.z + f.rz * off - car.p[2];
    const fx = -e[8];
    const fz = -e[10];
    const road = Math.atan2(fz * dx - fx * dz, fx * dx + fz * dz); // 左为正
    return soft((road * 0.8 - car.beta * 0.2) * smooth(3, 11, car.speed), 0.3, 0.46);
  }

  resize() {
    if (!this.comp) return;
    const w = Math.max(2, innerWidth);
    const h = Math.max(2, innerHeight);
    const [mp, xp] = LEVELS[this.level];
    const dpr = Math.min(devicePixelRatio || 1, Math.sqrt((mp * 1e6) / (w * h)), 2);
    this.W = Math.max(2, Math.round(w * dpr));
    this.H = Math.max(2, Math.round(h * dpr));
    this.r.setPixelRatio(1);
    this.r.setSize(this.W, this.H, false);
    this.comp.size(this.W, this.H);
    const x = Math.min(Math.sqrt((xp * 1e6) / (w * h)), dpr * 1.05);
    this.ext.size(w * x, h * x);
    this.lens();
  }

  // 由机位推算视角，以及画面下沿被仪表台挡住的比例
  lens() {
    const cam = this.cam;
    if (!cam || !this.ext) return;
    const fit = innerWidth / innerHeight;
    const v = (2 * Math.atan(Math.tan((cam.hf * Math.PI) / 360) / fit) * 180) / Math.PI;
    this.vf = clamp(v, 34, 62);
    this.hf = (2 * Math.atan(Math.tan((this.vf * Math.PI) / 360) * fit) * 180) / Math.PI;
    let k = 0;
    const own = this.set.camera === 'driver';
    // 仪表台挡住的部分不必渲染。第一人称会自动看弯，取各方向的最小值；手动转头后不再裁切
    const low = (yaw) => {
      const inv = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler((cam.pitch * Math.PI) / 180, (cam.yaw * Math.PI) / 180 + yaw, 0, 'YXZ')).setPosition(own ? this.eye(yaw, 0, v0) : v0.set(...cam.p)).invert();
      const ty = Math.tan((this.vf * Math.PI) / 360);
      let lo = 1;
      const see = (x, y, z) => {
        const q = new THREE.Vector3(x, y, z).applyMatrix4(inv);
        if (q.z > -0.05 || Math.abs(q.x / -q.z / (ty * fit)) > 1.12) return;
        lo = Math.min(lo, q.y / -q.z / ty);
      };
      for (let i = 0; i <= 12; i++) {
        see(-0.7 + (1.4 * i) / 12, 0.905, -1.0 - 0.07 * (1 - (i / 6 - 1) ** 2));
        for (const sd of [-0.76, 0.76]) see(sd, 0.925, -0.82 + (1.2 * i) / 12);
      }
      return clamp((lo + 1) / 2 - 0.055, 0, 0.5); // 留出抖动与畸变余量
    };
    if (cam.cabin && !(own && this.look?.used)) k = own ? Math.min(...[-0.48, -0.3, -0.12, 0.12, 0.3, 0.48].map(low)) : low(0);
    this.ext.clip(k);
  }

  // ---------------------------------------------------------------- 流程
  action(a, d) {
    const st = this.state;
    if (a === 'setting') return this.applySettings(d);
    if (a === 'lang') {
      this.set.lang = lang() === 'en' ? 'zh' : 'en';
      this.applySettings('lang');
    } else if (a === 'mute') {
      this.sound.muted = !this.sound.muted;
      if (this.sound.muted) this.sound.hush();
      this.ui.hint(tr(this.sound.muted ? 'hint.muted' : 'hint.sound'), 1200);
    } else if (a === 'camera' && (st === 'run' || st === 'count' || st === 'menu')) {
      const k = Object.keys(CAMS);
      this.setCamera(k[(k.indexOf(this.set.camera) + 1) % k.length]);
      save({ best: this.best, set: this.set });
    } else if (a === 'hud') document.documentElement.toggleAttribute('data-nohud');
    else if (a === 'start') this.startRace();
    else if (a === 'confirm' && ((st === 'menu' && this.ui.cur === 'menu') || (this.ui.cur === 'result' && this.doneT > 3.4))) this.startRace();
    else if (a === 'menu') this.toMenu();
    else if (a === 'closeSet') this.ui.menu(this.menuInfo());
    else if (a === 'pause') {
      if (st === 'run' || st === 'count') {
        this.prevState = st;
        this.state = 'pause';
        this.sound.hush();
        this.ui.panel('pause');
      } else if (st === 'pause') this.action('resume');
      else if (this.ui.cur === 'set') this.ui.menu(this.menuInfo());
    } else if (a === 'resume' && st === 'pause') {
      this.state = this.prevState;
      this.ui.screen('run');
      this.input.k = {};
    } else if (a === 'reset' && st === 'run') this.recover();
    else if (a === 'gearUp' && !this.car.assist.auto) this.car.shift(1);
    else if (a === 'gearDown' && !this.car.assist.auto) this.car.shift(-1);
    return undefined;
  }

  toMenu(first) {
    const go = () => {
      this.state = 'menu';
      this.car.reset(this.stage.startS + 90 + 0.01);
      this.car.hold = false;
      this.car.damage = 0;
      this.ext.reset = true;
      this.comp.reset = true;
      this.sound.hush();
      if (!first) this.ui.menu(this.menuInfo());
      this.ui.count('');
      this.ui.fade(false);
    };
    if (first) go();
    else {
      this.ui.fade(true);
      setTimeout(go, 240);
    }
  }

  startRace() {
    if (this._starting) return;
    this._starting = true;
    this.sound.start();
    this.ui.fade(true);
    setTimeout(() => {
      this._starting = false;
      const s0 = this.stage.startS - 2.3;
      this.car.reset(s0);
      this.car.damage = 0;
      for (const c of this.world.flora.chunks) for (const o of c.solids) o.down = false;
      this.world.props?.reset();
      this.glass.crack(0, 0, 0);
      this.co.reset(s0);
      this.state = 'count';
      this.t0 = 3.6;
      this.said = 9;
      this.time = 0;
      this.penalty = 0;
      this.splits = [];
      this.stuck = 0;
      this.rev = 0;
      this.input.k = {};
      this.ext.reset = true;
      this.comp.reset = true;
      this.ui.screen('run');
      this.ui.fade(false);
      if (!this.hinted) {
        this.hinted = true;
        this.ui.hint(matchMedia('(pointer: coarse)').matches ? tr('hint.touch') : tr('hint.keys', this.set.gearbox === 'manual'), 6500);
      }
    }, 260);
  }

  recover() {
    if (this._rec) return;
    this._rec = true;
    this.ui.fade(true);
    setTimeout(() => {
      const s = clamp(this.car.s - 4, this.stage.startS, this.stage.finishS - 5);
      const dmg = this.car.damage;
      this.car.reset(s);
      this.car.damage = dmg;
      this.car.hold = false;
      this.co.reset(s);
      this.penalty += PENALTY;
      this.ext.reset = true;
      this.ui.fade(false);
      this.ui.hint(tr('hint.reset', PENALTY), 2200);
      this._rec = false;
    }, 240);
  }

  finish() {
    this.state = 'done';
    this.doneT = 0;
    const t = this.time + this.penalty;
    const key = this.bestKey();
    const old = this.best[key];
    const rec = !old || t < old.time;
    const md = this.medals().find(([, m]) => t <= m);
    const names = SPLITS.map((k) => (k < 1 ? tr('splitAt', this.stage.length * k) : tr('finish')));
    this.result = {
      time: t,
      title: tr(rec && old ? 'record' : 'complete'),
      line: tr('verdict', md?.[0], (t - this.medals()[2][1]).toFixed(1), this.penalty),
      splits: this.splits.map((x, i) => ({ name: names[i], t: x, d: old ? x - old.splits[i] : null })),
    };
    if (rec) {
      this.best[key] = { time: t, splits: this.splits.slice() };
      save({ best: this.best, set: this.set });
    }
    this.sound.say(tr(rec && old ? 'say.record' : 'say.finish'), { rate: 1.2, urgent: true });
  }

  // ---------------------------------------------------------------- 每帧
  loop() {
    let prev = performance.now();
    let sd = 1 / 60;
    const f = (now) => {
      requestAnimationFrame(f);
      const raw = (now - prev) / 1000;
      if (raw < 1 / 82 || this.dead) return; // 高刷新率屏幕上限约 80 帧
      prev = now;
      const dt = clamp(raw, 1 / 240, 0.05);
      sd += (dt - sd) * 0.25;
      this.adapt(raw);
      this.tick(Math.abs(dt - sd) < 0.006 ? sd : dt);
    };
    requestAnimationFrame(f);
  }

  // 自动画质：帧时间持续偏高就降一档，长期富余再升一档
  adapt(raw) {
    if (this.set.quality !== 'auto' || raw > 0.2 || document.hidden) return;
    this.ft.push(raw);
    if (this.ft.length < 50) return;
    const a = [...this.ft].sort((x, y) => x - y)[34];
    this.ft.length = 0;
    if (a > 1 / 51 && this.level < LEVELS.length - 1) {
      this.level++;
      this.floor = this.level; // 升档失败过的档位不再尝试
      this.good = 0;
      this.resize();
    } else if (a < 1 / 57) {
      this.good++;
      if (this.good > 8 && this.level > Math.max(1, this.floor)) {
        this.level--;
        this.good = 0;
        this.resize();
      }
    } else this.good = 0;
  }

  tick(dt) {
    const { car, state } = this;
    const run = state !== 'pause';
    if (run) this.simulate(dt);
    else if (!document.hidden) this.input.poll(true);
    this.present(run && this.state !== 'pause' ? dt : 0, dt);
    if (car.events.length) car.events.length = 0;
  }

  simulate(dt) {
    const { car, stage, state, input } = this;
    let c;
    if (state === 'run' || state === 'count') {
      c = input.update(dt, Math.abs(car.speed));
      if (this.state === 'pause') return; // 手柄刚按下暂停，不能再推进倒计时或物理
      // 自动挡：停稳后继续踩刹车即倒车
      if (car.assist.auto) {
        const v = car.speed;
        if (car.gear > 0 && c.brake > 0.5 && v < 0.6 && state === 'run') {
          this.revT = (this.revT || 0) + dt;
          if (this.revT > 0.3) car.shift(-car.gear);
        } else this.revT = 0;
        if (car.gear < 0) {
          if (c.throttle > 0.3 && v > -0.8) car.shift(1);
          else c = { ...c, throttle: c.brake * clamp((v + 8.5) / 2), brake: c.throttle }; // 倒车限速约 30 km/h
        }
      }
      // 新手档：弯前自动控速
      if (car.assist.brake && state === 'run' && car.gear > 0) {
        const v = car.speed;
        const over = v - this.pilot.V[Math.min(stage.n - 1, Math.floor(car.s + 3 + v * 0.32))] * 1.03;
        if (over > 0) c = { ...c, throttle: c.throttle * clamp(1 - over * 0.5), brake: Math.max(c.brake, clamp(over * 0.22, 0, 0.75)) };
      }
    } else {
      c = this.pilot.drive(car);
      if (state === 'done') {
        const v = car.speed;
        c = { ...c, throttle: 0, brake: v > 9 ? 0.42 : v > 1.5 ? 0.25 : 0.6 };
      }
    }
    Object.assign(car.input, { throttle: c.throttle, brake: c.brake, steer: c.steer, hand: c.hand });
    if (state === 'count') {
      this.t0 -= dt;
      const n = Math.ceil(this.t0 - 0.6);
      if (n !== this.said && n <= 3) {
        this.said = n;
        if (n > 0) {
          this.ui.count(String(n));
          this.sound.shot('beep', 0.32, 0.8);
          this.sound.say(tr('countdown', n), { rate: 1.3 });
        }
      }
      if (this.t0 <= 0.6) {
        this.state = 'run';
        car.hold = false;
        this.ui.count(tr('goBig'));
        this.sound.shot('beep', 0.4, 1.25);
        this.sound.say(tr('countdown', 0), { rate: 1.2, urgent: true });
        setTimeout(() => this.ui.count(''), 900);
      }
    }
    car.step(dt);
    const near = [];
    const ci = Math.floor(car.s / 32);
    for (let k = -1; k <= 1; k++) {
      const ch = this.world.flora.chunks[ci + k];
      if (ch) for (const o of ch.solids) if ((o.x - car.p[0]) ** 2 + (o.z - car.p[2]) ** 2 < 16) near.push(o);
    }
    if (this.world.props) this.world.props.near(car, near);
    if (near.length) car.collide(near);

    if (state === 'run') {
      this.time += dt;
      const p = (car.s - stage.startS) / stage.length;
      while (this.splits.length < 4 && p >= SPLITS[this.splits.length]) {
        const i = this.splits.length;
        const t = this.time + this.penalty;
        this.splits.push(t);
        const ref = this.best[this.bestKey()]?.splits[i] ?? this.medals()[1][1] * SPLITS[i];
        if (i < 3) this.ui.delta(t - ref);
      }
      if (p >= 1) this.finish();
      const say = this.co.update(car.s, Math.max(car.speed, 0), dt);
      if (say) this.sound.say(say);
      // 被困提示
      const lost = Math.abs(car.d) > stage.half[Math.floor(car.s)] + 7 || (Math.abs(car.speed) < 1 && c.throttle > 0.6 && this.time > 4);
      this.stuck = lost ? this.stuck + dt : 0;
      if (this.stuck > 2.2) {
        this.stuck = -6;
        this.ui.hint(tr('hint.stuck'), 3500);
      }
      if (car.rolled > 1.6) this.recover();
    } else if (state === 'done') {
      this.doneT += dt;
      if (this.doneT > 2.6 && this.ui.cur !== 'result') this.ui.panel('result', this.result);
    } else if (state === 'menu' && (car.s > stage.finishS + 60 || car.rolled > 1 || Math.abs(car.d) > 14)) {
      this.toMenu(true);
    }
    this.react(dt);
  }

  // 车辆事件 → 声音、震动、车手动作
  react(dt) {
    const { car, sound, shake, arm } = this;
    const live = this.state !== 'menu';
    for (const e of car.events) {
      if (e.t === 'shift') {
        // 方向盘正在大幅转动时改用拨片，右手不离盘
        const w = this.cabin.state;
        if (Math.abs(w.steer) < 0.6 && Math.abs(w.steerV) < 2.4 && arm.t > 0.7) {
          arm.t = 0;
          arm.target = 0;
        }
        if (live) sound.shot('shift', 0.42, 0.95 + Math.random() * 0.12);
        shake.hit = Math.max(shake.hit, 0.12);
      } else if (e.t === 'land') {
        if (live) sound.shot('bump', 0.35 + 0.6 * e.k, 0.9 + Math.random() * 0.2);
        shake.hit = Math.max(shake.hit, 0.3 + 0.7 * e.k);
      } else if (e.t === 'scrape') {
        if (live) sound.shot('bump', 0.7 * e.k + 0.2, 1.3);
        shake.hit = Math.max(shake.hit, 0.35);
      } else if (e.t === 'hit') {
        if (live) sound.shot(e.soft ? 'snap' : 'crash', e.soft ? 0.7 : 0.35 + 0.65 * e.k, 0.9 + Math.random() * 0.2);
        shake.hit = Math.max(shake.hit, e.soft ? 0.3 : 0.5 + e.k);
        if (e.o) this.world.props?.knock(e.o, car);
        if (!e.soft && e.k > 0.42 && this.state === 'run') this.glass.crack(clamp((e.x || 0) * 0.45 + (Math.random() - 0.5) * 0.3, -0.5, 0.5), 0.12 + Math.random() * 0.3, e.k);
      }
    }
    shake.hit *= Math.exp(-dt * 5.5);
    // 右手：换挡约半秒往返；拉手刹时一直扶着
    arm.t += dt;
    if (car.input.hand > 0.3) {
      arm.hb = Math.min(1, arm.hb + dt * 4.8);
      arm.target = 1;
    } else arm.hb = Math.max(0, arm.hb - dt * 3.6);
    let reach = arm.hb;
    let pull = arm.hb;
    if (arm.hb < 0.02) {
      if (arm.target === 1 && arm.t < 0.5) arm.target = 0;
      const t = arm.t;
      reach = smooth(0, 0.21, t) * (1 - smooth(0.29, 0.56, t));
      pull = smooth(0.17, 0.23, t) * (1 - smooth(0.26, 0.34, t));
      if (arm.target === 1) reach = 0;
    }
    this.reach = reach;
    this.pull = pull;

    // 过水坑：泼上风挡
    const v = Math.abs(car.speed);
    this.wetT = (this.wetT || 0) - dt;
    if (v > 13 && this.wetT < 0 && car.air < 0.05) {
      const w = Math.max(this.world.puddle(car.s + 1.2, car.d - 0.79), this.world.puddle(car.s + 1.2, car.d + 0.79));
      if (w > 0.5) {
        const k = clamp((v - 11) / 22, 0.15, 1);
        this.wetT = 0.75;
        this.glass.splash(k * 0.9);
        if (live) sound.splash(k);
        shake.hit = Math.max(shake.hit, 0.15 * k);
      }
    }
  }

  present(dt, real) {
    const { car, cabin, glass, ext, comp, world, cam, shake } = this;
    G.uTime.value += dt;
    if (dt > 0) world.props.animate(dt);
    // 车体矩阵：物理质心 → 座舱坐标原点（地面、前轴后方）
    M.compose(v0.set(...car.p), q0.set(...car.q), one).multiply(T0);
    const v = Math.abs(car.speed);
    const w0 = car.wheels[0];
    const rough = car.wheels.reduce((a, w) => a + (w.contact && w.sf ? w.sf.rough : 0), 0) / 4;
    const t = G.uTime.value;
    const N = this.noise;
    // 摄像机固定在防滚架上：细碎抖动来自路面与发动机
    const vib = (0.00045 * smooth(800, 6500, car.rpm) + rough * 0.17 * clamp(v / 26)) * (1 + shake.hit * 2.2) + shake.hit * 0.0062;
    const n = (o, f) => N.n1(t * f + o);
    const { hf, vf } = this;
    const own = this.set.camera === 'driver';
    const { look } = this;
    if (own) cabin.mate.visible = look.yaw < 0.1; // 不往右看时领航员不在画面里
    look.pad = this.input.view;
    look.update(real, this.gaze());
    if (own && !this.lookTip && this.state === 'run' && this.time > 7) {
      this.lookTip = true;
      this.ui.hint(tr('hint.look', matchMedia('(pointer: coarse)').matches), 5200);
    }
    const at = own ? this.eye(look.yaw, look.pitch, v1b) : v1b.set(...cam.p);
    e0.set((cam.pitch * Math.PI) / 180 + (own ? look.pitch : 0) + vib * n(3, 23) + (own ? cabin.state.headZ * 0.35 : 0), (cam.yaw * Math.PI) / 180 + (own ? look.yaw : 0) + vib * 0.8 * n(9, 19), vib * 0.9 * n(17, 21) + (own ? cabin.state.headX * 0.22 : 0), 'YXZ');
    L.makeRotationFromEuler(e0);
    L.setPosition(at.x + vib * 0.35 * n(31, 27) + (own ? cabin.state.swayX : 0), at.y + vib * 0.5 * n(41, 29), at.z + (own ? cabin.state.swayZ : 0));
    P.multiplyMatrices(M, L);
    const e = P.elements;
    let fx = -e[8];
    let fz = -e[10];
    const l = Math.hypot(fx, fz) || 1;
    fx /= l;
    fz /= l;
    const view = { x: e[12], z: e[14], fx, fz };
    world.update(car.s, { ...view, tan: Math.tan((hf * Math.PI) / 360) * 1.08 }, { ...view, tan: 1.35 }, dt);
    const rain = this.rain;
    this.streaks.update(dt, v0.set(...car.v), rain);
    const aspect = this.W / this.H;
    ext.render(world, P, vf, aspect, dt, (c, U, dep) => this.streaks.draw(this.r, c, U.uNF, dep, ext.w, ext.h));

    const sw = 2.05 * Math.tanh((car.delta * 8.6) / 2.05);
    cabin.uniforms.tProbe.value = ext.probe;
    cabin.uniforms.uProbeVP.value.copy(ext.U.uProbeVP.value);
    cabin.uniforms.uCarR.value.setFromMatrix4(M);
    if (cam.cabin) {
      if (dt > 0) cabin.update({ steerWheel: sw, gLat: car.gLat, gLong: car.gLong, bounce: clamp((car.gVert - 1) * 0.02, -0.03, 0.03), lookYaw: look.a, reach: this.reach || 0, reachTarget: this.arm.target, pull: this.pull || 0 }, dt);
      cabin.display.draw({ gear: car.gear, kmh: Math.abs(car.speed) * 3.6, rpm: car.rpm, temp: 86 + 6 * smooth(0, 90, this.time), dist: (Math.max(0, car.s - this.stage.startS) / 1000).toFixed(1), shift: car.rpm > 6750 });
      glass.bind(ext, this.W, this.H);
      const pw = glass.angle;
      if (dt > 0) glass.update(dt, { rain, speed: v, gLat: car.gLat });
      this.wipeW = Math.abs(glass.angle - pw) / Math.max(dt, 1e-3);
      const half = Math.floor((glass.phase % 1) * 2);
      if (half !== this._half) {
        this._half = half;
        if (this.state !== 'menu') this.sound.wipeEnd();
      }
    } else this.wipeW = 0;
    // 卷帘快门的“果冻”感 + 画面微抖
    const U = comp.U;
    U.uJello.value.set(vib * 0.10, 11, t * 61, vib * 0.22 * n(51, 17));
    U.uShake.value.set(vib * 0.10 * n(61, 31), vib * 0.14 * n(71, 33));
    comp.render(ext, cam.cabin ? cabin : null, L, vf, real);

    // HUD 与声音
    if (this.ui.cur === 'run' || this.state === 'run') {
      this.ui.hud({ time: this.time + (this.penalty || 0), kmh: car.speed * 3.6, gear: car.gear, rpm: car.rpm, throttle: car.input.throttle, brake: car.input.brake, progress: (car.s - this.stage.startS) / this.stage.length, notes: this.co.upcoming(car.s, 3) });
    }
    const sl = Math.max(...car.wheels.map((w) => (w.contact ? w.slip * smooth(0.7, 1.4, Math.hypot(w.spin, w.side)) : 0)));
    this.sound.update({
      live: this.state === 'run' || this.state === 'count' || this.state === 'done', rpm: car.rpm, throttle: car.shiftT > 0 ? 0 : car.input.throttle, boost: car.boost, speed: car.speed, gear: car.gear, cut: car._lim,
      ground: car.air > 0.03 ? 0.05 : 1, rough: clamp(rough / 0.02), gravel: w0.gr.gravel || 0, off: smooth(0, 1.2, Math.abs(car.d) - (w0.gr.half || 3)), slip: sl, wet: 0.35 + 0.65 * rain, rain, wiper: clamp(this.wipeW / 5),
    }, real);
  }
}

const M = new THREE.Matrix4();
const L = new THREE.Matrix4();
const P = new THREE.Matrix4();
const T0 = new THREE.Matrix4().makeTranslation(0, -0.51, 0.33);
const v0 = new THREE.Vector3();
const v1 = new THREE.Vector3();
const v1b = new THREE.Vector3();
const q0 = new THREE.Quaternion();
const e0 = new THREE.Euler();
const one = new THREE.Vector3(1, 1, 1);

const game = new Game();
if (DEV) window.game = game;
game.init().catch((err) => {
  console.error(err);
  game.ui.fail(tr('fail.load', err.message));
});
