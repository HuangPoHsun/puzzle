/* 森林拼圖 Forest Puzzle — three.js 版
 * 拼圖板與拼圖片都畫在同一個 WebGL 畫布上：
 * - 真正的凹凸拼圖形狀（ExtrudeGeometry），有厚度、斜角與陰影
 * - 拖曳時拼圖會浮起、跟著手指擺動，靠近正確位置會亮起並自動吸附
 * - 托盤先出外框片；困難模式的拼圖要點一下轉正
 * - 森林背景會動：樹會搖、葉子會飄、光點會閃
 * - 完成時拼圖翻面、亮光掃過；依時間給星星並收進動物圖鑑
 * - 只在畫面有變化時才重繪，換局時釋放 GPU 資源
 */
(() => {
'use strict';

// ── Audio ──────────────────────────────────────────────────────────────────
const AudioCtx = window.AudioContext || window.webkitAudioContext;
let audioCtx = null;

const bgmAudio = new Audio('assets/bgm.mp3');
bgmAudio.loop = true;
bgmAudio.volume = 0.5;
bgmAudio.preload = 'none';

const isMuted = () => !!(window.NickBlogProgress && window.NickBlogProgress.isMuted && window.NickBlogProgress.isMuted());

const sfx = {
  init() {
    speech.unlock();
    try {
      if (!audioCtx && AudioCtx) audioCtx = new AudioCtx();
      if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
    } catch (_) { /* 不支援音效時靜默 */ }
  },
  // 用 AudioContext 的時間排程音符，不靠 setTimeout，節奏更準
  tone(freq, type, duration, vol = 0.1, delay = 0, freqEnd = 0) {
    if (!audioCtx || isMuted()) return;
    const t0 = audioCtx.currentTime + delay;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (freqEnd) osc.frequency.exponentialRampToValueAtTime(freqEnd, t0 + duration);
    gain.gain.setValueAtTime(vol, t0);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + duration);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start(t0);
    osc.stop(t0 + duration + 0.02);
  },
  grab:   () => sfx.tone(420, 'sine', 0.1, 0.18),
  drop:   () => sfx.tone(300, 'triangle', 0.15, 0.16),
  snap:   () => { sfx.tone(660, 'sine', 0.1, 0.2); sfx.tone(880, 'sine', 0.28, 0.18, 0.08); },
  click:  () => { sfx.tone(600, 'sine', 0.05, 0.15); sfx.tone(1200, 'sine', 0.03, 0.05, 0.02); },
  pop:    () => sfx.tone(520, 'triangle', 0.08, 0.08),
  rotate: () => sfx.tone(700, 'triangle', 0.07, 0.12, 0, 900),
  whoosh: () => sfx.tone(260, 'sine', 0.5, 0.1, 0, 900),
  shine:  () => [1319, 1568, 2093].forEach((f, i) => sfx.tone(f, 'sine', 0.3, 0.06, i * 0.07)),
  star:   (i) => sfx.tone(660 + i * 220, 'triangle', 0.3, 0.12),
  cheer:  () => [523, 659, 784, 1047].forEach((f, i) => sfx.tone(f, 'square', 0.22, 0.08, i * 0.15)),
  playBGM() {
    if (isMuted()) return;
    bgmAudio.currentTime = 0;
    bgmAudio.play().catch(() => {});
  },
  stopBGM() {
    bgmAudio.pause();
    bgmAudio.currentTime = 0;
  }
};

// 全站靜音按鈕只會處理 DOM 裡的 <audio>，背景音樂是 new Audio()，要自己聽事件
window.addEventListener('nickblog:mute-changed', (e) => {
  if (e.detail && e.detail.muted) bgmAudio.pause();
  else if (screens.game.classList.contains('active')) bgmAudio.play().catch(() => {});
});

// 念出動物名字：用瀏覽器內建語音，不用另外錄音
const speech = {
  voice: null,
  unlocked: false,
  supported: typeof window.speechSynthesis !== 'undefined' && typeof window.SpeechSynthesisUtterance !== 'undefined',
  pickVoice() {
    if (!this.supported) return;
    const voices = window.speechSynthesis.getVoices() || [];
    this.voice = voices.find(v => /zh[-_]TW/i.test(v.lang)) || voices.find(v => /^zh/i.test(v.lang)) || null;
  },
  // iOS 要在第一次點擊時先講一句（空的）才會放行之後的語音
  unlock() {
    if (!this.supported || this.unlocked) return;
    this.unlocked = true;
    try { const u = new SpeechSynthesisUtterance(''); u.volume = 0; window.speechSynthesis.speak(u); } catch (_) { /* 靜默 */ }
  },
  say(text) {
    if (!this.supported || isMuted()) return;
    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      if (this.voice) u.voice = this.voice;
      u.lang = this.voice ? this.voice.lang : 'zh-TW';
      u.rate = 0.9;
      u.pitch = 1.15;
      window.speechSynthesis.speak(u);
    } catch (_) { /* 不支援就算了 */ }
  },
  stop() { if (this.supported) try { window.speechSynthesis.cancel(); } catch (_) { /* 靜默 */ } }
};
if (speech.supported) {
  speech.pickVoice();
  if (window.speechSynthesis.addEventListener) window.speechSynthesis.addEventListener('voiceschanged', () => speech.pickVoice());
}
window.addEventListener('nickblog:mute-changed', (e) => { if (e.detail && e.detail.muted) speech.stop(); });

// ── scaleApp() ─────────────────────────────────────────────────────────────
// 設計稿是 1170×2532（直）/ 2532×1170（橫）。畫面依螢幕比例伸展：
// 短邊、長邊都不小於設計稿，再等比縮放剛好填滿螢幕，平板、電腦也不留白。
const BASE_SHORT = 1170, BASE_LONG = 2532;
function designSize(vw, vh) {
  const a = vw / vh;
  if (a <= 1) {
    const w = Math.max(BASE_SHORT, BASE_LONG * a);
    return { w, h: w / a, portrait: true };
  }
  const h = Math.max(BASE_SHORT, BASE_LONG / a);
  return { w: h * a, h, portrait: false };
}
function scaleApp() {
  const vw = window.visualViewport ? window.visualViewport.width  : window.innerWidth;
  const vh = window.visualViewport ? window.visualViewport.height : window.innerHeight;
  const d = designSize(vw, vh);
  const designW = Math.round(d.w), designH = Math.round(d.h);
  const scale = Math.min(vw / designW, vh / designH);

  const app = document.getElementById('app');
  app.style.width  = designW + 'px';
  app.style.height = designH + 'px';
  app.style.transformOrigin = 'top left';
  app.style.transform = `scale(${scale})`;
  app.style.position  = 'absolute';
  app.style.left = (vw - designW * scale) / 2 + 'px';
  app.style.top  = (vh - designH * scale) / 2 + 'px';
}

// ── Game config & state ────────────────────────────────────────────────────
const difficultyMap = {
  easy:   { grid: 2, numInTray: 4, snap: 0.5 },
  medium: { grid: 4, numInTray: 6, snap: 0.42 },
  hard:   { grid: 6, numInTray: 6, snap: 0.38 }
};
const DIFF_LABEL = { easy: '簡單', medium: '中等', hard: '困難' };

// 依完成秒數給星星：[三顆星以內, 兩顆星以內]，超過就是一顆星
const STAR_TIMES = { easy: [20, 45], medium: [90, 180], hard: [240, 480] };

const ANIMALS = [
  { file: 'assets/autumn_squirrel.png',   name: '秋天松鼠',   emoji: '🐿️' },
  { file: 'assets/winter_fox.png',        name: '雪地狐狸',   emoji: '🦊' },
  { file: 'assets/night_owl.png',         name: '夜晚貓頭鷹', emoji: '🦉' },
  { file: 'assets/river_beaver.png',      name: '河狸',       emoji: '🦫' },
  { file: 'assets/treehouse_raccoon.png', name: '樹屋浣熊',   emoji: '🦝' },
  { file: 'assets/spring_bunny.png',      name: '春天小兔',   emoji: '🐰' },
  { file: 'assets/tropical_parrot.png',   name: '熱帶鸚鵡',   emoji: '🦜' },
  { file: 'assets/savannah_leopard.png',  name: '草原花豹',   emoji: '🐆' },
  { file: 'assets/misty_moose.png',       name: '霧林麋鹿',   emoji: '🫎' },
  { file: 'assets/rainbow_lamb.png',      name: '彩虹小羊',   emoji: '🐑' },
  { file: 'assets/bamboo_panda.png',      name: '竹林熊貓',   emoji: '🐼' },
  { file: 'assets/crystal_wolf.png',      name: '水晶狼',     emoji: '🐺' },
  { file: 'assets/mushroom_mouse.png',    name: '蘑菇老鼠',   emoji: '🐭' },
  { file: 'assets/pond_otter.png',        name: '池塘水獺',   emoji: '🦦' },
  { file: 'assets/ruins_tiger.png',       name: '遺跡老虎',   emoji: '🐯' },
  { file: 'assets/frog.png',              name: '青蛙',       emoji: '🐸' },
  { file: 'assets/deer.png',              name: '小鹿',       emoji: '🦌' },
  { file: 'assets/bear.png',              name: '小熊',       emoji: '🐻' },
  { file: 'assets/hedgehog.png',          name: '刺蝟',       emoji: '🦔' },
  { file: 'assets/fox.png',               name: '狐狸',       emoji: '🦊' }
];
const localImages = ANIMALS.map(a => a.file);
const animalOf = (url) => ANIMALS.find(a => a.file === url) || { file: url, name: '動物朋友', emoji: '🐾' };

const state = {
  difficulty: 'easy',
  grid: 2,
  piecesPlaced: 0,
  piecesTotal: 4,
  timeElapsed: 0,
  timerInterval: null,
  timerRunning: false,
  imageUrl: '',
  lastImageUrl: '',
  gameToken: 0,        // 換局時遞增，讓還在載入的舊圖片失效
  timeouts: [],
  finished: false,
  lastActionAt: 0,
  lastResult: null,
  hintsUsed: 0,
  collectionReturn: 'menu'
};

// ── DOM ────────────────────────────────────────────────────────────────────
const screens = {
  menu: document.getElementById('screen-menu'),
  game: document.getElementById('screen-game'),
  collection: document.getElementById('screen-collection'),
  celebration: document.getElementById('screen-celebration')
};
const timerDisplay = document.getElementById('time-display');
const imgReference = document.getElementById('img-reference');
const zoomModal = document.getElementById('image-modal');
const enlargedImg = document.getElementById('enlarged-img');
const stage = document.getElementById('stage');
const stageLoading = document.getElementById('stage-loading');
const btnShuffle = document.getElementById('btn-shuffle');
const previewOverlay = document.getElementById('preview-overlay');
const previewImg = document.getElementById('preview-img');
const previewCountdown = document.getElementById('preview-countdown');
const toastEl = document.getElementById('toast');
const collectionGrid = document.getElementById('collection-grid');

function later(fn, ms) {
  const id = setTimeout(fn, ms);
  state.timeouts.push(id);
  return id;
}
function clearLater() {
  state.timeouts.forEach(clearTimeout);
  state.timeouts = [];
}

