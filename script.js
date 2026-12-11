/* 森林拼圖 Forest Puzzle — three.js 版
 * 拼圖板與拼圖片都畫在同一個 WebGL 畫布上：
 * - 真正的凹凸拼圖形狀（ExtrudeGeometry），有厚度、斜角與陰影
 * - 拖曳時拼圖會浮起、放大到正確尺寸，靠近正確位置會亮起並自動吸附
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
    try {
      if (!audioCtx && AudioCtx) audioCtx = new AudioCtx();
      if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
    } catch (_) { /* 不支援音效時靜默 */ }
  },
  // 用 AudioContext 的時間排程音符，不靠 setTimeout，節奏更準
  tone(freq, type, duration, vol = 0.1, delay = 0) {
    if (!audioCtx || isMuted()) return;
    const t0 = audioCtx.currentTime + delay;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    gain.gain.setValueAtTime(vol, t0);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + duration);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start(t0);
    osc.stop(t0 + duration + 0.02);
  },
  grab:  () => sfx.tone(420, 'sine', 0.1, 0.18),
  drop:  () => sfx.tone(300, 'triangle', 0.15, 0.16),
  snap:  () => { sfx.tone(660, 'sine', 0.1, 0.2); sfx.tone(880, 'sine', 0.28, 0.18, 0.08); },
  click: () => { sfx.tone(600, 'sine', 0.05, 0.15); sfx.tone(1200, 'sine', 0.03, 0.05, 0.02); },
  pop:   () => sfx.tone(520, 'triangle', 0.08, 0.08),
  cheer: () => [523, 659, 784, 1047].forEach((f, i) => sfx.tone(f, 'square', 0.22, 0.08, i * 0.15)),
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

// ── scaleApp() ─────────────────────────────────────────────────────────────
// Design-big, scale-down: always ≤ 1, never upscale.
function scaleApp() {
  const isPortrait = window.innerWidth <= window.innerHeight;
  const designW = isPortrait ? 1170 : 2532;
  const designH = isPortrait ? 2532 : 1170;

  const vw = window.visualViewport ? window.visualViewport.width  : window.innerWidth;
  const vh = window.visualViewport ? window.visualViewport.height : window.innerHeight;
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

const localImages = [
  'assets/autumn_squirrel.png', 'assets/winter_fox.png', 'assets/night_owl.png',
  'assets/river_beaver.png', 'assets/treehouse_raccoon.png', 'assets/spring_bunny.png',
  'assets/tropical_parrot.png', 'assets/savannah_leopard.png', 'assets/misty_moose.png',
  'assets/rainbow_lamb.png', 'assets/bamboo_panda.png', 'assets/crystal_wolf.png',
  'assets/mushroom_mouse.png', 'assets/pond_otter.png', 'assets/ruins_tiger.png',
  'assets/frog.png', 'assets/deer.png', 'assets/bear.png', 'assets/hedgehog.png', 'assets/fox.png'
];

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
  lastActionAt: 0
};

// ── DOM ────────────────────────────────────────────────────────────────────
const screens = {
  menu: document.getElementById('screen-menu'),
  game: document.getElementById('screen-game'),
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

const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(1);      // 我們自己用螢幕實際像素決定畫布大小
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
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

const outlineMaterial = new THREE.LineBasicMaterial({ color: 0x4f7d52, transparent: true, opacity: 0.35, depthWrite: false });
let outlineMesh = null;

// 目標提示：拖到正確位置附近時亮起、太久沒動作時閃爍
const highlightMaterial = new THREE.MeshBasicMaterial({ color: 0xffd54f, transparent: true, opacity: 0, depthWrite: false });
const highlightMesh = new THREE.Mesh(new THREE.BufferGeometry(), highlightMaterial);
highlightMesh.position.z = BOARD_Z + 0.004;
highlightMesh.visible = false;
boardGroup.add(highlightMesh);
let highlightPiece = null;
let highlightMode = null;   // 'near' | 'hint'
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
let pieces = [];            // 全部拼圖片
let pool = [];              // 還沒放進托盤的
let traySlots = [];         // 托盤格子 → piece | null
let pieceFaceMaterial = null;
const pieceSideMaterial = new THREE.MeshStandardMaterial({ color: 0xf3e6c8, roughness: 0.75 });
let currentTexture = null;
let layout = null;

function createPieces(texture) {
  const grid = state.grid;
  const s = BOARD / grid;
  const edges = buildEdges(grid);
  pieceFaceMaterial = new THREE.MeshBasicMaterial({ map: texture });
  const bevel = s * 0.028;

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
      mesh.visible = false;
      scene.add(mesh);

      const piece = { r, c, mesh, shape, local: new THREE.Vector2(cx, cy), slot: -1, status: 'pool', anim: null };
      mesh.userData.piece = piece;
      pieces.push(piece);
    }
  }

  // 拼圖線（只畫內部的凹凸邊，外框由木框表現）
  const segs = [];
  const pushLine = (pts) => { for (let i = 0; i < pts.length - 1; i++) segs.push(pts[i][0], pts[i][1], 0, pts[i + 1][0], pts[i + 1][1], 0); };
  for (let r = 1; r < grid; r++) for (let c = 0; c < grid; c++) pushLine(edges.h[r][c]);
  for (let r = 0; r < grid; r++) for (let c = 1; c < grid; c++) pushLine(edges.v[r][c]);
  const lineGeo = new THREE.BufferGeometry();
  lineGeo.setAttribute('position', new THREE.Float32BufferAttribute(segs, 3));
  outlineMesh = new THREE.LineSegments(lineGeo, outlineMaterial);
  outlineMesh.position.z = BOARD_Z + 0.003;
  boardGroup.add(outlineMesh);

  ghostMaterial.map = texture;
  ghostMaterial.needsUpdate = true;
  ghostMesh.visible = true;

  pool = shuffle(pieces.slice());
}

