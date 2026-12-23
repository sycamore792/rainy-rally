// 领航员：按车速提前播报路书，并给界面提供接下来的几条
import { noteText, speakDistance } from './stage.js';
import { t } from './i18n.js';

export class CoDriver {
  constructor(stage) {
    this.stage = stage;
    this.notes = stage.notes;
    this.reset(stage.startS);
  }

  reset(s) {
    this.next = this.notes.findIndex((n) => n.s > s - 2);
    if (this.next < 0) this.next = this.notes.length;
    this.said = this.next;
    this.cool = 0;
  }

  // 返回要说的话（没有则为 null）
  update(s, v, dt) {
    const N = this.notes;
    while (this.next < N.length && s > (N[this.next].kind === 'turn' ? N[this.next].apex : N[this.next].s)) this.next++;
    this.said = Math.max(this.said, this.next);
    this.cool -= dt;
    if (this.said >= N.length || this.cool > 0) return null;
    const n = N[this.said];
    const lead = Math.max(42, v * 3.5 + 8);
    if (n.s - s > lead) return null;
    // 连续弯合并播报，最多三条
    let text = '';
    let i = this.said;
    for (let k = 0; i < N.length && k < 3; i++, k++) {
      // 弯与弯之间说“接”，坡顶、路面变化等只作停顿
      text += (k ? t(N[i].kind === 'turn' ? 'into' : 'then') : '') + noteText(N[i]);
      if (!N[i].link) {
        i++;
        break;
      }
    }
    const last = N[i - 1];
    this.said = i;
    const d = last.kind === 'finish' ? '' : speakDistance(last.gap);
    if (d) text += t('then') + d;
    this.cool = 0.35 + text.length * t('perChar');
    return text;
  }

  upcoming(s, k = 4) {
    const out = [];
    for (let i = this.next; i < this.notes.length && out.length < k; i++) {
      const n = this.notes[i];
      out.push({ n, i, text: noteText(n), dist: Math.max(0, n.s - s) });
    }
    return out;
  }
}
