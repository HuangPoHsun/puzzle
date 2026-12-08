// Audio Context implementation for dynamic SFX
const AudioContext = window.AudioContext || window.webkitAudioContext;
let audioCtx;

// BGM
const bgmAudio = new Audio('assets/bgm.mp3');
bgmAudio.loop = true;
bgmAudio.volume = 0.5;

const sfx = {
  init: () => {
    if (!audioCtx) audioCtx = new AudioContext();
    if (audioCtx.state === 'suspended') audioCtx.resume();
  },
  playTone: (freq, type, duration, vol=0.1) => {
    if (!audioCtx) return;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, audioCtx.currentTime);
    gain.gain.setValueAtTime(vol, audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.01, audioCtx.currentTime + duration);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + duration);
  },
  grab: () => sfx.playTone(400, 'sine', 0.1, 0.2),
  drop: () => sfx.playTone(300, 'triangle', 0.15, 0.2),
  success: () => {
    sfx.playTone(600, 'sine', 0.1, 0.2);
    setTimeout(() => sfx.playTone(800, 'sine', 0.3, 0.2), 100);
  },
  error: () => sfx.playTone(150, 'sawtooth', 0.2, 0.2),
  cheer: () => {
    [400, 500, 600, 800].forEach((freq, i) => {
      setTimeout(() => sfx.playTone(freq, 'square', 0.2, 0.1), i * 150);
    });
  },

  // ── New UI Sound Effects ──────────────────────────────
  click: () => {
    sfx.playTone(600, 'sine', 0.05, 0.15);
    setTimeout(() => sfx.playTone(1200, 'sine', 0.03, 0.05), 20);
  },

  pop: () => sfx.playTone(520, 'triangle', 0.08, 0.12),

  playBGM: () => {
    bgmAudio.currentTime = 0;
    bgmAudio.play().catch(() => {});
  },
  stopBGM: () => {
    bgmAudio.pause();
    bgmAudio.currentTime = 0;
  }
};

// ── scaleApp() ─────────────────────────────────────────────────────────────
// Design-big, scale-down: always ≤ 1, never upscale, best quality at any size.
function scaleApp() {
  const isPortrait = window.innerWidth <= window.innerHeight;
  const designW = isPortrait ? 1170 : 2532;
  const designH = isPortrait ? 2532 : 1170;

  const vw = window.visualViewport ? window.visualViewport.width  : window.innerWidth;
  const vh = window.visualViewport ? window.visualViewport.height : window.innerHeight;

  const scale = Math.min(vw / designW, vh / designH); // always ≤ 1

  const x = (vw - designW * scale) / 2;
  const y = (vh - designH * scale) / 2;

  const app = document.getElementById('app');
  app.style.width  = designW + 'px';
  app.style.height = designH + 'px';
  app.style.transformOrigin = 'top left';
  app.style.transform = `scale(${scale})`;
  app.style.position  = 'absolute';
  app.style.left = x + 'px';
  app.style.top  = y + 'px';
}

scaleApp();
window.addEventListener('resize', scaleApp);
if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', scaleApp);
  window.visualViewport.addEventListener('scroll', scaleApp);
}

// ── updateLayout() ────────────────────────────────────────────────────────
// 偵測方向，切換 portrait / landscape layout（純 CSS class，不動 inline style）
function updateLayout() {
  const isPortrait = window.innerWidth <= window.innerHeight;
  const layout = document.querySelector('.game-layout');
  const screenGame = document.getElementById('screen-game');
  const dispContainer = document.getElementById('dispatcher-container');
  if (!layout) return;

  if (isPortrait) {
    layout.classList.remove('game-layout--landscape');
    screenGame.classList.remove('game-screen--landscape');
    if (dispContainer) dispContainer.style.display = '';
    document.documentElement.style.setProperty('--dispatcher-cols', '2');  // 會被 updateDispatcherLayout 覆蓋
  } else {
    layout.classList.add('game-layout--landscape');
    screenGame.classList.add('game-screen--landscape');
    if (dispContainer) dispContainer.style.display = '';  // 確保顯示
    document.documentElement.style.setProperty('--dispatcher-cols', '1');  // landscape 單欄
  }
}

// Game State
const difficultyMap = {
  easy: { grid: 2, numInTray: 4 },
  medium: { grid: 4, numInTray: 6 },
  hard: { grid: 6, numInTray: 6 }
};

let currentState = {
  difficulty: 'easy',
  gridSize: 2,
  piecesTotal: 4,
  piecesPlaced: 0,
  timeElapsed: 0,
  timerInterval: null,
  imageUrl: '',
  piecesAvailable: [],
  piecesInTray: [],
};

