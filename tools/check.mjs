// npm test：不开浏览器检查赛段生成、物理与操控
import { Stage } from '../src/stage.js';
import { Car, Autopilot, ASSIST } from '../src/car.js';
import { CoDriver } from '../src/codriver.js';
import { keyboardRun } from './check-keyboard.mjs';
import { TEXT, setLang, lang } from '../src/i18n.js';
import { Look } from '../src/look.js';
import { SLEEVE, GAUNTLET, SHEET } from '../src/cloth.js';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

let bad = 0;
const ok = (name, cond, info = '') => {
  if (!cond) bad++;
  console.log(`${cond ? '通过' : '失败'}  ${name}${info ? `（${info}）` : ''}`);
};

const st = new Stage(7);
let R = 1e9;
let clear = 1e9;
for (const k of st.K) R = Math.min(R, 1 / Math.max(Math.abs(k), 1e-6));
for (let i = 0; i < st.n; i += 6) for (let j = i + 170; j < st.n; j += 6) clear = Math.min(clear, Math.hypot(st.px[i] - st.px[j], st.pz[i] - st.pz[j]));
ok('赛段长度约 5 公里', st.length > 4500 && st.length < 5600, `${st.length} 米`);
ok('最急弯半径可通过', R > 11, `${R.toFixed(1)} 米`);
ok('路线不自交', clear > 90, `最近 ${clear.toFixed(0)} 米`);
ok('同一种子结果一致', new Stage(7).px[4000] === st.px[4000]);

const car = new Car(st);
for (let i = 0; i < 240; i++) car.step(1 / 60);
const h = car.p[1] - st.crossHeight(car.s, car.d, car.p[0], car.p[2]);
ok('静止时车身稳定', Math.abs(h - 0.51) < 0.03 && Math.hypot(...car.v) < 0.05, `离地 ${h.toFixed(3)} 米`);

// 两种语言各跑一遍全程：英文念得更长，也不能迟到或漏报
const CJK = /[\u3400-\u9fff]/;
for (const [l, name] of [['zh', '中文'], ['en', '英文']]) {
  setLang(l);
  const pilot = new Autopilot(st, { pace: 0.7 });
  const co = new CoDriver(st);
  car.reset(st.startS);
  car.hold = false;
  let t = 0;
  let off = 0;
  let late = 0;
  let foreign = 0;
  const said = [];
  while (car.s < st.finishS && t < 400) {
    Object.assign(car.input, pilot.drive(car));
    car.step(1 / 60);
    car.events.length = 0;
    t += 1 / 60;
    if (Math.abs(car.d) > st.half[Math.floor(car.s)] + 0.6) off += 1 / 60;
    const i = co.said;
    const text = co.update(car.s, car.speed, 1 / 60);
    if (text) {
      said.push(text);
      if (st.notes[i].s < car.s - 3) late++;
      if (/undefined|NaN/.test(text) || CJK.test(text) !== (l === 'zh')) foreign++;
    }
  }
  if (l === 'zh') ok('自动驾驶完赛且不出赛道', t < 230 && off < 0.5, `${t.toFixed(1)} 秒`);
  ok(`${name}路书全部播报且不迟到`, co.said === st.notes.length && late <= 1, `${said.length} 次，迟到 ${late} 次，共 ${st.notes.length} 条`);
  ok(`${name}路书没有混入另一种语言`, foreign === 0);
  console.log(`      例：${said.slice(0, 5).join(' / ')}`);
}
setLang('zh');

{
  const flat = (o) => Object.values(o).flat(3).filter((v) => typeof v === 'string');
  const kz = Object.keys(TEXT.zh).sort();
  const ke = Object.keys(TEXT.en).sort();
  const miss = [...kz.filter((k) => !ke.includes(k)), ...ke.filter((k) => !kz.includes(k))];
  ok('中英文案一一对应', miss.length === 0 && kz.every((k) => typeof TEXT.zh[k] === typeof TEXT.en[k]), miss.join() || `${kz.length} 条`);
  const { other, ...rest } = TEXT.en;
  const left = flat(rest).filter((v) => CJK.test(v));
  ok('英文文案没有漏翻', left.length === 0 && CJK.test(other), left.join());
  const v = TEXT.en;
  const made = [v.info(5042, 'heavy', '', '4:12.00'), v.info(5042, 'fog', '3:28.15', ''), v.verdict('gold', '', 0), v.verdict(undefined, '1.2', 5), v['hint.keys'](true), v['hint.reset'](5), v.splitAt(1260), v.metres(35), ...[60, 100, 150, 200].map(v.distance)];
  ok('英文拼句正常', made.every((x) => !CJK.test(x) && !/undefined|NaN/.test(x)), made.slice(0, 4).join(' | '));
  ok('当前语言已还原', lang() === 'zh');
}