// ── three.js scene ─────────────────────────────────────────────────────────
const BOARD = 10;               // 拼圖板邊長（世界單位）
const FRAME_PAD = 0.45;         // 木框寬度
const FRAME = BOARD + FRAME_PAD * 2;
const FRAME_DEPTH = 0.3;
const BOARD_Z = FRAME_DEPTH + 0.01;   // 拼圖板表面
const TRAY_Z = 0.05;
const LIFT_Z = 2.4;             // 拖曳時浮起的高度
const KNOB_EXTENT = 1.5;        // 含凸耳時拼圖片的最大寬度 / 格子寬度
const DRAG_THRESHOLD_PX = 10;   // 手指移動超過這個距離才算拖曳，否則算點一下
const reduceMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(1);      // 我們自己用螢幕實際像素決定畫布大小
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.localClippingEnabled = true;   // 完成時的亮光只畫在拼圖板範圍內
renderer.setClearColor(0x000000, 0);
const canvas = renderer.domElement;
canvas.className = 'stage-canvas';
stage.insertBefore(canvas, stage.firstChild);

const scene = new THREE.Scene();
const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 100);
camera.position.set(0, 0, 50);
camera.lookAt(0, 0, 0);

const hemi = new THREE.HemisphereLight(0xffffff, 0xcfe3c8, 1.3);
hemi.position.set(0, 0, 1);
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xffffff, 1.5);
sun.position.set(-7, 10, 30);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.bias = -0.0008;
sun.shadow.normalBias = 0.02;
sun.shadow.radius = 3;
sun.shadow.camera.near = 1;
sun.shadow.camera.far = 90;
scene.add(sun, sun.target);

// 拼圖板：奶油色木框 + 淡綠底 + 半透明原圖提示 + 拼圖線
const boardGroup = new THREE.Group();
scene.add(boardGroup);

function roundedRectShape(w, h, r) {
  const s = new THREE.Shape();
  const x = -w / 2, y = -h / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y);
  s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + h - r);
  s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h);
  s.quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r);
  s.quadraticCurveTo(x, y, x + r, y);
  return s;
}

const frameMesh = new THREE.Mesh(
  new THREE.ExtrudeGeometry(roundedRectShape(FRAME, FRAME, 0.55), {
    depth: FRAME_DEPTH - 0.08, bevelEnabled: true, bevelThickness: 0.04, bevelSize: 0.08, bevelOffset: -0.08, bevelSegments: 3, curveSegments: 10
  }).translate(0, 0, 0.04),
  new THREE.MeshStandardMaterial({ color: 0xfff6e0, roughness: 0.85 })
);
frameMesh.receiveShadow = true;
boardGroup.add(frameMesh);

const insetMesh = new THREE.Mesh(
  new THREE.PlaneGeometry(BOARD, BOARD),
  new THREE.MeshStandardMaterial({ color: 0xdcebd6, roughness: 1 })
);
insetMesh.position.z = BOARD_Z;
insetMesh.receiveShadow = true;
boardGroup.add(insetMesh);

const ghostMaterial = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.22, depthWrite: false });
const ghostMesh = new THREE.Mesh(new THREE.PlaneGeometry(BOARD, BOARD), ghostMaterial);
ghostMesh.position.z = BOARD_Z + 0.002;
boardGroup.add(ghostMesh);

const outlineMaterial = new THREE.LineBasicMaterial({ color: 0x4f7d52, transparent: true, opacity: 0.35, depthWrite: false, vertexColors: true });
let outlineMesh = null;
let seamEdges = [];   // 每條內部接縫：{ start, count, a, b, alpha, tw }，兩邊都拼好就淡掉

// 完成時蓋上一張完整的圖，看起來像一整張畫（拼圖片的斜角接縫就看不到了）
const seamlessMaterial = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false });
const seamlessMesh = new THREE.Mesh(new THREE.PlaneGeometry(BOARD, BOARD), seamlessMaterial);
seamlessMesh.visible = false;
seamlessMesh.renderOrder = 4;
boardGroup.add(seamlessMesh);

// 目標提示：拖到正確位置附近時亮起、太久沒動作時閃爍
const highlightMaterial = new THREE.MeshBasicMaterial({ color: 0xffd54f, transparent: true, opacity: 0, depthWrite: false });
const highlightMesh = new THREE.Mesh(new THREE.BufferGeometry(), highlightMaterial);
highlightMesh.position.z = BOARD_Z + 0.004;
highlightMesh.visible = false;
boardGroup.add(highlightMesh);
let highlightPiece = null;
let highlightMode = null;   // 'near' | 'wrong' | 'hint'
let hintUntil = 0;

// 托盤底板
const trayMaterial = new THREE.MeshStandardMaterial({ color: 0xffffff, transparent: true, opacity: 0.55, roughness: 1 });
const trayMesh = new THREE.Mesh(new THREE.BufferGeometry(), trayMaterial);
trayMesh.receiveShadow = true;
scene.add(trayMesh);

// ── Jigsaw geometry ────────────────────────────────────────────────────────
// 一條拼圖邊的凸耳曲線（u: 沿邊 0→1，v: 垂直方向，以格子寬度為單位）
const KNOB = [
  [[0.34, 0.00], [0.42, 0.02], [0.40, 0.08]],
  [[0.36, 0.16], [0.39, 0.25], [0.50, 0.25]],
  [[0.61, 0.25], [0.64, 0.16], [0.60, 0.08]],
  [[0.58, 0.02], [0.66, 0.00], [1.00, 0.00]]
];
const SAMPLES_PER_SEG = 7;

function cubic(a, b, c, d, t) {
  const it = 1 - t;
  return it * it * it * a + 3 * it * it * t * b + 3 * it * t * t * c + t * t * t * d;
}

// 回傳從 (ax,ay) 到 (bx,by) 的點列（含兩端）；sign=0 是平邊
function edgePoints(ax, ay, bx, by, sign, jitter) {
  if (!sign) return [[ax, ay], [bx, by]];
  const dx = bx - ax, dy = by - ay;
  const nx = -dy, ny = dx;            // 左手法線，長度等於邊長
  const pts = [[ax, ay]];
  let prev = [0, 0];
  for (const [c1, c2, end] of KNOB) {
    for (let i = 1; i <= SAMPLES_PER_SEG; i++) {
      const t = i / SAMPLES_PER_SEG;
      let u = cubic(prev[0], c1[0], c2[0], end[0], t);
      const v = cubic(prev[1], c1[1], c2[1], end[1], t);
      u += jitter * 4 * u * (1 - u);  // 讓每個凸耳位置稍微不同，比較自然
      pts.push([ax + u * dx + v * sign * nx, ay + u * dy + v * sign * ny]);
    }
    prev = end;
  }
  return pts;
}

function randomSign() { return Math.random() < 0.5 ? -1 : 1; }
function randomJitter() { return (Math.random() - 0.5) * 0.12; }

// 建立整盤的邊：h[r][c] 是第 r 列上緣（左→右），v[r][c] 是第 c 行左緣（下→上）
function buildEdges(grid) {
  const s = BOARD / grid;
  const half = BOARD / 2;
  const h = [], v = [];
  for (let r = 0; r <= grid; r++) {
    h[r] = [];
    const y = half - r * s;
    for (let c = 0; c < grid; c++) {
      const x0 = -half + c * s;
      const inner = r > 0 && r < grid;
      h[r][c] = edgePoints(x0, y, x0 + s, y, inner ? randomSign() : 0, randomJitter());
    }
  }
  for (let r = 0; r < grid; r++) {
    v[r] = [];
    const yTop = half - r * s;
    for (let c = 0; c <= grid; c++) {
      const x = -half + c * s;
      const inner = c > 0 && c < grid;
      v[r][c] = edgePoints(x, yTop - s, x, yTop, inner ? randomSign() : 0, randomJitter());
    }
  }
  return { h, v };
}

// 拼圖片輪廓（逆時針）：下緣 → 右緣 → 上緣(反向) → 左緣(反向)
function pieceContour(edges, r, c) {
  const parts = [
    edges.h[r + 1][c],
    edges.v[r][c + 1],
    edges.h[r][c].slice().reverse(),
    edges.v[r][c].slice().reverse()
  ];
  const pts = [];
  parts.forEach((p, i) => pts.push(...(i === 0 ? p : p.slice(1))));
  pts.pop(); // 最後一點等於起點
  return pts;
}

// 正面 UV 直接用拼圖板座標換算，讓每片顯示原圖對應的位置
const boardUV = {
  generateTopUV(geometry, vertices, a, b, c) {
    return [a, b, c].map(i => new THREE.Vector2(vertices[i * 3] / BOARD + 0.5, vertices[i * 3 + 1] / BOARD + 0.5));
  },
  generateSideWallUV() {
    return [new THREE.Vector2(), new THREE.Vector2(), new THREE.Vector2(), new THREE.Vector2()];
  }
};


// ── Pieces ─────────────────────────────────────────────────────────────────
// 每片拼圖是 root（位置、縮放、擺動）裡面放 mesh（拼圖方向）
let pieces = [];            // 全部拼圖片
let pool = [];              // 還沒放進托盤的（從尾端取出）
let traySlots = [];         // 托盤格子 → piece | null
let pieceFaceMaterial = null;
const pieceSideMaterial = new THREE.MeshStandardMaterial({ color: 0xf7ecd2, roughness: 0.6 });