function disposeGame() {
  cancelDrag();
  clearHighlight();
  tweens.clear();
  particles.forEach(p => { scene.remove(p.points); p.points.geometry.dispose(); p.points.material.dispose(); });
  particles = [];
  pieces.forEach(p => { scene.remove(p.mesh); p.mesh.geometry.dispose(); });
  pieces = [];
  pool = [];
  traySlots = [];
  if (outlineMesh) { boardGroup.remove(outlineMesh); outlineMesh.geometry.dispose(); outlineMesh = null; }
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
    if (p.status === 'locked') { stopAnim(p); p.mesh.position.set(homeX(p), homeY(p), BOARD_Z); }
    else if (p.status === 'tray') { stopAnim(p); placeInSlot(p, false); }
  });

  // 換一批按鈕放在托盤正下方
  const leftPct = ((t.cx + viewW / 2) / viewW) * 100;
  btnShuffle.style.left = leftPct + '%';

  resizeRenderer();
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

// ── Tweens & render loop ───────────────────────────────────────────────────
const tweens = new Set();
let needsRender = true;
let now = performance.now();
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
  const m = p.mesh;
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

function loop(t) {
  requestAnimationFrame(loop);
  const dt = Math.min(0.05, (t - now) / 1000);
  now = t;
  if (!screens.game.classList.contains('active') && !state.finished) return;

  for (const tw of tweens) {
    if (now < tw.start) continue;
    const k = Math.min(1, (now - tw.start) / tw.duration);
    tw.update(tw.easing(k));
    if (k >= 1) { tweens.delete(tw); if (tw.done) tw.done(); }
  }

  updateDrag(dt);
  updateParticles(dt);
  updateHighlight();

  if (needsRender || tweens.size || drag || particles.length || highlightMesh.visible) {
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
  else { p.mesh.position.set(slot.x, slot.y, TRAY_Z); p.mesh.scale.setScalar(layout.trayScale); }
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
    p.mesh.visible = true;
    const slot = layout.slots[i];
    p.mesh.position.set(slot.x, slot.y, TRAY_Z);
    p.mesh.scale.setScalar(0.01);
    p.mesh.rotation.z = 0;
    animatePiece(p, slot.x, slot.y, TRAY_Z, layout.trayScale, 0.4, ease.outBack, null, delay);
    later(() => sfx.pop(), delay * 1000);
    delay += 0.06;
  }
  requestRender();
}

function shuffleBatch() {
  if (drag) return;
  const inTray = traySlots.filter(Boolean);
  if (inTray.length === 0 || pool.length === 0) return;
  state.lastActionAt = now;
  clearHighlight();
  inTray.forEach(p => {
    p.status = 'pool';
    p.slot = -1;
    stopAnim(p);
    p.mesh.visible = false;
  });
  traySlots = [];
  pool = shuffle(pool.concat(inTray));
  fillTray();
}

// ── Dragging ───────────────────────────────────────────────────────────────
const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();
let drag = null;   // { piece, pointerId, pointer: Vector2, offset: Vector2, targetOffset: Vector2 }

function pointerToWorld(e) {
  const rect = canvas.getBoundingClientRect();
  const u = (e.clientX - rect.left) / rect.width;
  const v = (e.clientY - rect.top) / rect.height;
  ndc.set(u * 2 - 1, -(v * 2 - 1));
  return new THREE.Vector2(camera.left + u * (camera.right - camera.left), camera.top - v * (camera.top - camera.bottom));
}

