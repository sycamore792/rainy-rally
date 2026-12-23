// 界面：HUD、菜单、设置、结算
import { fmtTime, fmtDelta, clamp } from './util.js';
import { t as tr, lang, onLang, TEXT } from './i18n.js';

const $ = (id) => document.getElementById(id);
const root = document.documentElement;

// 选项名与各档名称的文案键为 o.<键> 和 o.<键>.<值>
export const OPTIONS = [
  ['weather', ['light', 'heavy', 'fog']],
  ['camera', ['shoulder', 'driver', 'nose']],
  ['gearbox', ['auto', 'manual']],
  ['assist', ['easy', 'std', 'pro']],
  ['quality', ['auto', 'high', 'mid', 'low']],
  ['voice', ['on', 'off']],
  ['lang', ['zh', 'en']],
];

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// 路书图标：弯越急，箭头折得越狠
export function noteIcon(n) {
  const st = 'fill="none" stroke="currentColor" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"';
  if (n.kind === 'crest') return `<svg viewBox="0 0 48 48" ${st}><path d="M5 36C14 36 16 16 24 16s10 20 19 20"/></svg>`;
  if (n.kind === 'gravel') return `<svg viewBox="0 0 48 48" fill="currentColor"><circle cx="12" cy="33" r="4.5"/><circle cx="24" cy="36" r="5.5"/><circle cx="36" cy="32" r="4"/><circle cx="18" cy="22" r="4.5"/><circle cx="31" cy="20" r="5"/><circle cx="24" cy="10" r="3.4"/></svg>`;
  if (n.kind === 'tarmac') return `<svg viewBox="0 0 48 48" ${st}><path d="M12 42 18 6M36 42 30 6M24 40v-6M24 26v-5M24 13v-3"/></svg>`;
  if (n.kind === 'finish') return `<svg viewBox="0 0 48 48"><path d="M10 6v37" stroke="currentColor" stroke-width="4" stroke-linecap="round"/><path fill="currentColor" d="M12 8h9v8h-9zM30 8h9v8h-9zM21 16h9v8h-9zM12 24h9v7h-9zM30 24h9v7h-9z"/></svg>`;
  const a = { 1: 172, 2: 118, 3: 88, 4: 62, 5: 40, 6: 22 }[n.g];
  const r = (a * Math.PI) / 180;
  const L = 24;
  // 先直行再转弯的圆弧
  const R = L / Math.max(r, 0.3);
  const pts = [];
  for (let i = 0; i <= 12; i++) {
    const t = (r * i) / 12;
    pts.push([R * (1 - Math.cos(t)), -R * Math.sin(t)]);
  }
  const e = pts[12];
  const dx = Math.sin(r);
  const dy = -Math.cos(r);
  const tip = [e[0] + dx * 5, e[1] + dy * 5];
  const h1 = [tip[0] - dx * 8 - dy * 7.5, tip[1] - dy * 8 + dx * 7.5];
  const h2 = [tip[0] - dx * 8 + dy * 7.5, tip[1] - dy * 8 - dx * 7.5];
  const all = [[0, 13], ...pts, tip, h1, h2];
  const x0 = Math.min(...all.map((p) => p[0]));
  const x1 = Math.max(...all.map((p) => p[0]));
  const y0 = Math.min(...all.map((p) => p[1]));
  const y1 = Math.max(...all.map((p) => p[1]));
  const ox = 24 - (x0 + x1) / 2;
  const oy = 24 - (y0 + y1) / 2;
  const f = (p) => `${(p[0] + ox).toFixed(1)} ${(p[1] + oy).toFixed(1)}`;
  return `<svg viewBox="0 0 48 48" ${st}><g transform="${n.dir < 0 ? 'translate(48 0) scale(-1 1)' : ''}"><path d="M${f([0, 13])}L${pts.map(f).join('L')}L${f(tip)}M${f(h1)}L${f(tip)}L${f(h2)}"/></g></svg>`;
}

