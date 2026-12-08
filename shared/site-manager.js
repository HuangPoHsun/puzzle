(() => {
  'use strict';

  const STORAGE_KEY = 'nickblog_learning_profile_v1';
  const MUTE_KEY = 'nickblog_global_muted_v1';
  let activeSessionStartedAt = null;
  const games = {
    'english-word-game': { name: '英文單字生存', icon: '🐟', help: '拖曳或使用方向鍵移動小魚。擊敗怪物、收集寶石升級；升級時答英文題目，答對才能選擇能力。' },
    puzzle: { name: '森林拼圖', icon: '🧩', help: '先記住完整圖片，再把右側拼圖片拖到正確位置。眼睛按鈕可再次查看原圖。' },
    'number-adventure': { name: '數字大冒險', icon: '🔢', help: '數一數畫面上的動物，再選擇正確數字。答錯時跟著語音重新數一次。' },
    match3: { name: '英文單字魔法師', icon: '🧙', help: '交換相鄰寶石，排成三個以上即可攻擊。遇到英文題目時選出正確意思，完成關卡可獲得星星。' },
    fishing: { name: '單字漁夫大冒險', icon: '🎣', help: '依照上方英文單字的順序，點擊或按鍵釣起正確字母。完成所有單字即可過關。' },
    'snake-word-game': { name: '蛇蛇單字冒險', icon: '🐍', help: '使用方向鍵、WASD 或滑動控制蛇蛇，依序吃下正確字母來拼出目標單字。' }
  };

  function currentGameId() {
    const path = location.pathname.toLowerCase();
    return Object.keys(games).find(id => path.includes(`/${id}/`)) || null;
  }

  function freshProfile() {
    return {
      version: 1,
      player: { name: '小小探險家', avatar: '🐟' },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      games: {}
    };
  }

  function load() {
    try {
      const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY));
      if (parsed && parsed.version === 1 && parsed.games) return parsed;
    } catch (_) {}
    return freshProfile();
  }

  function save(profile) {
    profile.updatedAt = new Date().toISOString();
    localStorage.setItem(STORAGE_KEY, JSON.stringify(profile));
    window.dispatchEvent(new CustomEvent('nickblog:progress-updated', { detail: profile }));
    return profile;
  }

  function ensureGame(profile, gameId) {
    profile.games[gameId] ||= {
      visits: 0,
      sessions: 0,
      completions: 0,
      correct: 0,
      attempts: 0,
      stars: 0,
      bestScore: 0,
      maxLevel: 0,
      playSeconds: 0,
      lastPlayedAt: null
    };
    return profile.games[gameId];
  }

  function record(gameId, data = {}) {
    if (!games[gameId]) return load();
    const profile = load();
    const game = ensureGame(profile, gameId);
    if (data.event === 'visit') game.visits += 1;
    if (data.event === 'start') {
      game.sessions += 1;
      activeSessionStartedAt ||= Date.now();
    }
    if (data.event === 'answer') {
      game.attempts += 1;
      if (data.correct) game.correct += 1;
    }
    if (data.event === 'complete') game.completions += 1;
    if (Number.isFinite(data.seconds)) game.playSeconds += Math.max(0, Math.round(data.seconds));
    if (Number.isFinite(data.score)) game.bestScore = Math.max(game.bestScore, data.score);
    if (Number.isFinite(data.level)) game.maxLevel = Math.max(game.maxLevel, data.level);
    if (Number.isFinite(data.stars)) game.stars = Math.max(game.stars, data.stars);
    if (data.event !== 'visit') game.lastPlayedAt = new Date().toISOString();
    return save(profile);
  }

  function updatePlayer(player) {
    const profile = load();
    profile.player = { ...profile.player, ...player };
    return save(profile);
  }

  function reset() {
    localStorage.removeItem(STORAGE_KEY);
    return freshProfile();
  }

  function setMuted(muted) {
    localStorage.setItem(MUTE_KEY, muted ? '1' : '0');
    document.querySelectorAll('audio,video').forEach(el => { el.muted = muted; });
    window.dispatchEvent(new CustomEvent('nickblog:mute-changed', { detail: { muted } }));
  }

  function isMuted() { return localStorage.getItem(MUTE_KEY) === '1'; }

  window.NickBlogProgress = { STORAGE_KEY, games, load, save, record, updatePlayer, reset, setMuted, isMuted };

  const gameId = currentGameId();

  let storedSeconds = false;
  function storeSessionTime() {
    if (!gameId || !activeSessionStartedAt || storedSeconds) return;
    storedSeconds = true;
    record(gameId, { seconds: (Date.now() - activeSessionStartedAt) / 1000 });
  }
  addEventListener('pagehide', storeSessionTime);

  function applyMute() { document.querySelectorAll('audio,video').forEach(el => { el.muted = isMuted(); }); }
  const mediaObserver = new MutationObserver(applyMute);

  function renderHomeProgress() {
    const profile = load();
    document.querySelectorAll('[data-game-id]').forEach(card => {
      const id = card.dataset.gameId;
      const stats = profile.games[id];
      if (!stats || (!stats.sessions && !stats.completions) || card.querySelector('.nb-progress-chip')) return;
      const chip = document.createElement('span');
      chip.className = 'nb-progress-chip';
      chip.textContent = stats.completions > 0 ? `⭐ 完成 ${stats.completions} 次` : `🎮 玩過 ${stats.sessions} 次`;
      card.appendChild(chip);
    });
  }

  function renderToolbar() {
    if (!gameId || document.getElementById('nb-hub-toggle')) return;
    const meta = games[gameId];
    const toggle = document.createElement('button');
    toggle.id = 'nb-hub-toggle';
    toggle.type = 'button';
    toggle.setAttribute('aria-label', '開啟學習樂園選單');
    toggle.setAttribute('aria-expanded', 'false');
    toggle.textContent = '🌿';

    const panel = document.createElement('nav');
    panel.id = 'nb-hub-panel';
    panel.dataset.open = 'false';
    panel.setAttribute('aria-label', '學習樂園工具列');
    panel.innerHTML = `
      <div class="nb-title">${meta.icon} ${meta.name}</div>
      <a href="/">🏠 回到學習樂園</a>
      <button type="button" data-action="help">❓ 遊戲玩法</button>
      <a href="/parent-dashboard/">📊 我的學習進度</a>
      <button type="button" data-action="sound">${isMuted() ? '🔇 開啟全站音效' : '🔊 關閉全站音效'}</button>`;

    const dialog = document.createElement('dialog');
    dialog.id = 'nb-help-dialog';
    dialog.innerHTML = `<div class="nb-help-inner"><h2>${meta.icon} ${meta.name}</h2><p>${meta.help}</p><button type="button">知道了，開始玩！</button></div>`;

    toggle.addEventListener('click', () => {
      const open = panel.dataset.open !== 'true';
      panel.dataset.open = String(open);
      toggle.setAttribute('aria-expanded', String(open));
    });
    panel.querySelector('[data-action="help"]').addEventListener('click', () => {
      panel.dataset.open = 'false';
      toggle.setAttribute('aria-expanded', 'false');
      dialog.showModal();
    });
    panel.querySelector('[data-action="sound"]').addEventListener('click', event => {
      const muted = !isMuted();
      setMuted(muted);
      event.currentTarget.textContent = muted ? '🔇 開啟全站音效' : '🔊 關閉全站音效';
    });
    dialog.querySelector('button').addEventListener('click', () => dialog.close());

    document.body.append(toggle, panel, dialog);
  }

  function applyCanvasAccessibility() {
    if (!gameId) return;
    const description = document.getElementById('game-a11y-description');
    document.querySelectorAll('canvas').forEach(canvas => {
      canvas.setAttribute('role', 'application');
      canvas.setAttribute('aria-label', `${games[gameId].name}遊戲區`);
      canvas.setAttribute('tabindex', '0');
      if (description) canvas.setAttribute('aria-describedby', description.id);
    });
  }
  function init() {
    applyMute();
    applyCanvasAccessibility();
    mediaObserver.observe(document.documentElement, { childList: true, subtree: true });
    new MutationObserver(applyCanvasAccessibility).observe(document.documentElement, { childList: true, subtree: true });
    renderHomeProgress();
    renderToolbar();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();

