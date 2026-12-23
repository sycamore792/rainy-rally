// 中英双语文案。所有会显示或播报的文字都从这里取；切换语言时通知订阅者重绘
// 新增文案：两种语言各加一条同名键，npm test 会检查是否漏翻

const km = (m) => (m / 1000).toFixed(1);
const HAN = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九'];

const zh = {
  html: 'zh-CN',
  speech: 'zh-CN',
  title: '疾雨拉力赛',
  other: 'English', // 切换按钮上显示的是另一种语言
  go: '发车',
  settings: '设置',
  full: '全屏',
  view: '车载摄像机画面',
  pause: '暂停',
  hand: '手刹',
  brake: '刹车',
  gas: '油门',
  keys: 'W/S 油门刹车，A/D 转向，空格手刹，C 机位，R 复位，H 隐藏界面，P 暂停。第一人称下拖动鼠标可转头。支持手柄。',

  'boot.track': '铺设赛道',
  'boot.surface': '扫描路面与林地材质',
  'boot.leaves': '生长枝叶',
  'boot.forest': '种下整片森林',
  'boot.land': '平整地形',
  'boot.world': '森林就绪',
  'boot.cabin': '装配驾驶舱',
  'boot.sound': '调试发动机声',
  'boot.warm': '热车',
  'boot.ready': '就绪',
  'fail.webgl': '这台设备的浏览器没有开启 WebGL 2，无法运行。请换用新版 Chrome、Edge 或 Safari。',
  'fail.lost': '显卡连接中断，请刷新页面重新开始。',
  'fail.load': (e) => `载入失败：${e}`,

  stage: (m) => `林道赛段 ${km(m)} 公里`,
  info: (m, w, best, target) => `${km(m)} 公里，${zh[`sky.${w}`]}，柏油接砂石。${best ? `个人最快 ${best}` : `目标 ${target}`}`,
  'sky.light': '小雨',
  'sky.heavy': '大雨',
  'sky.fog': '浓雾',

  'o.weather': '天气',
  'o.weather.light': '小雨',
  'o.weather.heavy': '大雨',
  'o.weather.fog': '浓雾',
  'o.camera': '机位',
  'o.camera.shoulder': '车内',
  'o.camera.driver': '第一人称',
  'o.camera.nose': '车头',
  'o.gearbox': '变速',
  'o.gearbox.auto': '自动',
  'o.gearbox.manual': '手动',
  'o.assist': '辅助',
  'o.assist.easy': '新手',
  'o.assist.std': '标准',
  'o.assist.pro': '专业',
  'o.quality': '画质',
  'o.quality.auto': '自动',
  'o.quality.high': '高',
  'o.quality.mid': '中',
  'o.quality.low': '低',
  'o.voice': '领航员',
  'o.voice.on': '语音',
  'o.voice.off': '仅字幕',
  'o.lang': '语言',
  'o.volume': '音量',

  done: '完成',
  paused: '已暂停',
  resume: '继续',
  restart: '重新发车',
  menu: '回主菜单',
  again: '再跑一次',
  split: '计时点',
  time: '用时',
  versus: '对比最快',
  splitAt: (m) => `${km(m)} 公里`,
  finish: '终点',
  complete: '完赛',
  record: '刷新个人纪录',
  gold: '金牌',
  silver: '银牌',
  bronze: '铜牌',
  // medal 为已达到的奖牌键；没有奖牌时给出距铜牌的秒数
  verdict: (medal, short, pen) => `${medal ? `达到${zh[medal]}成绩` : `距铜牌还差 ${short} 秒`}${pen ? `，含罚时 ${pen} 秒` : ''}。`,

  'hint.muted': '已静音',
  'hint.sound': '声音已打开',
  'hint.touch': '左侧滑动转向，右侧油门刹车',
  'hint.keys': (manual) => `W/S 油门刹车，A/D 转向，空格手刹${manual ? '，Q/E 降挡升挡' : ''}，R 复位`,
  'hint.reset': (s) => `已复位，加罚 ${s} 秒`,
  'hint.stuck': '按 R 复位到路上',
  'hint.look': (touch) => (touch ? '在画面上滑动可以转头看，松手回正' : '按住鼠标拖动可以转头看，松开回正'),
  now: '现在',
  metres: (n) => `${n} 米`,

  goBig: '走',
  countdown: (n) => ['走', '一', '二', '三'][n],
  'say.record': '漂亮，新纪录',
  'say.finish': '收油，过终点了',

  // ---- 路书 ----
  turn: (n) => (n.dir > 0 ? '右' : '左') + (n.g === 1 ? '发卡' : HAN[n.g]) + n.mods.map((m) => ({ tight: '收紧', open: '放开', long: '长' })[m]).join(''),
  crest: '过坡',
  jump: '飞坡',
  gravel: '变砂石',
  tarmac: '回柏油',
  into: '，接',
  then: '，',
  distance: (d) => {
    if (d < 100) return `${HAN[d / 10]}十`;
    const h = Math.floor(d / 100);
    const r = (d % 100) / 10;
    return `${h === 2 ? '两' : HAN[h]}百${HAN[r]}`;
  },
  perChar: 0.14, // 每个字大约念多久（秒），用来安排播报间隔

  // ---- 场景里的文字 ----
  banner: '疾雨拉力赛',
  bannerFinish: '终点',
  panel: [['雨刮', '发动机图谱', '启动'], ['总电', '点火', '油泵一', '油泵二'], ['大灯', '雾灯', '除雾', '风扇'], ['对讲', '洗窗', '备用', '车顶风口'], ['前差', '中差', '后差']],
};

