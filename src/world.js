// 世界装配：赛段几何 + 植被 + 分块显示
import * as THREE from 'three';
import { Stage } from './stage.js';
import { Baker, bakeGrounds, bakeFlora, makeBlueNoise } from './bake.js';
import { Ribbon, buildFarTerrain, groundMaterial, CHUNK } from './ground.js';
import { Flora } from './flora.js';
import { Props } from './props.js';
import { G } from './glsl.js';

const tick = () => new Promise((r) => setTimeout(r, 0));

export class World {
  static async create(renderer, { seed = 7, length = 4300, quality = 'high' } = {}, onProgress = () => {}) {
    const w = new World();
    const t = [performance.now()];
    const lap = () => t.push(performance.now());
    onProgress(0.03, 'boot.track');
    await tick();
    const stage = (w.stage = new Stage(seed, length));
    lap();
    onProgress(0.1, 'boot.surface');
    await tick();
    const bk = (w.baker = new Baker(renderer));
    G.tNoise.value = bk.noise;
    G.tBlue.value = makeBlueNoise();
    const grounds = bakeGrounds(bk, quality === 'low' ? 512 : 1024);
    lap();
    onProgress(0.28, 'boot.leaves');
    await tick();
    const atlas = bakeFlora(bk, quality === 'low' ? 512 : 1024);
    lap();
    onProgress(0.4, 'boot.forest');
    await tick();
    const flora = (w.flora = new Flora(stage, bk, atlas, grounds.bark, Baker, { grass: quality === 'low' ? 0.55 : 1 }));
    lap();
    onProgress(0.6, 'boot.land');
    await tick();
    w.scene = new THREE.Scene();
    w.scene.matrixWorldAutoUpdate = true;
    const mat = groundMaterial(grounds);
    const ribbon = new Ribbon(stage);
    w.road = [];
    const nC = Math.ceil(stage.n / CHUNK);
    for (let c = 0; c < nC; c++) {
      const m = new THREE.Mesh(ribbon.chunk(c, flora.openAt), mat);
      m.matrixAutoUpdate = false;
      m.renderOrder = 90;
      w.scene.add(m);
      w.road.push(m);
    }
    w.far = buildFarTerrain(stage, flora.openAt).map((c) => {
      const m = new THREE.Mesh(c.geo, mat);
      m.matrixAutoUpdate = false;
      m.renderOrder = 95;
      m.userData = c;
      w.scene.add(m);
      return m;
    });
    flora.update(stage.startS, { x: 0, z: 0, fx: 0, fz: -1, tan: 1 }, { x: 0, z: 0, fx: 0, fz: -1, tan: 1.4 });
    w.scene.add(flora.group, flora.probe);
    w.props = new Props(stage, flora, bk, grounds);
    w.scene.add(w.props.group);
    lap();
    w.timing = t.slice(1).map((v, i) => Math.round(v - t[i]));
    onProgress(0.72, 'boot.world');
    await tick();
    return w;
  }

  // 与路面着色器同一公式的积水估计（0..1），供物理和水花使用
  puddle(s, d) {
    const { data, width: n } = this.baker.noise.image;
    const at = (u, v) => {
      const x = (((u % 1) + 1) % 1) * n;
      const y = (((v % 1) + 1) % 1) * n;
      return data[((Math.floor(y) % n) * n + (Math.floor(x) % n)) * 4] / 255;
    };
    const st = this.stage;
    const i = Math.max(0, Math.min(st.n - 1, Math.floor(s)));
    if (Math.abs(d) > st.half[i] + 0.1) return 0;
    const p = at(s * 0.011 + 0.37, d * 0.05 + 0.37) + 0.03 + 0.03 * st.gravel[i];
    const t = Math.max(0, Math.min(1, (p - 0.565) / 0.095));
    return t * t * (3 - 2 * t);
  }

  // 每帧：按车辆里程和相机朝向筛选可见内容
  update(s, view, probeView, dt = 0) {
    const c = Math.floor(s / CHUNK);
    for (let i = 0; i < this.road.length; i++) this.road[i].visible = i >= c - 2 && i <= c + 14;
    for (const m of this.far) m.visible = m.userData.smax > s - 90 && m.userData.smin < s + 460;
    this.flora.update(s, view, probeView);
    this.props.update(s, view, dt);
  }
}