export class UI {
  constructor(settings, on) {
    this.s = settings;
    this.on = on;
    this.last = {};
    $('go').onclick = () => on('start');
    $('openSet').onclick = () => this.panel('set');
    const full = $('full');
    if (!root.requestFullscreen) full.remove();
    else full.onclick = () => {
      const p = document.fullscreenElement ? document.exitFullscreen() : root.requestFullscreen();
      p?.catch?.(() => full.remove()); // 嵌入页面可能不允许全屏
    };
    $('lang').onclick = () => on('lang');
    $('tPause').onclick = () => on('pause');
    $('settings').addEventListener('input', (e) => {
      const t = e.target;
      if (t.name === 'volume') this.s.volume = Number(t.value);
      else this.s[t.name] = t.value;
      on('setting', t.name);
    });
    this.translate();
    onLang(() => this.translate());
  }

  // 按当前语言刷新所有静态文字；正开着的设置面板原地重建并保持焦点
  translate() {
    document.title = tr('title');
    for (const e of document.querySelectorAll('[data-t]')) e.textContent = tr(e.dataset.t);
    for (const e of document.querySelectorAll('[data-tl]')) e.setAttribute('aria-label', tr(e.dataset.tl));
    $('lang').lang = TEXT[lang() === 'en' ? 'zh' : 'en'].html;
    this.last.notes = undefined;
    $('hint').classList.remove('on'); // 正显示的提示还是旧语言，直接收起
    if (this.cur === 'set' || this.cur === 'pause') {
      this.panel(this.cur);
      setTimeout(() => $(`o-lang-${lang()}`)?.focus({ preventScroll: true }), 80);
    }
  }

  screen(s) {
    root.dataset.screen = s;
    this.cur = s;
  }

  fade(on) {
    if (on) root.dataset.fade = '';
    else delete root.dataset.fade;
  }

  boot(p, text) {
    $('bootBar').style.transform = `scaleX(${p})`;
    $('bootBar').parentElement.setAttribute('aria-valuenow', Math.round(p * 100));
    $('bootText').textContent = text;
  }

  fail(msg) {
    this.screen('boot');
    $('bootText').textContent = msg;
    $('bootBar').parentElement.style.display = 'none';
  }

  menu(info) {
    this.screen('menu');
    $('menuInfo').textContent = info;
  }