// 紙板紋理：很淡的凹凸，讓正面在光線下有紙的質感
const paperTexture = (() => {
  const N = 32;
  const data = new Uint8Array(N * N * 4);
  for (let i = 0; i < N * N; i++) {
    const v = 110 + Math.floor(Math.random() * 90);
    data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = v;
    data[i * 4 + 3] = 255;
  }
  const tex = new THREE.DataTexture(data, N, N, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.repeat.set(4, 4);
  tex.needsUpdate = true;
  return tex;
})();
let currentTexture = null;
let layout = null;

const rotOf = (p) => ((p.turns % 4) + 4) % 4;   // 0 = 方向正確

function createPieces(texture) {
  const grid = state.grid;
  const s = BOARD / grid;
  const edges = buildEdges(grid);
  // 正面受光：拿起、傾斜、被影子遮到時亮度會變；emissive 補一點亮度，讓原圖顏色不會變暗
  pieceFaceMaterial = new THREE.MeshStandardMaterial({
    map: texture, emissiveMap: texture, emissive: 0xffffff, emissiveIntensity: 0.18,
    roughness: 0.55, metalness: 0, bumpMap: paperTexture, bumpScale: 0.015
  });
  const bevel = s * 0.028;
  const rotate = state.difficulty === 'hard';

  for (let r = 0; r < grid; r++) {
    for (let c = 0; c < grid; c++) {
      const contour = pieceContour(edges, r, c);
      const shape = new THREE.Shape(contour.map(([x, y]) => new THREE.Vector2(x, y)));
      const cx = -BOARD / 2 + (c + 0.5) * s;
      const cy = BOARD / 2 - (r + 0.5) * s;
      const geometry = new THREE.ExtrudeGeometry(shape, {
        depth: s * 0.1,
        bevelEnabled: true,
        bevelThickness: bevel,
        bevelSize: bevel,
        bevelOffset: -bevel,      // 斜角往內收，相鄰拼圖不會重疊
        bevelSegments: 2,
        UVGenerator: boardUV
      });
      geometry.translate(-cx, -cy, bevel);   // 中心移到原點、底部貼齊 z=0
      geometry.computeBoundingSphere();

      const mesh = new THREE.Mesh(geometry, [pieceFaceMaterial, pieceSideMaterial]);
      mesh.castShadow = true;
      const root = new THREE.Group();
      root.visible = false;
      root.add(mesh);
      scene.add(root);

      // 困難模式：大部分拼圖一開始轉了 90°/180°/270°
      const turns = rotate && Math.random() < 0.85 ? 1 + Math.floor(Math.random() * 3) : 0;
      mesh.rotation.z = -turns * Math.PI / 2;

      const piece = {
        r, c, root, mesh, shape, local: new THREE.Vector2(cx, cy),
        slot: -1, status: 'pool', anim: null, settle: null, spin: null, turns,
        border: r === 0 || c === 0 || r === grid - 1 || c === grid - 1
      };
      mesh.userData.piece = piece;
      pieces.push(piece);
    }
  }

  // 拼圖線（只畫內部的凹凸邊，外框由木框表現）
  const segs = [];
  seamEdges = [];
  const pushEdge = (pts, a, b) => {
    const start = segs.length / 3;
    for (let i = 0; i < pts.length - 1; i++) segs.push(pts[i][0], pts[i][1], 0, pts[i + 1][0], pts[i + 1][1], 0);
    seamEdges.push({ start, count: segs.length / 3 - start, a, b, alpha: 1, tw: null });
  };
  for (let r = 1; r < grid; r++) for (let c = 0; c < grid; c++) pushEdge(edges.h[r][c], (r - 1) * grid + c, r * grid + c);
  for (let r = 0; r < grid; r++) for (let c = 1; c < grid; c++) pushEdge(edges.v[r][c], r * grid + c - 1, r * grid + c);
  const lineGeo = new THREE.BufferGeometry();
  lineGeo.setAttribute('position', new THREE.Float32BufferAttribute(segs, 3));
  lineGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(segs.length / 3 * 4).fill(1), 4));
  outlineMesh = new THREE.LineSegments(lineGeo, outlineMaterial);
  outlineMesh.position.z = BOARD_Z + 0.003;
  boardGroup.add(outlineMesh);

  ghostMaterial.map = texture;
  ghostMaterial.needsUpdate = true;
  ghostMesh.visible = true;

  // 外框片先出：托盤從 pool 尾端取，所以外框片放在後面
  pool = shuffle(pieces.filter(p => !p.border)).concat(shuffle(pieces.filter(p => p.border)));
}

function disposeGame() {
  cancelDrag();
  clearHighlight();
  hideToast();
  tweens.clear();
  shineMesh.visible = false;
  seamlessMesh.visible = false;
  seamlessMaterial.map = null;
  seamEdges = [];
  particles.forEach(p => { scene.remove(p.points); p.points.geometry.dispose(); p.points.material.dispose(); });
  particles = [];
  pieces.forEach(p => { p.root.removeFromParent(); p.mesh.geometry.dispose(); });
  pieces = [];
  pool = [];
  traySlots = [];
  if (outlineMesh) { outlineMesh.visible = true; boardGroup.remove(outlineMesh); outlineMesh.geometry.dispose(); outlineMesh = null; }
  if (pieceFaceMaterial) { pieceFaceMaterial.dispose(); pieceFaceMaterial = null; }
  ghostMaterial.map = null;
  if (currentTexture) { currentTexture.dispose(); currentTexture = null; }
  boardGroup.scale.setScalar(1);
  requestRender();
}

// Fisher–Yates 洗牌（原本的 sort(random) 分布不均）
function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// ── Layout ─────────────────────────────────────────────────────────────────
function computeLayout() {
  const w = Math.max(1, stage.clientWidth);
  const h = Math.max(1, stage.clientHeight);
  const aspect = w / h;
  const portrait = aspect < 1;
  const M = 0.35;                         // 外圍留白
  const hasShuffle = btnShuffle.style.display !== 'none';
  const shuffleReservePx = hasShuffle ? 170 : 0;
  let viewW, viewH, boardX, boardY, tray;

  if (portrait) {
    viewW = FRAME + M * 2;
    viewH = viewW / aspect;
    const minTray = FRAME * 0.42 + (shuffleReservePx / h) * viewH;
    if (viewH < FRAME + M * 3 + minTray) { viewH = FRAME + M * 3 + minTray; viewW = viewH * aspect; }
    boardX = 0;
    boardY = viewH / 2 - M - FRAME / 2;
    const top = boardY - FRAME / 2 - M;
    const bottom = -viewH / 2 + M + (shuffleReservePx / h) * viewH;
    tray = { cx: 0, cy: (top + bottom) / 2, w: Math.min(viewW - M * 2, FRAME + 1.5), h: top - bottom };
  } else {
    viewH = FRAME + M * 2;
    viewW = viewH * aspect;
    const minTray = FRAME * 0.5;
    if (viewW < FRAME + M * 3 + minTray) { viewW = FRAME + M * 3 + minTray; viewH = viewW / aspect; }
    boardX = -viewW / 2 + M + FRAME / 2;
    boardY = 0;
    const left = boardX + FRAME / 2 + M;
    const right = viewW / 2 - M;
    const top = viewH / 2 - M;
    const bottom = -viewH / 2 + M + (shuffleReservePx / h) * viewH;
    tray = { cx: (left + right) / 2, cy: (top + bottom) / 2, w: right - left, h: top - bottom };
  }

  // 托盤格子：選讓拼圖片最大的欄列數
  const n = difficultyMap[state.difficulty].numInTray;
  let best = { cols: 1, rows: n, cell: 0 };
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    const cell = Math.min(tray.w / cols, tray.h / rows);
    if (cell > best.cell) best = { cols, rows, cell };
  }
  const s = BOARD / state.grid;
  const trayScale = Math.min((best.cell * 0.9) / (s * KNOB_EXTENT), 1.8);
  const slots = [];
  for (let i = 0; i < n; i++) {
    const row = Math.floor(i / best.cols);
    const col = i % best.cols;
    const inRow = Math.min(best.cols, n - row * best.cols);   // 最後一排置中
    const x = tray.cx + (col - (inRow - 1) / 2) * best.cell;
    const y = tray.cy + ((best.rows - 1) / 2 - row) * best.cell;
    slots.push(new THREE.Vector2(x, y));
  }

  return { w, h, viewW, viewH, board: new THREE.Vector2(boardX, boardY), tray, slots, cell: best.cell, trayScale, portrait };
}

function applyLayout() {
  layout = computeLayout();
  const { viewW, viewH } = layout;
  camera.left = -viewW / 2; camera.right = viewW / 2;
  camera.top = viewH / 2;   camera.bottom = -viewH / 2;
  camera.updateProjectionMatrix();

  const ext = Math.max(viewW, viewH) * 0.65;
  Object.assign(sun.shadow.camera, { left: -ext, right: ext, top: ext, bottom: -ext });
  sun.shadow.camera.updateProjectionMatrix();

  boardGroup.position.set(layout.board.x, layout.board.y, 0);

  const t = layout.tray;
  trayMesh.geometry.dispose();
  trayMesh.geometry = new THREE.ShapeGeometry(roundedRectShape(t.w + 0.3, t.h + 0.3, 0.6), 8);
  trayMesh.position.set(t.cx, t.cy, 0);

  // 已放好的、托盤中的拼圖直接就定位
  pieces.forEach(p => {
    if (p.status === 'locked') { stopAnim(p); p.root.position.set(homeX(p), homeY(p), BOARD_Z); }
    else if (p.status === 'tray') { stopAnim(p); placeInSlot(p, false); }
  });

  // 換一批按鈕放在托盤正下方
  const leftPct = ((t.cx + viewW / 2) / viewW) * 100;
  btnShuffle.style.left = leftPct + '%';

  resizeRenderer();
  buildForest();
}

function resizeRenderer() {
  const rect = stage.getBoundingClientRect();    // 含 scaleApp 的縮放，是螢幕上真正的大小
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const bw = Math.max(1, Math.round(rect.width * dpr));
  const bh = Math.max(1, Math.round(rect.height * dpr));
  const size = renderer.getSize(new THREE.Vector2());
  if (size.x !== bw || size.y !== bh) renderer.setSize(bw, bh, false);
  requestRender();
}

const homeX = (p) => layout.board.x + p.local.x;
const homeY = (p) => layout.board.y + p.local.y;
const pxPerUnit = () => renderer.getSize(new THREE.Vector2()).y / layout.viewH;

// ── Tweens & render loop ───────────────────────────────────────────────────
const tweens = new Set();
let needsRender = true;
let now = performance.now();
let ambientLast = 0;
const requestRender = () => { needsRender = true; };

const ease = {
  outCubic: t => 1 - Math.pow(1 - t, 3),
  outBack: t => { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2); },
  inOutSine: t => -(Math.cos(Math.PI * t) - 1) / 2
};

function tween({ duration, delay = 0, easing = ease.outCubic, update, done }) {
  const t = { start: now + delay * 1000, duration: duration * 1000, easing, update, done };
  tweens.add(t);
  requestRender();
  return t;
}

function stopAnim(p) {
  if (p.anim) { tweens.delete(p.anim); p.anim = null; }
}

function animatePiece(p, x, y, z, scale, duration, easing = ease.outCubic, done, delay = 0) {
  stopAnim(p);
  const m = p.root;
  const from = { x: m.position.x, y: m.position.y, z: m.position.z, s: m.scale.x };
  p.anim = tween({
    duration, delay, easing,
    update: k => {
      m.position.set(from.x + (x - from.x) * k, from.y + (y - from.y) * k, from.z + (z - from.z) * k);
      m.scale.setScalar(from.s + (scale - from.s) * k);
    },
    done: () => { p.anim = null; if (done) done(); }
  });
}

// 放開拼圖後像彈簧一樣擺回平穩（kick 是最少要晃的幅度）
function stopSettle(p) {
  if (p.settle) { tweens.delete(p.settle); p.settle = null; }
}
function settle(p, kick = 0) {
  stopSettle(p);
  const R = p.root;
  const x0 = R.rotation.x, y0 = R.rotation.y;
  let z0 = R.rotation.z;
  if (Math.abs(z0) < kick) z0 = kick * (z0 < 0 ? -1 : 1);
  if (Math.abs(x0) + Math.abs(y0) + Math.abs(z0) < 0.002) { R.rotation.set(0, 0, 0); return; }
  const D = 0.9;
  p.settle = tween({
    duration: D, easing: t => t,
    update: k => {
      const tt = k * D;
      const a = Math.exp(-tt * 5) * Math.cos(tt * 15);
      R.rotation.set(x0 * a, y0 * a, z0 * a);
    },
    done: () => { R.rotation.set(0, 0, 0); p.settle = null; }
  });
}