// DOM Elements
const screens = {
  menu: document.getElementById('screen-menu'),
  game: document.getElementById('screen-game'),
  celebration: document.getElementById('screen-celebration')
};

const timerDisplay = document.getElementById('time-display');
const puzzleBoard = document.getElementById('puzzle-board');
const pieceDispatcher = document.getElementById('piece-dispatcher');
const imgReference = document.getElementById('img-reference');
const zoomModal = document.getElementById('image-modal');
const enlargedImg = document.getElementById('enlarged-img');

// Initialization
document.querySelectorAll('.difficulty-buttons .btn').forEach(btn => {
  btn.addEventListener('click', (e) => {
    sfx.init();
    sfx.click();
    sfx.playBGM();
    const diff = e.currentTarget.dataset.difficulty;
    startGame(diff);
  });
});

document.getElementById('btn-back').addEventListener('click', () => { sfx.click(); clearInterval(currentState.timerInterval); sfx.stopBGM(); showScreen('menu'); });
document.getElementById('btn-peek').addEventListener('click', () => {
  sfx.init();
  sfx.click();
  showPreview(false); // 點擊關閉版
});
document.getElementById('btn-restart').addEventListener('click', () => { sfx.click(); startGame(currentState.difficulty); });
document.getElementById('btn-menu').addEventListener('click', () => { sfx.click(); sfx.stopBGM(); showScreen('menu'); });
document.getElementById('btn-shuffle').addEventListener('click', () => {
  sfx.init();
  sfx.click();
  shuffleBatch();
});

// Image Zoom Logic — clicking the header thumbnail
document.getElementById('reference-image').addEventListener('click', () => {
  enlargedImg.src = currentState.imageUrl;
  zoomModal.classList.remove('hidden-overlay');
  zoomModal.classList.add('active');
  sfx.init();
  sfx.grab();
});

zoomModal.addEventListener('click', () => {
  zoomModal.classList.add('hidden-overlay');
  zoomModal.classList.remove('active');
  sfx.drop();
});

document.querySelector('.close-zoom').addEventListener('click', (e) => {
  e.stopPropagation();
  zoomModal.classList.add('hidden-overlay');
  zoomModal.classList.remove('active');
  sfx.drop();
});

function showPreview(autoClose = true) {
  const overlay = document.getElementById('preview-overlay');
  const img = document.getElementById('preview-img');
  const countdown = document.getElementById('preview-countdown');
  if (!overlay || !img) return;

  img.src = currentState.imageUrl;
  overlay.classList.remove('hidden-overlay');

  if (autoClose) {
    let count = 3;
    countdown.textContent = count;
    countdown.style.display = 'block';
    const timer = setInterval(() => {
      count--;
      if (count <= 0) {
        clearInterval(timer);
        overlay.classList.add('hidden-overlay');
      } else {
        countdown.textContent = count;
      }
    }, 1000);
  } else {
    countdown.style.display = 'none';
    // 點任意處關閉
    overlay.onclick = () => {
      overlay.classList.add('hidden-overlay');
      overlay.onclick = null;
    };
  }
}

function showScreen(screenName) {
  Object.values(screens).forEach(s => s.classList.remove('active'));
  screens[screenName].classList.remove('hidden-overlay');
  if (screenName === 'celebration') {
    screens[screenName].classList.add('active');
  } else {
    screens.celebration.classList.add('hidden-overlay');
    screens[screenName].classList.add('active');
  }
}

const localImages = [
  'assets/autumn_squirrel.png',
  'assets/winter_fox.png',
  'assets/night_owl.png',
  'assets/river_beaver.png',
  'assets/treehouse_raccoon.png',
  'assets/spring_bunny.png',
  'assets/tropical_parrot.png',
  'assets/savannah_leopard.png',
  'assets/misty_moose.png',
  'assets/rainbow_lamb.png',
  'assets/bamboo_panda.png',
  'assets/crystal_wolf.png',
  'assets/mushroom_mouse.png',
  'assets/pond_otter.png',
  'assets/ruins_tiger.png',
  'assets/frog.png',
  'assets/deer.png',
  'assets/bear.png',
  'assets/hedgehog.png',
  'assets/fox.png'
];
function getRandomImageUrl() {
  const idx = Math.floor(Math.random() * localImages.length);
  return localImages[idx];
}