const en = {
  html: 'en',
  speech: 'en-GB',
  title: 'Driving Rain Rally',
  other: '中文',
  go: 'Start',
  settings: 'Settings',
  full: 'Full screen',
  view: 'Onboard camera view',
  pause: 'Pause',
  hand: 'Handbrake',
  brake: 'Brake',
  gas: 'Throttle',
  keys: 'W/S throttle and brake, A/D steer, Space handbrake, C camera, R reset, H hide display, P pause. In first person, drag to look around. Gamepads work too.',

  'boot.track': 'Laying out the stage',
  'boot.surface': 'Scanning road and forest surfaces',
  'boot.leaves': 'Growing branches',
  'boot.forest': 'Planting the forest',
  'boot.land': 'Shaping the terrain',
  'boot.world': 'Forest ready',
  'boot.cabin': 'Building the cockpit',
  'boot.sound': 'Tuning the engine note',
  'boot.warm': 'Warming up',
  'boot.ready': 'Ready',
  'fail.webgl': 'WebGL 2 is turned off in this browser, so the game can’t run. Try a recent version of Chrome, Edge or Safari.',
  'fail.lost': 'The graphics connection was lost. Reload the page to start again.',
  'fail.load': (e) => `Couldn’t load the game: ${e}`,

  stage: (m) => `Forest stage, ${km(m)} km`,
  info: (m, w, best, target) => `${km(m)} km, ${en[`sky.${w}`]}, tarmac and gravel. ${best ? `Personal best ${best}` : `Target ${target}`}`,
  'sky.light': 'light rain',
  'sky.heavy': 'heavy rain',
  'sky.fog': 'thick fog',

  'o.weather': 'Weather',
  'o.weather.light': 'Light rain',
  'o.weather.heavy': 'Heavy rain',
  'o.weather.fog': 'Fog',
  'o.camera': 'Camera',
  'o.camera.shoulder': 'Cabin',
  'o.camera.driver': 'First person',
  'o.camera.nose': 'Nose',
  'o.gearbox': 'Gearbox',
  'o.gearbox.auto': 'Automatic',
  'o.gearbox.manual': 'Manual',
  'o.assist': 'Assists',
  'o.assist.easy': 'Beginner',
  'o.assist.std': 'Standard',
  'o.assist.pro': 'Expert',
  'o.quality': 'Graphics',
  'o.quality.auto': 'Auto',
  'o.quality.high': 'High',
  'o.quality.mid': 'Medium',
  'o.quality.low': 'Low',
  'o.voice': 'Co-driver',
  'o.voice.on': 'Voice',
  'o.voice.off': 'Text only',
  'o.lang': 'Language',
  'o.volume': 'Volume',

  done: 'Done',
  paused: 'Paused',
  resume: 'Resume',
  restart: 'Restart',
  menu: 'Main menu',
  again: 'Run again',
  split: 'Split',
  time: 'Time',
  versus: 'vs best',
  splitAt: (m) => `${km(m)} km`,
  finish: 'Finish',
  complete: 'Stage complete',
  record: 'New personal best',
  gold: 'Gold',
  silver: 'Silver',
  bronze: 'Bronze',
  verdict: (medal, short, pen) => `${medal ? `${en[medal]} medal time` : `${short} s off a bronze medal`}${pen ? `, including ${pen} s of penalties` : ''}.`,

  'hint.muted': 'Sound off',
  'hint.sound': 'Sound on',
  'hint.touch': 'Slide on the left to steer. Throttle and brake are on the right.',
  'hint.keys': (manual) => `W/S throttle and brake, A/D steer, Space handbrake${manual ? ', Q/E shift down and up' : ''}, R reset`,
  'hint.reset': (s) => `Back on the road, ${s} s penalty`,
  'hint.stuck': 'Press R to get back on the road',
  'hint.look': (touch) => (touch ? 'Swipe the view to look around. Let go to face forward.' : 'Drag with the mouse to look around. Let go to face forward.'),
  now: 'Now',
  metres: (n) => `${n} m`,

  goBig: 'GO',
  countdown: (n) => ['Go!', 'One', 'Two', 'Three'][n],
  'say.record': 'Brilliant, new record',
  'say.finish': 'Ease off, that’s the finish',

  turn: (n) => {
    const side = n.dir > 0 ? 'right' : 'left';
    const base = n.g === 1 ? `Hairpin ${side}` : `${n.dir > 0 ? 'Right' : 'Left'} ${n.g}`;
    return [base, ...n.mods.map((m) => ({ tight: 'tightens', open: 'opens', long: 'long' })[m])].join(' ');
  },
  crest: 'Over crest',
  jump: 'Jump',
  gravel: 'Onto gravel',
  tarmac: 'Onto tarmac',
  into: ' into ',
  then: ', ',
  // 150 念作 one fifty
  distance: (d) => (d < 100 ? `${d}` : d % 100 ? `${Math.floor(d / 100)} ${d % 100}` : `${d / 100} hundred`),
  perChar: 0.052,

  banner: 'DRIVING RAIN RALLY',
  bannerFinish: 'FINISH',
  panel: [['WIPER', 'ENGINE MAP', 'START'], ['MASTER', 'IGN', 'PUMP 1', 'PUMP 2'], ['LIGHTS', 'FOG', 'DEMIST', 'FAN'], ['RADIO', 'WASH', 'SPARE', 'VENT'], ['F DIFF', 'C DIFF', 'R DIFF']],
};

export const TEXT = { zh, en };

// 初始语言由 index.html 头部的小段脚本写在 <html lang> 上（存档优先，其次浏览器语言）
let cur = typeof document !== 'undefined' && /^en/i.test(document.documentElement.lang) ? 'en' : 'zh';
const subs = new Set();

export const lang = () => cur;

export function t(key, ...args) {
  const v = TEXT[cur][key];
  return typeof v === 'function' ? v(...args) : v;
}

// 订阅语言变化；画布贴图等需要重绘的东西用它
export const onLang = (f) => subs.add(f);

export function setLang(l) {
  const next = l === 'en' ? 'en' : 'zh';
  if (next === cur) return;
  cur = next;
  if (typeof document !== 'undefined') document.documentElement.lang = TEXT[cur].html;
  for (const f of subs) f(cur);
}