function loop(t) {
  requestAnimationFrame(loop);
  const dt = Math.min(0.05, (t - now) / 1000);
  now = t;
  if (!screens.game.classList.contains('active')) return;

  for (const tw of tweens) {
    if (now < tw.start) continue;
    const k = Math.min(1, (now - tw.start) / tw.duration);
    tw.update(tw.easing(k));
    if (k >= 1) { tweens.delete(tw); if (tw.done) tw.done(); }
  }

  updateDrag(dt);
  updateParticles(dt);
  updateHighlight();

  // 森林背景約 30fps 更新就夠了
  let ambientDue = false;
  if (!reduceMotion && forestTrees.length && now - ambientLast > 33) {
    ambientLast = now;
    updateForest(now / 1000, dt);
    ambientDue = true;
  }

  if (needsRender || ambientDue || tweens.size || drag || particles.length || highlightMesh.visible) {
    renderer.render(scene, camera);
    needsRender = false;
  }
}
requestAnimationFrame(loop);

// ── Tray ───────────────────────────────────────────────────────────────────
function placeInSlot(p, animate) {
  const slot = layout.slots[p.slot];
  if (!slot) return;
  if (animate) animatePiece(p, slot.x, slot.y, TRAY_Z, layout.trayScale, 0.35, ease.outBack);
  else { p.root.position.set(slot.x, slot.y, TRAY_Z); p.root.scale.setScalar(layout.trayScale); }
}

function fillTray() {
  const n = difficultyMap[state.difficulty].numInTray;
  let delay = 0;
  for (let i = 0; i < n; i++) {
    if (traySlots[i] || pool.length === 0) continue;
    const p = pool.pop();
    traySlots[i] = p;
    p.slot = i;
    p.status = 'tray';
    p.root.visible = true;
    const slot = layout.slots[i];
    p.root.position.set(slot.x, slot.y, TRAY_Z);
    p.root.scale.setScalar(0.01);
    p.root.rotation.set(0, 0, 0);
    animatePiece(p, slot.x, slot.y, TRAY_Z, layout.trayScale, 0.4, ease.outBack, null, delay);
    later(() => sfx.pop(), delay * 1000);
    delay += 0.06;
  }
  requestRender();
}

// 換一批：托盤裡的拼圖放回 pool 最前面，下一批才會是真的新拼圖
function shuffleBatch() {
  if (drag || press) return;
  const inTray = traySlots.filter(Boolean);
  if (inTray.length === 0 || pool.length === 0) return;
  state.lastActionAt = now;
  clearHighlight();
  inTray.forEach(p => {
    p.status = 'pool';
    p.slot = -1;
    stopAnim(p);
    stopSettle(p);
    p.root.visible = false;
  });
  traySlots = [];
  pool = shuffle(inTray).concat(pool);
  fillTray();
}

// ── Pointer: 點一下 / 拖曳 ─────────────────────────────────────────────────
const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();
let press = null;  // 按下但還沒移動：{ piece, pointerId, cx, cy, world, pointerType }
let drag = null;   // { piece, pointerId, pointer, offset, targetOffset, prev, vel }

function pointerToWorld(e) {
  const rect = canvas.getBoundingClientRect();
  const u = (e.clientX - rect.left) / rect.width;
  const v = (e.clientY - rect.top) / rect.height;
  ndc.set(u * 2 - 1, -(v * 2 - 1));
  return new THREE.Vector2(camera.left + u * (camera.right - camera.left), camera.top - v * (camera.top - camera.bottom));
}

function pickTrayPiece(world) {
  const candidates = traySlots.filter(Boolean).map(p => p.mesh);
  scene.updateMatrixWorld();
  raycaster.setFromCamera(ndc, camera);
  const hit = raycaster.intersectObjects(candidates, false)[0];
  if (hit) return hit.object.userData.piece;
  // 小手指不一定點得準：點在格子範圍內就算拿到
  let bestP = null, bestD = Infinity;
  traySlots.forEach(p => {
    if (!p) return;
    const slot = layout.slots[p.slot];
    const d = Math.max(Math.abs(world.x - slot.x), Math.abs(world.y - slot.y));
    if (d < layout.cell * 0.5 && d < bestD) { bestD = d; bestP = p; }
  });
  return bestP;
}

// 按下時拼圖微微浮起放大，讓孩子知道拿到了
function pressLift(p, down) {
  const slot = layout.slots[p.slot];
  if (!slot || p.status !== 'tray') return;
  animatePiece(p, slot.x, slot.y, TRAY_Z + (down ? 0.3 : 0), layout.trayScale * (down ? 1.1 : 1), down ? 0.12 : 0.2, down ? ease.outCubic : ease.outBack);
}

canvas.addEventListener('pointerdown', (e) => {
  if (press || drag || state.finished || !pieces.length) return;
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  const world = pointerToWorld(e);
  const p = pickTrayPiece(world);
  if (!p) return;
  e.preventDefault();
  sfx.init();
  press = { piece: p, pointerId: e.pointerId, cx: e.clientX, cy: e.clientY, world, pointerType: e.pointerType };
  try { canvas.setPointerCapture(e.pointerId); } catch (_) { /* 某些瀏覽器不支援 */ }
  pressLift(p, true);
  clearHighlight();
  state.lastActionAt = now;
});

canvas.addEventListener('pointermove', (e) => {
  if (drag && e.pointerId === drag.pointerId) {
    drag.pointer = pointerToWorld(e);
    requestRender();
  } else if (press && e.pointerId === press.pointerId) {
    if (Math.hypot(e.clientX - press.cx, e.clientY - press.cy) > DRAG_THRESHOLD_PX) startDrag(pointerToWorld(e));
  }
});

canvas.addEventListener('pointerup', (e) => {
  if (drag && e.pointerId === drag.pointerId) {
    // 放開時以手指位置為準（拼圖可能還在追手指），比較好放
    drag.pointer = pointerToWorld(e);
    drag.piece.root.position.x = drag.pointer.x + drag.offset.x;
    drag.piece.root.position.y = drag.pointer.y + drag.offset.y;
    releaseDrag();
  } else if (press && e.pointerId === press.pointerId) {
    const p = press.piece;
    press = null;
    tapPiece(p);
  }
});
canvas.addEventListener('pointercancel', (e) => {
  if (drag && e.pointerId === drag.pointerId) {
    const p = drag.piece;
    drag = null;
    clearHighlight();
    returnToTray(p);
  } else if (press && e.pointerId === press.pointerId) {
    const p = press.piece;
    press = null;
    pressLift(p, false);
  }
});
canvas.addEventListener('contextmenu', e => e.preventDefault());

function startDrag(world) {
  const p = press.piece;
  const startWorld = press.world;
  const pointerType = press.pointerType;
  const pointerId = press.pointerId;
  press = null;
  sfx.grab();
  stopAnim(p);
  stopSettle(p);
  p.status = 'drag';
  traySlots[p.slot] = null;
  const R = p.root;
  // 用按下時的位置算位移，拼圖不會突然跳到手指下
  const offset = new THREE.Vector2(R.position.x - startWorld.x, R.position.y - startWorld.y);
  // 觸控時把拼圖放在手指上方一點，才不會被手指擋住
  const s = BOARD / state.grid;
  const targetOffset = new THREE.Vector2(0, pointerType === 'touch' ? s * 0.55 : 0);
  drag = {
    piece: p, pointerId, pointer: world, offset, targetOffset,
    prev: new THREE.Vector2(R.position.x, R.position.y), vel: new THREE.Vector2()
  };
  requestRender();
}

function tapPiece(p) {
  if (p.status !== 'tray') return;
  state.lastActionAt = now;
  if (state.difficulty === 'hard') {
    rotatePiece(p);
    pressLift(p, false);
  } else {
    hopPiece(p);
  }
}

// 困難模式：點一下順時針轉 90°
function rotatePiece(p) {
  p.turns++;
  sfx.rotate();
  const m = p.mesh;
  if (p.spin) tweens.delete(p.spin);
  const from = m.rotation.z;
  const to = -p.turns * Math.PI / 2;
  p.spin = tween({
    duration: 0.28, easing: ease.outBack,
    update: k => { m.rotation.z = from + (to - from) * k; },
    done: () => { m.rotation.z = to; p.spin = null; }
  });
}

// 其他難度：點一下拼圖跳一下
function hopPiece(p) {
  stopAnim(p);
  const slot = layout.slots[p.slot];
  const R = p.root;
  const s0 = R.scale.x, ts = layout.trayScale;
  sfx.pop();
  p.anim = tween({
    duration: 0.4, easing: t => t,
    update: k => {
      R.position.set(slot.x, slot.y, TRAY_Z + Math.sin(k * Math.PI) * 0.8);
      R.scale.setScalar(s0 + (ts - s0) * ease.outCubic(k));
      R.rotation.z = Math.sin(k * Math.PI * 2) * 0.12 * (1 - k);
    },
    done: () => { p.anim = null; R.rotation.z = 0; }
  });
}

const clamp = (v, a) => Math.max(-a, Math.min(a, v));

function updateDrag(dt) {
  if (!drag || dt <= 0) return;
  const p = drag.piece;
  const R = p.root;
  const k = 1 - Math.pow(0.0005, dt);          // 平滑跟隨（與更新率無關）
  drag.offset.lerp(drag.targetOffset, k);
  const x = drag.pointer.x + drag.offset.x;
  const y = drag.pointer.y + drag.offset.y;
  R.position.set(x, y, R.position.z + (LIFT_Z - R.position.z) * k);
  R.scale.setScalar(R.scale.x + (1.04 - R.scale.x) * k);

  // 依拖曳速度讓拼圖傾斜、像被捏著一樣左右擺
  const vk = 1 - Math.pow(0.002, dt);
  drag.vel.x += ((x - drag.prev.x) / dt - drag.vel.x) * vk;
  drag.vel.y += ((y - drag.prev.y) / dt - drag.vel.y) * vk;
  drag.prev.set(x, y);
  R.rotation.set(
    clamp(-drag.vel.y * 0.035, 0.45),
    clamp(drag.vel.x * 0.035, 0.45),
    clamp(-drag.vel.x * 0.03, 0.35)
  );

  // 靠近正確位置時，目標格子亮起；方向不對時變橘色
  const near = Math.hypot(x - homeX(p), y - homeY(p)) < snapDistance();
  const mode = near ? (rotOf(p) === 0 ? 'near' : 'wrong') : null;
  if (mode && highlightMode !== mode) setHighlight(p, mode);
  else if (!mode && (highlightMode === 'near' || highlightMode === 'wrong')) clearHighlight();
}

function snapDistance() {
  return (BOARD / state.grid) * difficultyMap[state.difficulty].snap;
}

function releaseDrag() {
  const p = drag.piece;
  const dx = p.root.position.x - homeX(p);
  const dy = p.root.position.y - homeY(p);
  if (canvas.hasPointerCapture && drag.pointerId != null && canvas.hasPointerCapture(drag.pointerId)) canvas.releasePointerCapture(drag.pointerId);
  drag = null;
  clearHighlight();
  state.lastActionAt = now;
  const near = Math.hypot(dx, dy) < snapDistance();
  if (near && rotOf(p) === 0) lockPiece(p);
  else {
    if (near) toast('轉一轉方向再放 ↻');
    sfx.drop();
    returnToTray(p);
  }
}

function cancelDrag() {
  press = null;
  if (!drag) return;
  if (drag.pointerId != null && canvas.hasPointerCapture(drag.pointerId)) canvas.releasePointerCapture(drag.pointerId);
  drag = null;
}