function startGame(difficulty) {
  if (window.NickBlogProgress) window.NickBlogProgress.record('puzzle', { event: 'start' });
  currentState.difficulty = difficulty;
  currentState.gridSize = difficultyMap[difficulty].grid;
  currentState.piecesTotal = currentState.gridSize * currentState.gridSize;
  currentState.piecesPlaced = 0;
  currentState.timeElapsed = 0;
  currentState.imageUrl = getRandomImageUrl();
  
  // 保存 numInTray 以供 setTimeout 中使用
  const numInTray = difficultyMap[difficulty].numInTray;
  
  imgReference.src = currentState.imageUrl;
  
  // Hide shuffle button for easy mode since all 4 parts are already shown
  const btnShuffle = document.getElementById('btn-shuffle');
  if (btnShuffle) {
    btnShuffle.style.display = (difficulty === 'easy') ? 'none' : 'block';
  }
  
  setupBoard();
  startTimer();
  showScreen('game');

  // Apply layout immediately
  updateLayout();

  // 等 CSS transition 完成（0.4s）後才量 center-panel 大小
  setTimeout(() => {
    scaleApp();
    updateLayout();
    fitBoardSquare();
    syncPieceSizes();
    
    // 根據 numInTray 動態計算 dispatcher cols 和 piece-size（在 updateLayout 之後執行，確保不被覆蓋）
    updateDispatcherLayout(numInTray);
  }, 450);

  // 開場 3 秒預覽
  setTimeout(() => {
    showPreview(true);
  }, 500);
}

// updateDispatcherLayout：根據 numInTray 動態計算 cols 和 piece-size
function updateDispatcherLayout(numInTray) {
  // 決定欄數
  const cols = numInTray <= 4 ? 2 : numInTray <= 9 ? 3 : 4;
  const rows = Math.ceil(numInTray / cols);
  
  // 設計稿可用高度（portrait 2532 - 160 header - 1100 board - 40 padding/gap）
  const availH = 2532 - 160 - 1100 - 40;
  const pieceMax = Math.floor((availH - (rows - 1) * 20 - 56) / rows);
  
  // 設計稿可用寬度（1170 - 56 左右 padding）
  const availW = 1170 - 56;
  const pieceW = Math.floor((availW - (cols - 1) * 20) / cols);
  
  // 取最小值，確保不超出螢幕
  const piece = Math.min(pieceMax, pieceW);
  
  document.documentElement.style.setProperty('--piece-size', piece + 'px');
  document.documentElement.style.setProperty('--dispatcher-cols', cols);
}

// fitBoardSquare：CSS 已用 --board-size 固定大小，不需要 JS 計算
// 保留空函數供 resize handler 呼叫（向後相容）
function fitBoardSquare() {
  // 純 CSS 控制：portrait .puzzle-board { width: var(--board-size); height: var(--board-size); }
  // landscape .game-layout--landscape .puzzle-board { width: 900px; height: 900px; }
}

// syncPieceSizes：CSS 已用 --piece-size 固定大小，不需要動態計算
// 保留空函數供 ResizeObserver / resize handler 呼叫
function syncPieceSizes() {
  fitBoardSquare();
  // --piece-size 由 CSS :root 定義（540px portrait / 460px landscape）
  // dispatcher-slot 直接吃 var(--piece-size)，不需要 JS 介入
}

// Use ResizeObserver for robust sizing sync
const boardObserver = new ResizeObserver(() => {
  syncPieceSizes();
});
boardObserver.observe(puzzleBoard);

// On window resize: scale → layout → fit → sync
window.addEventListener('resize', () => {
  scaleApp();
  updateLayout();
  fitBoardSquare();
  syncPieceSizes();
});