  #settingsHtml() {
    const name = (k, v) => (k === 'lang' ? { zh: '中文', en: 'English' }[v] : tr(`o.${k}.${v}`)); // 语言名始终用各自的文字
    const seg = OPTIONS.map(([k, vs]) => `<fieldset><legend><span>${tr(`o.${k}`)}</span></legend><div class="seg">${vs
      .map((v) => `<label><input type="radio" name="${k}" id="o-${k}-${v}" value="${v}"${this.s[k] === v ? ' checked' : ''}><span>${name(k, v)}</span></label>`)
      .join('')}</div></fieldset>`).join('');
    const vol = tr('o.volume');
    return `${seg}<fieldset><legend><span>${vol}</span></legend><input type="range" name="volume" id="o-volume" min="0" max="1" step="0.05" value="${this.s.volume}" aria-label="${vol}"></fieldset>`;
  }

  #row(btns) {
    const r = $('panelRow');
    r.innerHTML = '';
    btns.forEach(([t, act, main], i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = t;
      if (main) b.className = 'main';
      b.onclick = () => (typeof act === 'function' ? act() : this.on(act));
      r.append(b);
      if (i === 0 && this.cur !== 'result') setTimeout(() => b.focus({ preventScroll: true }), 60);
    });
  }

  panel(kind, data) {
    this.screen(kind);
    $('panelBody').innerHTML = '';
    $('settings').innerHTML = kind === 'result' ? '' : this.#settingsHtml();
    if (kind === 'set') {
      $('panelTitle').textContent = tr('settings');
      this.#row([[tr('done'), 'closeSet', true]]);
    } else if (kind === 'pause') {
      $('panelTitle').textContent = tr('paused');
      this.#row([[tr('resume'), 'resume', true], [tr('restart'), 'start'], [tr('menu'), 'menu']]);
    } else if (kind === 'result') {
      $('panelTitle').textContent = data.title;
      const rows = data.splits.map((x) => `<tr><td>${esc(x.name)}</td><td>${fmtTime(x.t)}</td><td class="${x.d === null ? '' : x.d <= 0 ? 'good' : 'bad'}">${x.d === null ? '' : fmtDelta(x.d)}</td></tr>`).join('');
      $('panelBody').innerHTML = `<div class="big">${fmtTime(data.time)}</div><p>${esc(data.line)}</p><table><tr><th>${tr('split')}</th><th>${tr('time')}</th><th>${tr('versus')}</th></tr>${rows}</table>`;
      this.#row([[tr('again'), 'start', true], [tr('menu'), 'menu']]);
    }
  }

  hint(text, ms = 3200) {
    const h = $('hint');
    h.textContent = text;
    h.classList.add('on');
    clearTimeout(this._h);
    this._h = setTimeout(() => h.classList.remove('on'), ms);
  }

  count(t) {
    $('count').textContent = t;
  }

  delta(d) {
    const e = $('delta');
    e.textContent = fmtDelta(d);
    e.className = `on ${d <= 0 ? 'up' : 'down'}`;
    clearTimeout(this._d);
    this._d = setTimeout(() => e.classList.remove('on'), 4200);
  }

  stage(name) {
    $('stageName').textContent = name;
  }

  hud(d) {
    const L = this.last;
    const put = (id, v) => {
      if (L[id] !== v) {
        L[id] = v;
        $(id).textContent = v;
      }
    };
    put('time', fmtTime(d.time));
    put('kmh', String(Math.round(Math.abs(d.kmh))));
    put('gear', d.gear < 0 ? 'R' : String(d.gear));
    $('prog').style.transform = `scaleX(${clamp(d.progress).toFixed(4)})`;
    $('rev').style.transform = `scaleX(${clamp(d.rpm / 7600).toFixed(3)})`;
    if (L.hot !== d.rpm > 6700) {
      L.hot = d.rpm > 6700;
      $('rev').classList.toggle('hot', L.hot);
    }
    $('pt').style.transform = `scaleY(${d.throttle.toFixed(2)})`;
    $('pb').style.transform = `scaleY(${d.brake.toFixed(2)})`;
    // 路书卡片：内容变化时才重建，距离单独刷新
    const key = d.notes.map((n) => n.i).join();
    const box = $('notes');
    if (L.notes !== key) {
      L.notes = key;
      box.innerHTML = d.notes.map((n) => `<div class="note${n.n.kind === 'turn' && n.n.g <= 2 ? ' hard' : ''}">${noteIcon(n.n)}<span>${esc(n.text)}<small></small></span></div>`).join('');
      this.dist = [...box.querySelectorAll('small')];
    }
    d.notes.forEach((n, i) => {
      const t = n.dist < 4 ? tr('now') : tr('metres', Math.round(n.dist / 5) * 5);
      if (this.dist[i] && this.dist[i].textContent !== t) this.dist[i].textContent = t;
    });
  }

  // 触屏控件
  bindTouch(t) {
    const S = $('tSteer');
    const knob = S.firstElementChild;
    const move = (e) => {
      const r = S.getBoundingClientRect();
      t.steer = clamp(((e.clientX - r.left) / r.width) * 2 - 1, -1, 1);
      knob.style.left = `${50 + t.steer * 40}%`;
    };
    S.addEventListener('pointerdown', (e) => {
      S.setPointerCapture(e.pointerId);
      move(e);
    });
    S.addEventListener('pointermove', (e) => e.buttons && move(e));
    const end = () => {
      t.steer = 0;
      knob.style.left = '50%';
    };
    S.addEventListener('pointerup', end);
    S.addEventListener('pointercancel', end);
    for (const [id, k] of [['tGas', 'thr'], ['tBrake', 'brk'], ['tHand', 'hand']]) {
      const b = $(id);
      b.addEventListener('pointerdown', (e) => {
        b.setPointerCapture(e.pointerId);
        t[k] = 1;
      });
      for (const ev of ['pointerup', 'pointercancel']) b.addEventListener(ev, () => (t[k] = 0));
    }
  }
}