{
  // 第一人称转头：拖动、极限、松手回正到自动视线
  globalThis.innerWidth = 1280;
  const on = {};
  const L = new Look({ style: {}, addEventListener: (t, f) => (on[t] = f), setPointerCapture() {} }, () => true);
  const run = (n, auto = 0) => {
    for (let i = 0; i < n; i++) L.update(1 / 60, auto);
  };
  const ev = (x, y) => ({ pointerId: 1, pointerType: 'mouse', button: 0, clientX: x, clientY: y });
  on.pointerdown(ev(600, 300));
  on.pointermove(ev(900, 300));
  run(30);
  const right = L.yaw;
  on.pointermove(ev(9000, 9000));
  run(60);
  const [far, down] = [L.yaw, L.pitch];
  on.pointerup(ev(9000, 9000));
  run(8);
  const still = L.yaw;
  run(110, 0.1);
  ok('第一人称转头', right < -0.5 && right > -0.8 && far > -1.96 && far < -1.6 && down < -0.6 && down > -0.75 && Math.abs(still - far) < 0.05 && Math.abs(L.yaw - 0.1) < 0.02 && Math.abs(L.pitch) < 0.01, `右拖 300 像素看右 ${Math.round(-right * 57.3)} 度，极限 ${Math.round(-far * 57.3)} 度，松手后回正`);
}

{
  // 只取两个类，不启动游戏。暂停后长按不能继续，松开再按才回到倒计时
  const pad = { connected: true, axes: [0, 0], buttons: [] };
  const read = (file) => readFileSync(new URL(`../src/${file}.js`, import.meta.url), 'utf8').match(/class (?:Input|Game) \{[\s\S]*?\n\}/)[0];
  const { Input, Game } = vm.runInNewContext(`${read('input')}\n${read('main')}\n({ Input, Game })`, {
    addEventListener() {}, navigator: { getGamepads: () => [pad] }, document: { hidden: false },
  });
  const g = Object.assign(Object.create(Game.prototype), { state: 'count', car: { events: [] }, ui: { panel() {}, screen() {} }, sound: { hush() {} }, present() {} });
  g.input = new Input((a) => g.action(a));
  pad.buttons[9] = { value: 1 };
  g.input.poll();
  const tick = (value) => {
    pad.buttons[9].value = value;
    g.tick(1 / 60);
    return g.state;
  };
  ok('手柄暂停后松开再按继续', tick(1) === 'pause' && tick(0) === 'pause' && tick(1) === 'count');
}

ok('布料褶皱数据完整', [SLEEVE, GAUNTLET, SHEET].every((m) => atob(m.d).length === m.w * m.h * 2 && m.lo < m.hi && m.hi < 0.09));

{
  // 直接执行 index.html 头部的语言判断脚本，核对各种来访情况
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const code = html.match(/<script>\s*(\{ \/\/ 界面语言[\s\S]*?)<\/script>/)[1];
  const pick = (saved, languages, broken) => {
    const document = { documentElement: { lang: '' } };
    const localStorage = { getItem: () => { if (broken) throw new Error('blocked'); return saved === null ? null : JSON.stringify(saved); } };
    vm.runInNewContext(code, { document, localStorage, location: { search: '' }, navigator: { languages, language: languages[0] }, URLSearchParams, JSON });
    return document.documentElement.lang;
  };
  const cases = [
    ['新玩家，中文系统', pick(null, ['zh-CN', 'en']), 'zh-CN'],
    ['新玩家，英文系统', pick(null, ['en-US']), 'en'],
    ['新玩家，其他语言', pick(null, ['fr-FR', 'de']), 'en'],
    ['老存档没有语言项', pick({ set: { weather: 'fog' } }, ['en-US']), 'zh-CN'],
    ['已选英文', pick({ set: { lang: 'en' } }, ['zh-CN']), 'en'],
    ['已选中文', pick({ set: { lang: 'zh' } }, ['en-US']), 'zh-CN'],
    ['存储被禁用', pick(null, ['zh-TW'], true), 'zh-CN'],
  ];
  const wrong = cases.filter(([, got, want]) => got !== want);
  ok('首次打开的语言判断', wrong.length === 0, wrong.map(([n, g]) => `${n}→${g}`).join() || `${cases.length} 种情况`);
}

for (const [k, name, lim] of [['easy', '新手', 1], ['std', '标准', 2]]) {
  const r = keyboardRun(st, { pace: 0.62, delay: 0.15, dead: 0.45, look: 0.6, assist: ASSIST[k] });
  ok(`键盘操控：${name}档`, r.t < 260 && r.offs <= lim, `${r.t.toFixed(1)} 秒，冲出 ${r.offs} 次`);
}
process.exit(bad ? 1 : 0);