function setupBoard() {
  puzzleBoard.innerHTML = '';
  pieceDispatcher.innerHTML = '';
  currentState.piecesAvailable = [];
  currentState.piecesInTray = [];
  
  const grid = currentState.gridSize;
  puzzleBoard.style.gridTemplateColumns = `repeat(${grid}, 1fr)`;
  puzzleBoard.style.gridTemplateRows = `repeat(${grid}, 1fr)`;
  
  // Create board cells and pieces
  for (let r = 0; r < grid; r++) {
    for (let c = 0; c < grid; c++) {
      // Cell
      const cell = document.createElement('div');
      cell.className = 'board-cell';
      cell.dataset.r = r;
      cell.dataset.c = c;
      cell.id = `cell-${r}-${c}`;
      puzzleBoard.appendChild(cell);
      
      // Piece
      const piece = document.createElement('div');
      piece.className = 'piece';
      piece.dataset.r = r;
      piece.dataset.c = c;
      
      const xPos = c === 0 ? 0 : (c * 100 / (grid-1));
      const yPos = r === 0 ? 0 : (r * 100 / (grid-1));
      
      piece.style.backgroundImage = `url(${currentState.imageUrl})`;
      piece.style.backgroundSize = `${grid * 100}% ${grid * 100}%`;
      piece.style.backgroundPosition = `${xPos}% ${yPos}%`;
      
      setupDragging(piece);
      currentState.piecesAvailable.push(piece);

      // Ghost hint：顯示該格應放的圖片片段
      const ghost = document.createElement('div');
      ghost.className = 'ghost';
      ghost.style.backgroundImage = `url(${currentState.imageUrl})`;
      ghost.style.backgroundSize = `${grid * 100}% ${grid * 100}%`;
      ghost.style.backgroundPosition = `${xPos}% ${yPos}%`;
      cell.appendChild(ghost);
    }
  }
  
  // Shuffle all pieces
  currentState.piecesAvailable.sort(() => Math.random() - 0.5);
  
  // Explicitly sync sizes before filling dispatcher
  syncPieceSizes();
  fillDispatcher();
}

function fillDispatcher() {
  const maxInTray = difficultyMap[currentState.difficulty].numInTray;
  while (currentState.piecesInTray.length < maxInTray && currentState.piecesAvailable.length > 0) {
    const p = currentState.piecesAvailable.pop();
    currentState.piecesInTray.push(p);
    
    const slot = document.createElement('div');
    slot.className = 'dispatcher-slot';
    p.style.position = 'absolute';
    p.style.left = '0';
    p.style.top = '0';
    p.style.transform = '';
    slot.appendChild(p);
    pieceDispatcher.appendChild(slot);
    
    slot.style.animation = 'popIn 0.4s ease';
    sfx.pop();
  }
}

function shuffleBatch() {
  if (currentState.piecesAvailable.length === 0 && currentState.piecesInTray.length === 0) return;
  
  currentState.piecesAvailable.push(...currentState.piecesInTray);
  currentState.piecesInTray = [];
  
  pieceDispatcher.innerHTML = '';
  
  currentState.piecesAvailable.sort(() => Math.random() - 0.5);
  
  fillDispatcher();
}

// Drag logic using pointer events for Mouse + Touch
function setupDragging(piece) {
  let isDragging = false;
  let startX = 0, startY = 0;
  let offsetX = 0, offsetY = 0;
  let originalParent = null;

  const onPointerDown = (e) => {
    if (piece.classList.contains('locked')) return;
    sfx.init();
    sfx.grab();
    isDragging = true;
    
    const clientX = e.touches ? e.touches[0].clientX : e.clientX;
    const clientY = e.touches ? e.touches[0].clientY : e.clientY;

    const rect = piece.getBoundingClientRect();
    offsetX = clientX - rect.left;
    offsetY = clientY - rect.top;
    
    originalParent = piece.parentElement;
    
    const width = rect.width;
    const height = rect.height;
    
    piece.style.position = 'fixed';
    piece.style.width = `${width}px`;
    piece.style.height = `${height}px`;
    piece.style.left = `${clientX - offsetX}px`;
    piece.style.top = `${clientY - offsetY}px`;
    piece.style.zIndex = '1000';
    piece.style.pointerEvents = 'none';
    document.body.appendChild(piece);
    
    piece.style.transform = 'scale(1.1)';
    piece.style.boxShadow = '0 10px 20px rgba(0,0,0,0.3)';
    
    e.preventDefault();
  };

  const onPointerMove = (e) => {
    if (!isDragging) return;
    const clientX = e.touches ? e.touches[0].clientX : e.clientX;
    const clientY = e.touches ? e.touches[0].clientY : e.clientY;
    
    piece.style.left = `${clientX - offsetX}px`;
    piece.style.top = `${clientY - offsetY}px`;
  };

  const onPointerUp = (e) => {
    if (!isDragging) return;
    isDragging = false;
    
    piece.style.pointerEvents = 'auto';
    piece.style.zIndex = '10';
    piece.style.transform = 'scale(1)';
    piece.style.boxShadow = '0 4px 8px rgba(0,0,0,0.2)';
    
    const clientX = e.changedTouches ? e.changedTouches[0].clientX : e.clientX;
    const clientY = e.changedTouches ? e.changedTouches[0].clientY : e.clientY;

    checkDrop(piece, clientX, clientY, originalParent);
  };

  piece.addEventListener('mousedown', onPointerDown);
  window.addEventListener('mousemove', onPointerMove);
  window.addEventListener('mouseup', onPointerUp);
  
  piece.addEventListener('touchstart', onPointerDown, {passive: false});
  window.addEventListener('touchmove', onPointerMove, {passive: false});
  window.addEventListener('touchend', onPointerUp);
}