function pickTrayPiece(world) {
  const candidates = traySlots.filter(Boolean).map(p => p.mesh);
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

canvas.addEventListener('pointerdown', (e) => {
  if (drag || state.finished || !pieces.length) return;
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  const world = pointerToWorld(e);
  const p = pickTrayPiece(world);
  if (!p) return;
  e.preventDefault();
  sfx.init();
  sfx.grab();
  stopAnim(p);
  p.status = 'drag';
  traySlots[p.slot] = null;
  canvas.setPointerCapture(e.pointerId);
  const offset = new THREE.Vector2(p.mesh.position.x - world.x, p.mesh.position.y - world.y);
  // 觸控時把拼圖放在手指上方一點，才不會被手指擋住
  const s = BOARD / state.grid;
  const targetOffset = new THREE.Vector2(0, e.pointerType === 'touch' ? s * 0.55 : 0);
  drag = { piece: p, pointerId: e.pointerId, pointer: world, offset, targetOffset };
  clearHighlight();
  state.lastActionAt = now;
  requestRender();
});

canvas.addEventListener('pointermove', (e) => {
  if (!drag || e.pointerId !== drag.pointerId) return;
  drag.pointer = pointerToWorld(e);
  requestRender();
});

canvas.addEventListener('pointerup', (e) => {
  if (!drag || e.pointerId !== drag.pointerId) return;
  drag.pointer = pointerToWorld(e);
  updateDrag(1);
  releaseDrag();
});
canvas.addEventListener('pointercancel', (e) => {
  if (!drag || e.pointerId !== drag.pointerId) return;
  returnToTray(drag.piece);
  drag = null;
  clearHighlight();
});
canvas.addEventListener('contextmenu', e => e.preventDefault());

function updateDrag(dt) {
  if (!drag) return;
  const p = drag.piece;
  const m = p.mesh;
  const k = 1 - Math.pow(0.0005, dt);          // 平滑跟隨（與更新率無關）
  drag.offset.lerp(drag.targetOffset, k);
  const x = drag.pointer.x + drag.offset.x;
  const y = drag.pointer.y + drag.offset.y;
  m.position.set(x, y, m.position.z + (LIFT_Z - m.position.z) * k);
  m.scale.setScalar(m.scale.x + (1.04 - m.scale.x) * k);

  // 靠近正確位置時，目標格子亮起
  const near = Math.hypot(x - homeX(p), y - homeY(p)) < snapDistance();
  if (near && highlightMode !== 'near') setHighlight(p, 'near');
  else if (!near && highlightMode === 'near') clearHighlight();
}

function snapDistance() {
  return (BOARD / state.grid) * difficultyMap[state.difficulty].snap;
}

function releaseDrag() {
  const p = drag.piece;
  const dx = p.mesh.position.x - homeX(p);
  const dy = p.mesh.position.y - homeY(p);
  drag = null;
  clearHighlight();
  state.lastActionAt = now;
  if (Math.hypot(dx, dy) < snapDistance()) lockPiece(p);
  else {
    sfx.drop();
    returnToTray(p);
  }
}

function cancelDrag() {
  if (!drag) return;
  if (canvas.hasPointerCapture(drag.pointerId)) canvas.releasePointerCapture(drag.pointerId);
  drag = null;
}

function returnToTray(p) {
  p.status = 'tray';
  traySlots[p.slot] = p;
  const slot = layout.slots[p.slot];
  // 輕輕晃一下再回去，不用錯誤音效
  const m = p.mesh;
  tween({ duration: 0.45, easing: t => t, update: k => { m.rotation.z = Math.sin(k * Math.PI * 3) * 0.12 * (1 - k); }, done: () => { m.rotation.z = 0; } });
  animatePiece(p, slot.x, slot.y, TRAY_Z, layout.trayScale, 0.45, ease.outBack);
}

function lockPiece(p) {
  p.status = 'locked';
  traySlots[p.slot] = null;
  p.slot = -1;
  sfx.snap();
  animatePiece(p, homeX(p), homeY(p), BOARD_Z, 1, 0.22, ease.outCubic, () => {
    // 放好時輕彈一下
    const m = p.mesh;
    tween({ duration: 0.25, easing: t => t, update: k => { m.scale.setScalar(1 + Math.sin(k * Math.PI) * 0.06); }, done: () => m.scale.setScalar(1) });
    burst(homeX(p), homeY(p));
  });
  state.piecesPlaced++;
  if (state.piecesPlaced === state.piecesTotal) later(win, 350);
  else later(fillTray, 250);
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

function updateHighlight() {
  // 太久沒有動作：提示一片拼圖該放哪裡
  if (!highlightMode && !drag && !state.finished && pieces.length && state.timerRunning && now - state.lastActionAt > 15000) {
    const candidates = traySlots.filter(p => p && !p.anim);
    if (candidates.length) {
      const p = candidates[Math.floor(Math.random() * candidates.length)];
      setHighlight(p, 'hint');
      const m = p.mesh;
      tween({ duration: 0.8, easing: t => t, update: k => { m.rotation.z = Math.sin(k * Math.PI * 4) * 0.15 * (1 - k); }, done: () => { m.rotation.z = 0; } });
      state.lastActionAt = now;
    }
  }
  if (!highlightMesh.visible) return;
  if (highlightMode === 'near') {
    highlightMaterial.color.setHex(0xfff59d);
    highlightMaterial.opacity = 0.45 + Math.sin(now / 120) * 0.1;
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
  const pxPerUnit = renderer.getSize(new THREE.Vector2()).y / layout.viewH;
  const mat = new THREE.PointsMaterial({
    map: sparkleTexture, size: Math.max(8, 0.45 * pxPerUnit), transparent: true, depthWrite: false,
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

function pickImage() {
  let url;
  do { url = localImages[Math.floor(Math.random() * localImages.length)]; }
  while (localImages.length > 1 && url === state.lastImageUrl);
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
  state.imageUrl = pickImage();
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
  showPreview(true, () => {
    if (token !== state.gameToken) return;
    startTimer();
    state.lastActionAt = now;
  });
}

function showPreview(autoClose = true, onClose) {
  previewImg.src = state.imageUrl;
  previewOverlay.classList.remove('hidden-overlay');
  const close = () => {
    previewOverlay.classList.add('hidden-overlay');
    previewOverlay.onclick = null;
    if (onClose) { const cb = onClose; onClose = null; cb(); }
  };
  if (autoClose) {
    let count = 3;
    previewCountdown.textContent = count;
    previewCountdown.style.display = 'block';
    const tick = () => {
      count--;
      if (count <= 0) close();
      else { previewCountdown.textContent = count; later(tick, 1000); }
    };
    later(tick, 1000);
    previewOverlay.onclick = close;   // 記住了也可以點一下直接開始
  } else {
    previewCountdown.style.display = 'none';
    previewOverlay.onclick = close;
  }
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

  // 拼圖由左上往右下依序跳一下，再整盤輕輕放大
  pieces.forEach(p => {
    const m = p.mesh;
    tween({
      duration: 0.5, delay: (p.r + p.c) * 0.06, easing: t => t,
      update: k => { m.position.z = BOARD_Z + Math.sin(k * Math.PI) * 0.9; }
    });
  });
  const waveTime = (state.grid * 2 - 2) * 0.06 + 0.5;
  later(() => {
    burst(layout.board.x, layout.board.y, 40, 2.2);
    tween({ duration: 0.6, easing: ease.outBack, update: k => boardGroup.scale.setScalar(1 + 0.03 * Math.sin(k * Math.PI)) });
  }, waveTime * 1000);

  fireworks();
  bounceAnimalCelebration();
  document.getElementById('final-time').textContent = timerDisplay.textContent;
  document.getElementById('final-image').src = state.imageUrl;
  document.getElementById('celebration-bg').style.backgroundImage = `url(${state.imageUrl})`;
  if (window.NickBlogProgress) {
    const level = { easy: 1, medium: 2, hard: 3 }[state.difficulty] || 1;
    window.NickBlogProgress.record('puzzle', {
      event: 'complete', level, score: Math.max(1, 600 - state.timeElapsed), seconds: state.timeElapsed
    });
  }
  later(() => showScreen('celebration'), 1800 + waveTime * 1000);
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
document.getElementById('btn-peek').addEventListener('click', () => {
  sfx.init();
  sfx.click();
  if (pieces.length) showPreview(false);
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
btnShuffle.addEventListener('click', () => {
  sfx.init();
  sfx.click();
  shuffleBatch();
});

const closeZoom = () => {
  zoomModal.classList.add('hidden-overlay');
  zoomModal.classList.remove('active');
  sfx.drop();
};
document.getElementById('reference-image').addEventListener('click', () => {
  enlargedImg.src = state.imageUrl;
  zoomModal.classList.remove('hidden-overlay');
  zoomModal.classList.add('active');
  sfx.init();
  sfx.grab();
});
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

// 測試用掛勾（不影響遊戲）
window.__puzzle = { state, get pieces() { return pieces; }, get layout() { return layout; }, buildEdges, pieceContour, edgePoints };
})();