function returnToTray(p) {
  p.status = 'tray';
  traySlots[p.slot] = p;
  const slot = layout.slots[p.slot];
  settle(p, 0.12);   // 輕輕晃一下再回去，不用錯誤音效
  animatePiece(p, slot.x, slot.y, TRAY_Z, layout.trayScale, 0.45, ease.outBack);
}

function lockPiece(p) {
  p.status = 'locked';
  traySlots[p.slot] = null;
  p.slot = -1;
  sfx.snap();
  fadeSeams(p);
  settle(p, 0);
  animatePiece(p, homeX(p), homeY(p), BOARD_Z, 1, 0.22, ease.outCubic, () => {
    // 放好時輕彈一下
    const R = p.root;
    p.anim = tween({ duration: 0.25, easing: t => t, update: k => { R.scale.setScalar(1 + Math.sin(k * Math.PI) * 0.06); }, done: () => { R.scale.setScalar(1); p.anim = null; } });
    burst(homeX(p), homeY(p));
  });
  state.piecesPlaced++;
  if (state.piecesPlaced === state.piecesTotal) later(win, 350);
  else later(fillTray, 250);
}

// 拼好的地方接縫線慢慢淡掉
function setSeamAlpha(e, a) {
  e.alpha = a;
  const col = outlineMesh.geometry.attributes.color;
  for (let i = e.start; i < e.start + e.count; i++) col.array[i * 4 + 3] = a;
  col.needsUpdate = true;
}
function fadeSeams(p) {
  if (!outlineMesh) return;
  const idx = p.r * state.grid + p.c;
  seamEdges.forEach(e => {
    const other = e.a === idx ? e.b : e.b === idx ? e.a : -1;
    if (other < 0 || pieces[other].status !== 'locked' || e.tw || e.alpha === 0) return;
    e.tw = tween({ duration: 0.8, delay: 0.25, easing: ease.inOutSine, update: k => setSeamAlpha(e, 1 - k), done: () => { e.tw = null; } });
  });
}

// ── Highlight & idle hint ──────────────────────────────────────────────────
function setHighlight(p, mode) {
  highlightMesh.geometry.dispose();
  highlightMesh.geometry = new THREE.ShapeGeometry(p.shape);
  highlightMesh.visible = true;
  highlightPiece = p;
  highlightMode = mode;
  if (mode === 'hint') hintUntil = now + 2600;
  requestRender();
}

function clearHighlight() {
  highlightMesh.visible = false;
  highlightMaterial.opacity = 0;
  highlightPiece = null;
  highlightMode = null;
  requestRender();
}

// 提示一片拼圖該放哪裡；manual = 玩家按了 💡（困難模式會順便把方向轉正）
function showHint(manual) {
  const candidates = traySlots.filter(p => p && !p.anim);
  if (!candidates.length) return null;
  const p = candidates[Math.floor(Math.random() * candidates.length)];
  setHighlight(p, 'hint');
  stopSettle(p);
  const R = p.root;
  p.settle = tween({ duration: 0.8, easing: t => t, update: k => { R.rotation.z = Math.sin(k * Math.PI * 4) * 0.15 * (1 - k); }, done: () => { R.rotation.z = 0; p.settle = null; } });
  if (manual && rotOf(p) !== 0) {
    const m = p.mesh;
    if (p.spin) tweens.delete(p.spin);
    p.turns += 4 - rotOf(p);
    const from = m.rotation.z, to = -p.turns * Math.PI / 2;
    p.spin = tween({ duration: 0.5, easing: ease.outBack, update: k => { m.rotation.z = from + (to - from) * k; }, done: () => { m.rotation.z = to; p.spin = null; } });
  }
  return p;
}

function useHint() {
  if (!pieces.length || state.finished || !state.timerRunning || drag || press) return;
  if (highlightMode === 'hint') return;
  if (!showHint(true)) return;
  state.hintsUsed++;
  state.lastActionAt = now;
  sfx.shine();
}

function updateHighlight() {
  // 太久沒有動作：提示一片拼圖該放哪裡
  if (!highlightMode && !drag && !press && !state.finished && pieces.length && state.timerRunning && now - state.lastActionAt > 15000) {
    if (showHint(false)) state.lastActionAt = now;
  }
  if (!highlightMesh.visible) return;
  if (highlightMode === 'near') {
    highlightMaterial.color.setHex(0xfff59d);
    highlightMaterial.opacity = 0.45 + Math.sin(now / 120) * 0.1;
  } else if (highlightMode === 'wrong') {
    highlightMaterial.color.setHex(0xffab6e);
    highlightMaterial.opacity = 0.4 + Math.sin(now / 90) * 0.12;
  } else if (highlightMode === 'hint') {
    highlightMaterial.color.setHex(0xffc107);
    highlightMaterial.opacity = 0.25 + Math.sin(now / 160) * 0.25;
    if (now > hintUntil) clearHighlight();
  }
}

// ── Sparkles ───────────────────────────────────────────────────────────────
let particles = [];
const sparkleTexture = (() => {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.25, 'rgba(255,240,160,0.9)');
  grad.addColorStop(1, 'rgba(255,200,60,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
})();

function burst(x, y, count = 16, spread = 1) {
  const s = BOARD / state.grid;
  const positions = new Float32Array(count * 3);
  const velocities = [];
  for (let i = 0; i < count; i++) {
    positions[i * 3] = x; positions[i * 3 + 1] = y; positions[i * 3 + 2] = BOARD_Z + 0.5;
    const a = (i / count) * Math.PI * 2 + Math.random() * 0.4;
    const sp = (1.8 + Math.random() * 1.6) * Math.min(1, s / 2.5 + 0.4) * spread;
    velocities.push(Math.cos(a) * sp, Math.sin(a) * sp);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  const mat = new THREE.PointsMaterial({
    map: sparkleTexture, size: Math.max(8, 0.45 * pxPerUnit()), transparent: true, depthWrite: false,
    blending: THREE.AdditiveBlending, opacity: 1
  });
  const points = new THREE.Points(geo, mat);
  scene.add(points);
  particles.push({ points, velocities, life: 0, maxLife: 0.75 });
}

function updateParticles(dt) {
  if (!particles.length) return;
  particles = particles.filter(p => {
    p.life += dt;
    const pos = p.points.geometry.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      pos.array[i * 3] += p.velocities[i * 2] * dt;
      pos.array[i * 3 + 1] += p.velocities[i * 2 + 1] * dt;
      p.velocities[i * 2] *= 0.93;
      p.velocities[i * 2 + 1] *= 0.93;
    }
    pos.needsUpdate = true;
    p.points.material.opacity = Math.max(0, 1 - p.life / p.maxLife);
    if (p.life >= p.maxLife) {
      scene.remove(p.points);
      p.points.geometry.dispose();
      p.points.material.dispose();
      return false;
    }
    return true;
  });
}

// ── Forest background ──────────────────────────────────────────────────────
// 剪紙風的樹在畫面底部和兩側輕輕搖，飄落物和光點依動物主題改變
const FOREST_Z = -1;
const LEAF_Z = 1.8;             // 在拼圖板與托盤上面、拖曳中的拼圖下面
const forestGroup = new THREE.Group();
forestGroup.position.z = FOREST_Z;
scene.add(forestGroup);

// 每隻動物的場景：背景漸層、樹與山的顏色、飄落物
const THEMES = {
  forest:   { bg: ['#F1F8E9', '#C8E6C9'], trees: [0x9ccc9f, 0xb3dbab, 0x88c08f, 0xc2e2b4], trunk: 0xc9b49c, hills: [0xcfe8c6, 0xbfe0b6], particle: 'leaf',   colors: [0xffb74d, 0xff8a65, 0xffd54f, 0xaed581, 0xf48fb1], count: 10 },
  autumn:   { bg: ['#FFF8E1', '#FFE0B2'], trees: [0xffcc80, 0xf4b06a, 0xe8a368, 0xffd9a0], trunk: 0xb08968, hills: [0xffe7c2, 0xf6d3a0], particle: 'leaf',   colors: [0xff8a65, 0xffb74d, 0xe57373, 0xffd54f], count: 14 },
  snow:     { bg: ['#F5F9FC', '#D3E3EF'], trees: [0xb7d3cf, 0xcfe3e0, 0xa6c8c3, 0xe3eef0], trunk: 0xb8a99a, hills: [0xffffff, 0xeef5fa], particle: 'snow',   colors: [0xffffff, 0xf4fbff], count: 24 },
  night:    { bg: ['#34477A', '#1B2440'], trees: [0x30475e, 0x3a5a73, 0x2a3f55, 0x46647d], trunk: 0x3b3a4a, hills: [0x24324f, 0x2c3c5c], particle: 'none',   colors: [0xffffff], count: 0, glow: true },
  petal:    { bg: ['#FFF5F8', '#FCE4EC'], trees: [0xf8bbd0, 0xf4a6c0, 0xfcd3e1, 0xc5e1a5], trunk: 0xc9a99c, hills: [0xe8f5d8, 0xf9e1ea], particle: 'petal',  colors: [0xf8bbd0, 0xf48fb1, 0xffffff, 0xfce4ec], count: 16 },
  water:    { bg: ['#E8F7FA', '#B9E2EC'], trees: [0x9fd3c7, 0x86c5b8, 0xb5e0d5, 0x7fbfb0], trunk: 0xb5a48f, hills: [0xc4e8e4, 0xa9dbe0], particle: 'bubble', colors: [0xffffff, 0xe0f7fa, 0xb2ebf2], count: 14 },
  bamboo:   { bg: ['#F1F8E9', '#DCEDC8'], trees: [0x9ccc65, 0x8bc34a, 0xaed581, 0x7cb342], trunk: 0xa5b580, hills: [0xdcedc8, 0xc5e1a5], particle: 'leaf',   colors: [0x9ccc65, 0x7cb342, 0xc5e1a5, 0x689f38], count: 12 },
  mist:     { bg: ['#F4F6F5', '#DCE3E0'], trees: [0xc3cfcb, 0xb3c2bd, 0xd3ddda, 0xa9b8b3], trunk: 0xb9b0a6, hills: [0xe9eeec, 0xdfe6e3], particle: 'leaf',   colors: [0xffcc80, 0xbcaaa4, 0xd7ccc8], count: 6 },
  savannah: { bg: ['#FFF8E1', '#FFE7A0'], trees: [0xd4c27a, 0xc5b062, 0xe2d391, 0xa8b56a], trunk: 0xa1887f, hills: [0xf6e3a1, 0xeed58a], particle: 'leaf',   colors: [0xffd54f, 0xffca28, 0xe6c06a], count: 8 },
  mushroom: { bg: ['#F6F0FA', '#DFD3EC'], trees: [0xc5b3dc, 0xd7c8e8, 0xb39ddb, 0xa5d6a7], trunk: 0xc0a99a, hills: [0xe8def3, 0xdcd0ea], particle: 'spore',  colors: [0xfff59d, 0xf8bbd0, 0xb3e5fc, 0xe1bee7], count: 16 }
};
const ANIMAL_THEME = {
  'assets/autumn_squirrel.png': 'autumn', 'assets/winter_fox.png': 'snow', 'assets/night_owl.png': 'night',
  'assets/river_beaver.png': 'water', 'assets/treehouse_raccoon.png': 'autumn', 'assets/spring_bunny.png': 'petal',
  'assets/tropical_parrot.png': 'petal', 'assets/savannah_leopard.png': 'savannah', 'assets/misty_moose.png': 'mist',
  'assets/rainbow_lamb.png': 'petal', 'assets/bamboo_panda.png': 'bamboo', 'assets/crystal_wolf.png': 'snow',
  'assets/mushroom_mouse.png': 'mushroom', 'assets/pond_otter.png': 'water', 'assets/ruins_tiger.png': 'bamboo',
  'assets/frog.png': 'water', 'assets/deer.png': 'forest', 'assets/bear.png': 'autumn',
  'assets/hedgehog.png': 'autumn', 'assets/fox.png': 'forest'
};
const themeNameOf = (url) => ANIMAL_THEME[url] || 'forest';
let theme = THEMES.forest;
let themeName = 'forest';