function checkDrop(piece, x, y, originalParent) {
  piece.style.display = 'none';
  const elemBelow = document.elementFromPoint(x, y);
  piece.style.display = 'block';

  let targetCell = null;
  if (elemBelow) {
    targetCell = elemBelow.closest('.board-cell');
  }

  if (targetCell && targetCell.dataset.r === piece.dataset.r && targetCell.dataset.c === piece.dataset.c) {
    snapToCell(piece, targetCell, originalParent);
  } else {
    // 輕柔彈回，不播錯誤音效
    piece.classList.add('piece-bounce');
    piece.addEventListener('animationend', () => piece.classList.remove('piece-bounce'), { once: true });
    returnToTray(piece, originalParent);
  }
}

function snapToCell(piece, cell, originalParent) {
  sfx.success();
  piece.classList.add('locked');
  cell.classList.add('filled');

  // 隱藏 ghost
  const ghost = cell.querySelector('.ghost');
  if (ghost) ghost.style.opacity = '0';
  
  piece.style.position = 'absolute';
  piece.style.left = '0';
  piece.style.top = '0';
  piece.style.width = '100%';
  piece.style.height = '100%';
  piece.style.boxShadow = 'none';
  
  cell.appendChild(piece);
  
  const idx = currentState.piecesInTray.indexOf(piece);
  if (idx !== -1) currentState.piecesInTray.splice(idx, 1);
  
  if (originalParent && originalParent.classList.contains('dispatcher-slot')) {
    originalParent.remove();
  }
  
  currentState.piecesPlaced++;
  fillDispatcher();
  checkWin();
}

function returnToTray(piece, originalParent) {
  piece.style.position = 'absolute';
  piece.style.left = '0';
  piece.style.top = '0';
  piece.style.width = '100%';
  piece.style.height = '100%';
  if (originalParent) originalParent.appendChild(piece);
}

function startTimer() {
  clearInterval(currentState.timerInterval);
  updateTimerDisplay();
  currentState.timerInterval = setInterval(() => {
    currentState.timeElapsed++;
    updateTimerDisplay();
  }, 1000);
}

function updateTimerDisplay() {
  const m = String(Math.floor(currentState.timeElapsed / 60)).padStart(2, '0');
  const s = String(currentState.timeElapsed % 60).padStart(2, '0');
  timerDisplay.textContent = `${m}:${s}`;
}

function checkWin() {
  if (currentState.piecesPlaced === currentState.piecesTotal) {
    clearInterval(currentState.timerInterval);
    sfx.cheer();

    if (puzzleBoard) puzzleBoard.style.animation = 'popIn 0.5s ease, glow 2s ease-in-out infinite alternate';

    fireworks();
    bounceAnimalCelebration();
    document.getElementById('final-time').textContent = timerDisplay.textContent;
    document.getElementById('final-image').src = currentState.imageUrl;
    document.getElementById('celebration-bg').style.backgroundImage = `url(${currentState.imageUrl})`;
    if (window.NickBlogProgress) {
      const level = { easy: 1, medium: 2, hard: 3 }[currentState.difficulty] || 1;
      window.NickBlogProgress.record('puzzle', {
        event: 'complete', level, score: Math.max(1, 600 - currentState.timeElapsed), seconds: currentState.timeElapsed
      });
    }
    setTimeout(() => showScreen('celebration'), 1800);
  }
}

function bounceAnimalCelebration() {
  const animalImg = currentState.imageUrl;

  const spots = [
    { tx: '25%', ty: '30%' },
    { tx: '75%', ty: '25%' },
    { tx: '15%', ty: '65%' },
    { tx: '85%', ty: '60%' },
    { tx: '50%', ty: '20%' },
  ];

  spots.forEach((spot, i) => {
    const el = document.createElement('img');
    el.src = animalImg;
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
  if (window.confetti) {
    var duration = 4 * 1000;
    var animationEnd = Date.now() + duration;
    var defaults = { startVelocity: 40, spread: 360, ticks: 60, zIndex: 9999 };

    var interval = setInterval(function() {
      var timeLeft = animationEnd - Date.now();
      if (timeLeft <= 0) return clearInterval(interval);
      var particleCount = 50 * (timeLeft / duration);
      confetti(Object.assign({}, defaults, { particleCount, origin: { x: Math.random(), y: Math.random() - 0.2 } }));
    }, 250);
  }
}