const treeLayerGeo = (() => {
  const s = new THREE.Shape();
  s.moveTo(-0.5, 0); s.lineTo(0.5, 0); s.lineTo(0, 1); s.closePath();
  return new THREE.ShapeGeometry(s);
})();
const trunkGeo = new THREE.PlaneGeometry(1, 1).translate(0, 0.5, 0);
const hillGeo = new THREE.CircleGeometry(1, 48);
const treeMats = [0, 1, 2, 3].map(() => new THREE.MeshBasicMaterial());
const trunkMat = new THREE.MeshBasicMaterial();
const hillMats = [new THREE.MeshBasicMaterial(), new THREE.MeshBasicMaterial()];
let forestTrees = [];

function makeTree(h, shade) {
  const g = new THREE.Group();
  const trunk = new THREE.Mesh(trunkGeo, trunkMat);
  trunk.scale.set(h * 0.08, h * 0.24, 1);
  g.add(trunk);
  for (let i = 0; i < 3; i++) {
    const layer = new THREE.Mesh(treeLayerGeo, treeMats[(shade + i) % treeMats.length]);
    layer.scale.set(h * (0.64 - i * 0.14), h * 0.42, 1);
    layer.position.set(0, h * (0.16 + i * 0.2), 0.002 * (i + 1));
    g.add(layer);
  }
  g.userData = { speed: 0.6 + Math.random() * 0.5, phase: Math.random() * Math.PI * 2, amp: 0.025 + Math.random() * 0.025 };
  return g;
}

// 飄落物：一個 InstancedMesh 畫全部，形狀依主題換
const PARTICLE_MAX = 24;
const leafGeo = (() => {
  const s = new THREE.Shape();
  s.moveTo(0, -0.5);
  s.quadraticCurveTo(0.45, -0.1, 0, 0.5);
  s.quadraticCurveTo(-0.45, -0.1, 0, -0.5);
  return new THREE.ShapeGeometry(s, 6);
})();
const petalGeo = (() => {
  const s = new THREE.Shape();
  s.moveTo(0, -0.5);
  s.bezierCurveTo(0.55, -0.35, 0.45, 0.4, 0, 0.5);
  s.bezierCurveTo(-0.45, 0.4, -0.55, -0.35, 0, -0.5);
  return new THREE.ShapeGeometry(s, 6);
})();
const dotGeo = new THREE.CircleGeometry(0.5, 14);
const bubbleGeo = new THREE.RingGeometry(0.36, 0.5, 20);
const PARTICLE_STYLE = {
  leaf:   { geo: leafGeo,   size: [0.22, 0.36], vy: [0.45, 0.9],  sway: 0.7, spin: 1.6, flip: true,  rise: false, opacity: 0.9 },
  petal:  { geo: petalGeo,  size: [0.16, 0.26], vy: [0.35, 0.7],  sway: 0.9, spin: 2.2, flip: true,  rise: false, opacity: 0.9 },
  snow:   { geo: dotGeo,    size: [0.07, 0.16], vy: [0.25, 0.55], sway: 0.35, spin: 0,  flip: false, rise: false, opacity: 0.95 },
  bubble: { geo: bubbleGeo, size: [0.14, 0.3],  vy: [0.3, 0.6],   sway: 0.25, spin: 0,  flip: false, rise: true,  opacity: 0.7 },
  spore:  { geo: dotGeo,    size: [0.06, 0.12], vy: [0.12, 0.3],  sway: 0.5, spin: 0,   flip: false, rise: true,  opacity: 0.85 },
  none:   { geo: dotGeo,    size: [0.1, 0.1],   vy: [0, 0],       sway: 0,   spin: 0,   flip: false, rise: false, opacity: 0 }
};
let particleStyle = PARTICLE_STYLE.leaf;
const leafMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, depthWrite: false, side: THREE.DoubleSide });
const leaves = new THREE.InstancedMesh(leafGeo, leafMat, PARTICLE_MAX);
leaves.frustumCulled = false;
leaves.position.z = LEAF_Z;
leaves.visible = false;
scene.add(leaves);
const leafState = [];
for (let i = 0; i < PARTICLE_MAX; i++) {
  leaves.setColorAt(i, new THREE.Color(0xffffff));
  leafState.push({ y: 0, baseX: 0, vy: 0, phase: 0, spin: 0, size: 0, sway: 0 });
}
const leafDummy = new THREE.Object3D();

function resetLeaf(l, anywhere) {
  const { viewW, viewH } = layout;
  const st = particleStyle;
  l.baseX = (Math.random() - 0.5) * viewW;
  l.y = anywhere ? (Math.random() - 0.5) * viewH : (st.rise ? -1 : 1) * (viewH / 2 + 0.6);
  l.vy = st.vy[0] + Math.random() * (st.vy[1] - st.vy[0]);
  l.phase = Math.random() * Math.PI * 2;
  l.spin = (Math.random() - 0.5) * st.spin;
  l.size = st.size[0] + Math.random() * (st.size[1] - st.size[0]);
  l.sway = 0.5 + Math.random() * 0.6;
}

// 光點：每個點自己的透明度（RGBA 頂點色）；夜晚主題變成會發光的螢火蟲
const TWINKLE_COUNT = 16;
const twinkleGeo = new THREE.BufferGeometry();
twinkleGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(TWINKLE_COUNT * 3), 3));
twinkleGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(TWINKLE_COUNT * 4), 4));
const twinkleMat = new THREE.PointsMaterial({ map: sparkleTexture, vertexColors: true, transparent: true, depthWrite: false, size: 16 });
const twinkles = new THREE.Points(twinkleGeo, twinkleMat);
twinkles.frustumCulled = false;
twinkles.position.z = LEAF_Z - 0.1;
twinkles.visible = false;
scene.add(twinkles);
const twinkleState = Array.from({ length: TWINKLE_COUNT }, () => ({
  x: 0, y: 0, phase: Math.random() * Math.PI * 2, speed: 1.2 + Math.random() * 1.6, drift: Math.random() * Math.PI * 2
}));

function applyTheme(name) {
  themeName = THEMES[name] ? name : 'forest';
  theme = THEMES[themeName];
  stage.style.background = `linear-gradient(180deg, ${theme.bg[0]} 0%, ${theme.bg[1]} 100%)`;
  stage.dataset.theme = themeName;
  treeMats.forEach((m, i) => m.color.setHex(theme.trees[i % theme.trees.length]));
  trunkMat.color.setHex(theme.trunk);
  hillMats.forEach((m, i) => m.color.setHex(theme.hills[i]));
  particleStyle = PARTICLE_STYLE[theme.particle] || PARTICLE_STYLE.leaf;
  leaves.geometry = particleStyle.geo;
  leaves.count = Math.min(PARTICLE_MAX, theme.count);
  leafMat.opacity = particleStyle.opacity;
  const c = new THREE.Color();
  for (let i = 0; i < PARTICLE_MAX; i++) leaves.setColorAt(i, c.setHex(theme.colors[i % theme.colors.length]));
  leaves.instanceColor.needsUpdate = true;
  twinkleMat.blending = theme.glow ? THREE.AdditiveBlending : THREE.NormalBlending;
  twinkleMat.needsUpdate = true;
  requestRender();
}
applyTheme('forest');

function buildForest() {
  forestTrees.forEach(t => forestGroup.remove(t));
  forestTrees = [];
  const { viewW, viewH } = layout;
  const bottom = -viewH / 2;

  // 遠山
  [[-viewW * 0.25, 0], [viewW * 0.3, 1]].forEach(([x, i]) => {
    const hill = new THREE.Mesh(hillGeo, hillMats[i]);
    hill.scale.set(viewW * 0.55, 2.4 + i * 0.6, 1);
    hill.position.set(x, bottom, -0.05 + i * 0.01);
    forestGroup.add(hill);
    forestTrees.push(hill);
  });

  // 底部一排樹，兩側各一棵高的
  let x = -viewW / 2 - 0.4;
  let i = 0;
  while (x < viewW / 2 + 0.6) {
    const tree = makeTree(2.2 + Math.random() * 1.8, i);
    tree.position.set(x, bottom - 0.2, 0.01 * (i % 3));
    forestGroup.add(tree);
    forestTrees.push(tree);
    x += 1.4 + Math.random() * 1.2;
    i++;
  }
  [-1, 1].forEach(side => {
    const tree = makeTree(4.5 + Math.random(), i++);
    tree.position.set(side * (viewW / 2 - 0.1), bottom - 0.2, 0.04);
    forestGroup.add(tree);
    forestTrees.push(tree);
  });

  leaves.visible = !reduceMotion && leaves.count > 0;
  twinkles.visible = !reduceMotion;
  leafState.forEach(l => resetLeaf(l, true));
  const pos = twinkleGeo.attributes.position;
  twinkleState.forEach((s, j) => {
    s.x = (Math.random() - 0.5) * viewW;
    s.y = (Math.random() - 0.5) * viewH;
    pos.setXYZ(j, s.x, s.y, 0);
  });
  pos.needsUpdate = true;
  twinkleMat.size = Math.max(6, (theme.glow ? 0.5 : 0.32) * pxPerUnit());
  updateForest(now / 1000, 0);
}

function updateForest(t, dt) {
  if (!layout) return;
  forestTrees.forEach(g => {
    if (g.userData.speed) g.rotation.z = Math.sin(t * g.userData.speed + g.userData.phase) * g.userData.amp;
  });
  if (reduceMotion) return;
  const { viewH } = layout;
  const st = particleStyle;
  for (let i = 0; i < leaves.count; i++) {
    const l = leafState[i];
    l.y += (st.rise ? 1 : -1) * l.vy * dt;
    if (st.rise ? l.y > viewH / 2 + 0.6 : l.y < -viewH / 2 - 0.6) resetLeaf(l, false);
    const x = l.baseX + Math.sin(t * l.sway + l.phase) * st.sway;
    const flip = st.flip ? Math.abs(Math.cos(t * 1.7 + l.phase)) : 1;   // 假裝翻面：寬度忽寬忽窄
    leafDummy.position.set(x, l.y, 0);
    leafDummy.rotation.set(0, 0, t * l.spin + l.phase);
    leafDummy.scale.set(l.size * (0.25 + 0.75 * flip), l.size, 1);
    leafDummy.updateMatrix();
    leaves.setMatrixAt(i, leafDummy.matrix);
  }
  leaves.instanceMatrix.needsUpdate = true;

  const pos = twinkleGeo.attributes.position;
  const col = twinkleGeo.attributes.color;
  const glow = !!theme.glow;
  twinkleState.forEach((s, i) => {
    const wander = glow ? 0.9 : 0.4;
    pos.setXY(i, s.x + Math.sin(t * 0.3 + s.drift) * wander, s.y + Math.cos(t * 0.25 + s.drift) * wander * 0.75);
    const a = Math.max(0, Math.sin(t * s.speed + s.phase)) * (glow ? 1 : 0.85);
    if (glow) col.setXYZW(i, 0.85, 1, 0.45, a);
    else col.setXYZW(i, 1, 0.95, 0.6, a);
  });
  pos.needsUpdate = true;
  col.needsUpdate = true;
}

// ── 完成時的亮光 ───────────────────────────────────────────────────────────
const shineTexture = (() => {
  const c = document.createElement('canvas');
  c.width = 128; c.height = 4;
  const g = c.getContext('2d');
  const grad = g.createLinearGradient(0, 0, 128, 0);
  grad.addColorStop(0, 'rgba(255,255,255,0)');
  grad.addColorStop(0.5, 'rgba(255,255,240,1)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 4);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
})();
const shineClip = [0, 1, 2, 3].map(() => new THREE.Plane());
const shineMat = new THREE.MeshBasicMaterial({
  map: shineTexture, transparent: true, depthWrite: false, depthTest: false,
  blending: THREE.AdditiveBlending, opacity: 0, clippingPlanes: shineClip
});
const shineMesh = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 30), shineMat);
shineMesh.visible = false;
shineMesh.renderOrder = 10;
scene.add(shineMesh);

function shineSweep(duration) {
  const bx = layout.board.x, by = layout.board.y, h = BOARD / 2;
  shineClip[0].set(new THREE.Vector3(1, 0, 0), -(bx - h));
  shineClip[1].set(new THREE.Vector3(-1, 0, 0), bx + h);
  shineClip[2].set(new THREE.Vector3(0, 1, 0), -(by - h));
  shineClip[3].set(new THREE.Vector3(0, -1, 0), by + h);
  shineMesh.rotation.z = -0.5;
  shineMesh.visible = true;
  sfx.shine();
  tween({
    duration, easing: ease.inOutSine,
    update: k => {
      shineMesh.position.set(bx - h - 4 + (BOARD + 8) * k, by, BOARD_Z + 1.5);
      shineMat.opacity = Math.sin(k * Math.PI) * 0.9;
    },
    done: () => { shineMesh.visible = false; }
  });
}

// ── Toast ──────────────────────────────────────────────────────────────────
let toastTimer = null;
function toast(msg, ms = 2200) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, ms);
}
function hideToast() {
  clearTimeout(toastTimer);
  toastEl.classList.remove('show');
}

// ── 動物圖鑑 & 星星 ────────────────────────────────────────────────────────
const COLLECTION_KEY = 'forest_puzzle_collection_v1';

function loadCollection() {
  try {
    const data = JSON.parse(localStorage.getItem(COLLECTION_KEY) || '{}');
    return data && typeof data === 'object' ? data : {};
  } catch (_) { return {}; }
}
function saveCollection(data) {
  try { localStorage.setItem(COLLECTION_KEY, JSON.stringify(data)); } catch (_) { /* 無痕模式等情況存不了 */ }
}

function starsFor(difficulty, seconds) {
  const [three, two] = STAR_TIMES[difficulty] || STAR_TIMES.easy;
  return seconds <= three ? 3 : seconds <= two ? 2 : 1;
}
const maxStars = (rec) => Math.max(0, ...Object.values((rec && rec.stars) || {}));

function recordResult() {
  const coll = loadCollection();
  const url = state.imageUrl;
  const diff = state.difficulty;
  const sec = state.timeElapsed;
  const fullStars = starsFor(diff, sec);
  const stars = state.hintsUsed > 0 ? Math.min(2, fullStars) : fullStars;   // 用了提示最多兩顆星
  const isNew = !coll[url];
  const rec = coll[url] || { stars: {}, best: {} };
  const prevStars = rec.stars[diff] || 0;
  const prevBest = rec.best[diff];
  rec.stars[diff] = Math.max(prevStars, stars);
  if (prevBest == null || sec < prevBest) rec.best[diff] = sec;
  coll[url] = rec;
  saveCollection(coll);
  return {
    stars, isNew, capped: stars < fullStars,
    starUp: !isNew && stars > prevStars,
    newRecord: !isNew && prevBest != null && sec < prevBest,
    animal: animalOf(url)
  };
}

function collectionMessage(r) {
  const msg = baseCollectionMessage(r);
  return r.capped ? msg + '\n（用了提示，這次最多兩顆星）' : msg;
}
function baseCollectionMessage(r) {
  const a = r.animal;
  if (r.isNew) return `🎉 新朋友「${a.name}」${a.emoji} 加入圖鑑！`;
  if (r.starUp) return `⭐ ${a.name}的${DIFF_LABEL[state.difficulty]}星星變多了！`;
  if (r.newRecord) return `⏱️ 新紀錄！比上次更快了！`;
  return `${a.emoji} ${a.name}很開心見到你！`;
}

function updateCollectionCount() {
  const coll = loadCollection();
  const n = localImages.filter(u => coll[u]).length;
  document.getElementById('collection-count').textContent = `${n}/${localImages.length}`;
}

// ── 首頁的小森林：樹會晃、葉子會飄，收集到的動物會在下面跑來跑去 ──
const menuForest = document.getElementById('menu-forest');
const MENU_ANIMAL_MAX = 8;
function buildMenuForestScenery() {
  if (!menuForest || menuForest.dataset.built) return;
  menuForest.dataset.built = '1';
  const treeColors = ['#66bb6a', '#43a047', '#81c784', '#2e7d32', '#9ccc65'];
  for (let i = 0; i < 9; i++) {
    const t = document.createElement('div');
    t.className = 'menu-tree';
    const h = 220 + Math.random() * 180;
    t.style.left = (i / 8 * 100 - 4 + Math.random() * 4) + '%';
    t.style.setProperty('--h', h + 'px');
    t.style.setProperty('--c', treeColors[i % treeColors.length]);
    t.style.animationDelay = (-Math.random() * 4) + 's';
    t.style.animationDuration = (3.5 + Math.random() * 2) + 's';
    menuForest.appendChild(t);
  }
  const leafColors = ['#8bc34a', '#ffb74d', '#aed581', '#ffd54f'];
  for (let i = 0; i < 10; i++) {
    const l = document.createElement('div');
    l.className = 'menu-leaf';
    l.style.left = (Math.random() * 100) + '%';
    l.style.background = leafColors[i % leafColors.length];
    l.style.animationDelay = (-Math.random() * 12) + 's';
    l.style.animationDuration = (9 + Math.random() * 6) + 's';
    menuForest.appendChild(l);
  }
  const ground = document.createElement('div');
  ground.className = 'menu-ground';
  menuForest.appendChild(ground);
  const msg = document.createElement('p');
  msg.className = 'menu-forest-msg';
  msg.textContent = '拼完拼圖，動物朋友會來這裡玩！';
  menuForest.appendChild(msg);
}
function renderMenuForest() {
  if (!menuForest) return;
  buildMenuForestScenery();
  menuForest.querySelectorAll('.menu-animal').forEach(el => el.remove());
  const coll = loadCollection();
  const found = shuffle(localImages.filter(u => coll[u])).slice(0, MENU_ANIMAL_MAX);
  menuForest.classList.toggle('empty', found.length === 0);
  found.forEach((url, i) => {
    const a = animalOf(url);
    const el = document.createElement('div');
    el.className = 'menu-animal' + (i % 2 ? ' reverse' : '');
    el.style.bottom = (20 + (i % 3) * 46) + 'px';
    el.style.left = (6 + i * 11) + '%';   // 動畫關掉時（減少動態）就排排站
    el.style.animationDuration = (16 + Math.random() * 10) + 's';
    el.style.animationDelay = (-Math.random() * 20) + 's';
    const hop = document.createElement('div');
    hop.className = 'menu-animal-hop';
    hop.style.animationDelay = (-Math.random()) + 's';
    const img = document.createElement('img');
    img.src = url;
    img.alt = a.name;
    hop.appendChild(img);
    el.appendChild(hop);
    menuForest.appendChild(el);
  });
}

function renderCollection() {
  const coll = loadCollection();
  let found = 0, totalStars = 0;
  collectionGrid.innerHTML = '';
  ANIMALS.forEach(a => {
    const rec = coll[a.file];
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'collection-card' + (rec ? '' : ' locked');
    if (rec) {
      found++;
      Object.values(rec.stars || {}).forEach(n => { totalStars += n; });
      const best = maxStars(rec);
      const img = document.createElement('img');
      img.src = a.file;
      img.alt = a.name;
      img.loading = 'lazy';
      const name = document.createElement('div');
      name.className = 'card-name';
      name.textContent = a.name;
      const stars = document.createElement('div');
      stars.className = 'card-stars';
      stars.textContent = '★'.repeat(best) + '☆'.repeat(3 - best);
      card.append(img, name, stars);
      card.addEventListener('click', () => { openZoom(a.file); speech.say(a.name); });
    } else {
      card.disabled = true;
      const q = document.createElement('div');
      q.className = 'card-mystery';
      q.textContent = '?';
      const name = document.createElement('div');
      name.className = 'card-name';
      name.textContent = '？？？';
      card.append(q, name);
    }
    collectionGrid.appendChild(card);
  });
  document.getElementById('collection-progress').textContent = `${found}/${ANIMALS.length}`;
  document.getElementById('collection-star-total').textContent = totalStars;
}

function openCollection(from) {
  state.collectionReturn = from;
  renderCollection();
  showScreen('collection');
}

function playStars(n) {
  document.querySelectorAll('#star-row .star').forEach((el, i) => {
    el.classList.remove('on');
    void el.offsetWidth;            // 重新觸發動畫
    if (i < n) {
      el.style.animationDelay = `${0.3 + i * 0.3}s`;
      el.classList.add('on');
      later(() => sfx.star(i), (300 + i * 300));
    }
  });
}

// ── Game flow ──────────────────────────────────────────────────────────────
const loader = new THREE.TextureLoader();
function loadTexture(url) {
  return new Promise((resolve, reject) => {
    loader.load(url, (tex) => {
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
      resolve(tex);
    }, undefined, reject);
  });
}

// 優先挑還沒收集的動物；全收集了就挑這個難度還沒拿到三顆星的
function pickImage() {
  const coll = loadCollection();
  let candidates = localImages.filter(u => !coll[u]);
  if (!candidates.length) candidates = localImages.filter(u => (coll[u].stars[state.difficulty] || 0) < 3);
  if (!candidates.length) candidates = localImages.slice();
  if (candidates.length > 1) candidates = candidates.filter(u => u !== state.lastImageUrl);
  const url = candidates[Math.floor(Math.random() * candidates.length)];
  state.lastImageUrl = url;
  return url;
}

async function startGame(difficulty) {
  if (window.NickBlogProgress) window.NickBlogProgress.record('puzzle', { event: 'start' });
  clearLater();
  stopTimer();
  disposeGame();
  const token = ++state.gameToken;

  state.difficulty = difficulty;
  state.grid = difficultyMap[difficulty].grid;
  state.piecesTotal = state.grid * state.grid;
  state.piecesPlaced = 0;
  state.timeElapsed = 0;
  state.finished = false;
  state.lastResult = null;
  state.hintsUsed = 0;
  state.imageUrl = pickImage();
  applyTheme(themeNameOf(state.imageUrl));
  updateTimerDisplay();

  imgReference.src = state.imageUrl;
  btnShuffle.style.display = difficulty === 'easy' ? 'none' : '';
  ghostMesh.visible = false;
  stageLoading.textContent = '🧩 拼圖準備中…';
  stageLoading.classList.remove('hidden-overlay');
  showScreen('game');
  applyLayout();

  let texture;
  try {
    texture = await loadTexture(state.imageUrl);
  } catch (_) {
    stageLoading.textContent = '圖片載入失敗，請回首頁再試一次';
    return;
  }
  if (token !== state.gameToken) { texture.dispose(); return; }   // 玩家已經離開或重開
  currentTexture = texture;
  stageLoading.classList.add('hidden-overlay');

  createPieces(texture);
  applyLayout();
  fillTray();

  // 開場 3 秒預覽，預覽結束才開始計時
  showPreview(() => {
    if (token !== state.gameToken) return;
    startTimer();
    state.lastActionAt = now;
    if (difficulty === 'hard') toast('先拼外框喔！\n點一下拼圖可以轉方向 ↻', 3600);
    else if (difficulty === 'medium') toast('先拼外框喔！', 2400);
  });
}

// 開場預覽：倒數 3 秒，記住了也可以點一下直接開始
function showPreview(onClose) {
  previewImg.src = state.imageUrl;
  previewOverlay.classList.remove('hidden-overlay');
  const close = () => {
    previewOverlay.classList.add('hidden-overlay');
    previewOverlay.onclick = null;
    if (onClose) { const cb = onClose; onClose = null; cb(); }
  };
  let count = 3;
  previewCountdown.textContent = count;
  const tick = () => {
    count--;
    if (count <= 0) close();
    else { previewCountdown.textContent = count; later(tick, 1000); }
  };
  later(tick, 1000);
  previewOverlay.onclick = close;
}

function startTimer() {
  stopTimer();
  state.timerRunning = true;
  updateTimerDisplay();
  state.timerInterval = setInterval(() => {
    if (document.hidden) return;   // 切到別的分頁時不計時
    state.timeElapsed++;
    updateTimerDisplay();
  }, 1000);
}

function stopTimer() {
  clearInterval(state.timerInterval);
  state.timerInterval = null;
  state.timerRunning = false;
}

function updateTimerDisplay() {
  const m = String(Math.floor(state.timeElapsed / 60)).padStart(2, '0');
  const s = String(state.timeElapsed % 60).padStart(2, '0');
  timerDisplay.textContent = `${m}:${s}`;
}

function win() {
  state.finished = true;
  stopTimer();
  sfx.cheer();
  ghostMesh.visible = false;
  clearHighlight();
  hideToast();
  const result = recordResult();
  state.lastResult = result;

  // 拼圖由左上往右下一片片翻面（每片繞自己的中心轉一圈，翻起時抬高避免穿進木框）
  const s = BOARD / state.grid;
  const FLIP = 0.7, STEP = 0.05;
  pieces.forEach(p => {
    stopSettle(p);
    stopAnim(p);
    const R = p.root;
    R.rotation.set(0, 0, 0);
    R.scale.setScalar(1);
    R.position.set(homeX(p), homeY(p), BOARD_Z);
    p.anim = tween({
      duration: FLIP, delay: (p.r + p.c) * STEP, easing: ease.inOutSine,
      update: k => {
        const a = k * Math.PI * 2;
        R.rotation.y = a;
        R.position.z = BOARD_Z + Math.abs(Math.sin(a)) * s * 0.55 + Math.sin(k * Math.PI) * 0.5;
      },
      done: () => { R.rotation.y = 0; R.position.z = BOARD_Z; p.anim = null; }
    });
  });
  later(() => sfx.whoosh(), 0);
  const waveTime = (state.grid * 2 - 2) * STEP + FLIP;
  const SHINE = 0.85;
  // 翻完後蓋上完整的圖，接縫全部消失
  later(() => {
    seamlessMaterial.map = currentTexture;
    seamlessMaterial.needsUpdate = true;
    seamlessMesh.position.z = BOARD_Z + s * 0.16 + 0.01;
    seamlessMesh.visible = true;
    tween({ duration: 0.5, easing: ease.inOutSine, update: k => { seamlessMaterial.opacity = k; } });
    if (outlineMesh) outlineMesh.visible = false;
  }, waveTime * 1000);
  later(() => shineSweep(SHINE), (waveTime + 0.1) * 1000);
  later(() => {
    burst(layout.board.x, layout.board.y, 40, 2.2);
    tween({ duration: 0.6, easing: ease.outBack, update: k => boardGroup.scale.setScalar(1 + 0.03 * Math.sin(k * Math.PI)) });
    fireworks();
    bounceAnimalCelebration();
    const a = result.animal;
    speech.say(result.isNew ? `新朋友！${a.name}` : `太棒了！你拼好了${a.name}`);
  }, (waveTime + 0.1 + SHINE * 0.6) * 1000);

  document.getElementById('final-time').textContent = timerDisplay.textContent;
  document.getElementById('final-image').src = state.imageUrl;
  document.getElementById('celebration-bg').style.backgroundImage = `url(${state.imageUrl})`;
  document.getElementById('collect-msg').textContent = collectionMessage(result);
  document.querySelectorAll('#star-row .star').forEach(el => el.classList.remove('on'));
  updateCollectionCount();
  if (window.NickBlogProgress) {
    const level = { easy: 1, medium: 2, hard: 3 }[state.difficulty] || 1;
    window.NickBlogProgress.record('puzzle', {
      event: 'complete', level, score: Math.max(1, 600 - state.timeElapsed), seconds: state.timeElapsed, stars: result.stars
    });
  }
  later(() => {
    showScreen('celebration');
    playStars(result.stars);
  }, (waveTime + 0.1 + SHINE + 1.4) * 1000);
}

function bounceAnimalCelebration() {
  const spots = [
    { tx: '25%', ty: '30%' }, { tx: '75%', ty: '25%' }, { tx: '15%', ty: '65%' },
    { tx: '85%', ty: '60%' }, { tx: '50%', ty: '20%' }
  ];
  spots.forEach((spot, i) => {
    const el = document.createElement('img');
    el.src = state.imageUrl;
    el.className = 'bouncing-animal';
    el.style.setProperty('--tx', spot.tx);
    el.style.setProperty('--ty', spot.ty);
    el.style.left = '50%';
    el.style.top = '50%';
    el.style.animationDelay = `${i * 0.15}s`;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 2000 + i * 150);
  });
}

function fireworks() {
  if (!window.confetti) return;
  const duration = 4000;
  const end = Date.now() + duration;
  const defaults = { startVelocity: 40, spread: 360, ticks: 60, zIndex: 9999 };
  const interval = setInterval(() => {
    const timeLeft = end - Date.now();
    if (timeLeft <= 0) return clearInterval(interval);
    const particleCount = 50 * (timeLeft / duration);
    window.confetti(Object.assign({}, defaults, { particleCount, origin: { x: Math.random(), y: Math.random() - 0.2 } }));
  }, 250);
}

function leaveGame() {
  speech.stop();
  clearLater();
  stopTimer();
  state.gameToken++;
  state.finished = false;
  previewOverlay.classList.add('hidden-overlay');
  disposeGame();
}

function showScreen(name) {
  Object.values(screens).forEach(s => s.classList.remove('active'));
  screens[name].classList.remove('hidden-overlay');
  if (name !== 'celebration') screens.celebration.classList.add('hidden-overlay');
  screens[name].classList.add('active');
  if (name === 'menu') { updateCollectionCount(); renderMenuForest(); }
}

// ── UI events ──────────────────────────────────────────────────────────────
document.querySelectorAll('.difficulty-buttons .btn').forEach(btn => {
  btn.addEventListener('click', (e) => {
    sfx.init();
    sfx.click();
    sfx.playBGM();
    startGame(e.currentTarget.dataset.difficulty);
  });
});

document.getElementById('btn-back').addEventListener('click', () => {
  sfx.click();
  sfx.stopBGM();
  leaveGame();
  showScreen('menu');
});
document.getElementById('btn-restart').addEventListener('click', () => {
  sfx.click();
  startGame(state.difficulty);
});
document.getElementById('btn-menu').addEventListener('click', () => {
  sfx.click();
  sfx.stopBGM();
  leaveGame();
  showScreen('menu');
});
document.getElementById('btn-collection').addEventListener('click', () => {
  sfx.init();
  sfx.click();
  openCollection('menu');
});
document.getElementById('btn-celebration-collection').addEventListener('click', () => {
  sfx.click();
  openCollection('celebration');
});
document.getElementById('btn-collection-back').addEventListener('click', () => {
  sfx.click();
  if (state.collectionReturn === 'celebration' && state.finished) {
    showScreen('celebration');
    playStars(state.lastResult ? state.lastResult.stars : 0);
  } else {
    showScreen('menu');
  }
});
document.getElementById('btn-hint').addEventListener('click', () => {
  sfx.init();
  useHint();
});
btnShuffle.addEventListener('click', () => {
  sfx.init();
  sfx.click();
  shuffleBatch();
});

function openZoom(url) {
  enlargedImg.src = url;
  zoomModal.classList.remove('hidden-overlay');
  zoomModal.classList.add('active');
  sfx.init();
  sfx.grab();
}
const closeZoom = () => {
  zoomModal.classList.add('hidden-overlay');
  zoomModal.classList.remove('active');
  sfx.drop();
};
document.getElementById('reference-image').addEventListener('click', () => openZoom(state.imageUrl));
zoomModal.addEventListener('click', closeZoom);
document.querySelector('.close-zoom').addEventListener('click', (e) => { e.stopPropagation(); closeZoom(); });

// ── Resize ─────────────────────────────────────────────────────────────────
let resizeQueued = false;
function onResize() {
  if (resizeQueued) return;
  resizeQueued = true;
  requestAnimationFrame(() => {
    resizeQueued = false;
    scaleApp();
    if (screens.game.classList.contains('active')) applyLayout();
  });
}
window.addEventListener('resize', onResize);
if (window.visualViewport) window.visualViewport.addEventListener('resize', onResize);
new ResizeObserver(() => { if (screens.game.classList.contains('active')) onResize(); }).observe(stage);

scaleApp();
updateCollectionCount();
renderMenuForest();

// 測試用掛勾（不影響遊戲）
window.__puzzle = {
  state, get pieces() { return pieces; }, get layout() { return layout; }, get pool() { return pool; },
  buildEdges, pieceContour, edgePoints, rotOf, starsFor, loadCollection, COLLECTION_KEY,
  designSize, scaleApp,
  get seamEdges() { return seamEdges; }, get themeName() { return themeName; }, themeNameOf, seamlessMesh, useHint
};
})();
