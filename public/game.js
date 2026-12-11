import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.5.0/firebase-app.js';
import {
  getAnalytics,
  isSupported as isAnalyticsSupported,
} from 'https://www.gstatic.com/firebasejs/13.5.0/firebase-analytics.js';
import {
  getAuth,
  signInAnonymously,
  onAuthStateChanged,
} from 'https://www.gstatic.com/firebasejs/13.5.0/firebase-auth.js';
import {
  getFirestore,
  collection,
  doc,
  getDoc,
  query,
  orderBy,
  limit,
  onSnapshot,
  runTransaction,
  serverTimestamp,
} from 'https://www.gstatic.com/firebasejs/13.5.0/firebase-firestore.js';

/**
 * SKY FLAP — Retro Arcade Canvas Game (Firebase Cloud Leaderboard Edition)
 * ---------------------------------------------------------------------------
 * - Firebase Anonymous Auth assigns each browser/player a persistent UID.
 * - Cloud Firestore `leaderboard/{uid}` stores { playerName, bestScore, updatedAt }.
 * - Transactions guarantee scores only update on a strictly higher personal best.
 * - One real-time `onSnapshot` listener keeps the Top 10 global leaderboard live.
 * - If Firebase is unreachable/offline, the game switches to OFFLINE mode and
 *   preserves full local gameplay and local personal best tracking.
 */

const FIREBASE_CONFIG = Object.freeze({
  apiKey: 'AIzaSyCjFrXwg9hkSZvtsr0y6mCyGSwoAD-bEuM',
  authDomain: 'itishree-flappy-bird.firebaseapp.com',
  projectId: 'itishree-flappy-bird',
  storageBucket: 'itishree-flappy-bird.firebasestorage.app',
  messagingSenderId: '114371974000',
  appId: '1:114371974000:web:e65b3ddd9294a2d38ab5b5',
  measurementId: 'G-F0K2Y2EMX0',
});

const GAME_CONFIG = Object.freeze({
  WIDTH: 400,
  HEIGHT: 600,
  GROUND_HEIGHT: 86,
  BIRD_X: 106,
  BIRD_RADIUS: 13,
  GRAVITY: 1480, // px / s^2
  FLAP_VELOCITY: -435, // px / s
  MAX_FALL_SPEED: 620, // px / s
  PIPE_WIDTH: 60,
  PIPE_CAP_HEIGHT: 22,
  BASE_PIPE_SPEED: 148, // px / s
  MAX_PIPE_SPEED: 256,
  BASE_PIPE_GAP: 152,
  MIN_PIPE_GAP: 110,
  BASE_SPAWN_INTERVAL: 1.62, // seconds
  MIN_SPAWN_INTERVAL: 1.12,
  MAX_LEADERBOARD_ENTRIES: 10,
  GAMEOVER_KEY_COOLDOWN_MS: 450,
  STORAGE_KEYS: {
    NICKNAME: 'skyflap_nickname_v1',
    BEST_SCORE: 'skyflap_best_score_v1',
    LEADERBOARD: 'skyflap_local_leaderboard_v1',
    MUTED: 'skyflap_sfx_muted_v1',
  },
});

const MEDAL_TIERS = Object.freeze([
  { id: 'platinum', name: 'PLATINUM', short: 'P', minScore: 50 },
  { id: 'gold', name: 'GOLD', short: 'G', minScore: 30 },
  { id: 'silver', name: 'SILVER', short: 'S', minScore: 15 },
  { id: 'bronze', name: 'BRONZE', short: 'B', minScore: 5 },
]);

function getMedalForScore(score) {
  for (const tier of MEDAL_TIERS) {
    if (score >= tier.minScore) {
      return tier;
    }
  }
  return null;
}

function getNextMedalTier(score) {
  const ascending = [...MEDAL_TIERS].reverse();
  for (const tier of ascending) {
    if (score < tier.minScore) {
      return tier;
    }
  }
  return null;
}

function computeDifficulty(score) {
  const level = Math.min(10, 1 + Math.floor(score / 5));
  const progress = Math.min(1, score / 45);
  const speed = GAME_CONFIG.BASE_PIPE_SPEED + (GAME_CONFIG.MAX_PIPE_SPEED - GAME_CONFIG.BASE_PIPE_SPEED) * progress;
  const gap = GAME_CONFIG.BASE_PIPE_GAP - (GAME_CONFIG.BASE_PIPE_GAP - GAME_CONFIG.MIN_PIPE_GAP) * progress;
  const spawnInterval =
    GAME_CONFIG.BASE_SPAWN_INTERVAL -
    (GAME_CONFIG.BASE_SPAWN_INTERVAL - GAME_CONFIG.MIN_SPAWN_INTERVAL) * progress;

  return {
    level,
    speed,
    gap,
    spawnInterval,
    movingPipesEnabled: level >= 4,
  };
}

/**
 * Local Storage Helper for player preferences & offline fallback.
 * Note: Old local leaderboard entries are intentionally NOT migrated to Firestore.
 */
class LocalStorageProvider {
  constructor(keys) {
    this.keys = keys;
  }

  _safeRead(key, fallback = null) {
    try {
      const value = window.localStorage.getItem(key);
      return value !== null ? value : fallback;
    } catch {
      return fallback;
    }
  }

  _safeWrite(key, value) {
    try {
      window.localStorage.setItem(key, value);
      return true;
    } catch {
      return false;
    }
  }

  getNickname() {
    return (this._safeRead(this.keys.NICKNAME, '') || '').trim();
  }

  setNickname(nickname) {
    const clean = nickname.trim().toUpperCase().slice(0, 12);
    this._safeWrite(this.keys.NICKNAME, clean);
    return clean;
  }

  getPersonalBest() {
    const raw = parseInt(this._safeRead(this.keys.BEST_SCORE, '0'), 10);
    return Number.isFinite(raw) && raw > 0 ? raw : 0;
  }

  setPersonalBest(score) {
    this._safeWrite(this.keys.BEST_SCORE, String(Math.max(0, Math.floor(score))));
  }

  getMuted() {
    return this._safeRead(this.keys.MUTED, 'false') === 'true';
  }

  setMuted(muted) {
    this._safeWrite(this.keys.MUTED, muted ? 'true' : 'false');
  }
}

/**
 * Firebase Auth + Cloud Firestore Real-Time Leaderboard Service
 */
class CloudLeaderboardService {
  constructor(config) {
    this.config = config;
    this.app = null;
    this.auth = null;
    this.db = null;
    this.uid = null;
    this.status = 'OFFLINE'; // 'CLOUD' | 'OFFLINE'
    this.statusNote = 'Connecting to Firebase...';
    this.entries = [];
    this.unsubscribeLeaderboard = null;
    this.authInitialized = false;
    this.callbacks = {
      onStatusChange: () => {},
      onLeaderboardChange: () => {},
      onPersonalBestSync: () => {},
      onUidChange: () => {},
    };
  }

  init(callbacks = {}) {
    this.callbacks = { ...this.callbacks, ...callbacks };

    window.addEventListener('online', () => {
      if (this.uid && this.db) {
        this._attachLeaderboardListener();
      }
    });
    window.addEventListener('offline', () => {
      this._setStatus('OFFLINE', 'Browser offline — local play active');
    });

    try {
      this.app = initializeApp(this.config);
      this.auth = getAuth(this.app);
      this.db = getFirestore(this.app);

      isAnalyticsSupported()
        .then((supported) => {
          if (supported && this.app) {
            getAnalytics(this.app);
          }
        })
        .catch(() => {});

      onAuthStateChanged(this.auth, async (user) => {
        if (!user) {
          if (!this.authInitialized) {
            this.authInitialized = true;
            try {
              await signInAnonymously(this.auth);
            } catch (err) {
              console.warn('Firebase anonymous auth failed, running offline:', err);
              this._setStatus('OFFLINE', 'Cloud auth unavailable — local play active');
            }
          }
          return;
        }

        this.uid = user.uid;
        this.callbacks.onUidChange(this.uid);
        await this._syncOwnCloudBest();
        this._attachLeaderboardListener();
      });
    } catch (err) {
      console.warn('Firebase initialization failed, running offline:', err);
      this._setStatus('OFFLINE', 'Cloud unavailable — local play active');
    }
  }

  _setStatus(status, note) {
    this.status = status;
    this.statusNote = note;
    this.callbacks.onStatusChange(status, note);
  }

  async _syncOwnCloudBest() {
    if (!this.db || !this.uid) return;
    try {
      const playerRef = doc(this.db, 'leaderboard', this.uid);
      const snap = await getDoc(playerRef);
      if (snap.exists()) {
        const cloudScore = Number(snap.data().bestScore) || 0;
        this.callbacks.onPersonalBestSync(cloudScore);
      } else {
        this.callbacks.onPersonalBestSync(0);
      }
    } catch (err) {
      console.warn('Failed to fetch cloud personal best:', err);
    }
  }

  _attachLeaderboardListener() {
    if (!this.db || !this.uid) return;
    if (this.unsubscribeLeaderboard) {
      this.unsubscribeLeaderboard();
      this.unsubscribeLeaderboard = null;
    }

    const q = query(
      collection(this.db, 'leaderboard'),
      orderBy('bestScore', 'desc'),
      limit(GAME_CONFIG.MAX_LEADERBOARD_ENTRIES)
    );

    this.unsubscribeLeaderboard = onSnapshot(
      q,
      { includeMetadataChanges: true },
      (snapshot) => {
        const rows = [];
        snapshot.forEach((docSnap) => {
          const data = docSnap.data();
          if (!data || typeof data.playerName !== 'string' || !Number.isFinite(data.bestScore)) {
            return;
          }
          const ts = data.updatedAt && typeof data.updatedAt.toMillis === 'function'
            ? data.updatedAt.toMillis()
            : Number.MAX_SAFE_INTEGER;
          rows.push({
            uid: docSnap.id,
            playerName: data.playerName,
            bestScore: Math.floor(data.bestScore),
            updatedAtMs: ts,
          });
        });

        rows.sort(
          (a, b) =>
            b.bestScore - a.bestScore ||
            a.updatedAtMs - b.updatedAtMs ||
            a.playerName.localeCompare(b.playerName)
        );

        this.entries = rows;
        const isOnline = navigator.onLine !== false && !snapshot.metadata.fromCache;
        if (isOnline) {
          this._setStatus('CLOUD', 'Live Firestore sync active');
        } else {
          this._setStatus('OFFLINE', 'Cached view — waiting for network');
        }

        const ownRow = rows.find((r) => r.uid === this.uid);
        if (ownRow) {
          this.callbacks.onPersonalBestSync(ownRow.bestScore);
        }
        this.callbacks.onLeaderboardChange(rows);
      },
      (err) => {
        console.warn('Firestore leaderboard listener error:', err);
        this._setStatus('OFFLINE', 'Cloud sync error — local play active');
        this.callbacks.onLeaderboardChange(this.entries);
      }
    );
  }

  async submitPersonalBest({ playerName, score }) {
    const cleanScore = Math.max(0, Math.floor(score));
    if (!this.db || !this.uid || navigator.onLine === false) {
      return { synced: false, updated: false, bestScore: cleanScore };
    }

    const cleanName = (playerName || 'PILOT').trim().toUpperCase().slice(0, 12);
    const playerRef = doc(this.db, 'leaderboard', this.uid);

    try {
      const txResult = await runTransaction(this.db, async (transaction) => {
        const snap = await transaction.get(playerRef);
        if (snap.exists()) {
          const existingBest = Number(snap.data().bestScore) || 0;
          if (cleanScore <= existingBest) {
            return { updated: false, bestScore: existingBest };
          }
        } else if (cleanScore <= 0) {
          return { updated: false, bestScore: 0 };
        }

        transaction.set(playerRef, {
          playerName: cleanName,
          bestScore: cleanScore,
          updatedAt: serverTimestamp(),
        });
        return { updated: true, bestScore: cleanScore };
      });

      this._setStatus('CLOUD', 'Live Firestore sync active');
      return { synced: true, ...txResult };
    } catch (err) {
      console.warn('Cloud score transaction failed, preserving local play:', err);
      this._setStatus('OFFLINE', 'Cloud write failed — local play active');
      return { synced: false, updated: false, bestScore: cleanScore };
    }
  }
}

/**
 * Web Audio API Retro Chiptune Sound Synthesizer
 */
class RetroSoundEngine {
  constructor(initialMuted = false) {
    this.muted = initialMuted;
    this.ctx = null;
  }

  _ensureContext() {
    if (this.muted) return null;
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
  }

  isMuted() {
    return this.muted;
  }

  _playTone({ type = 'square', startFreq, endFreq, duration, volume = 0.12, delay = 0 }) {
    const ctx = this._ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = type;
    osc.frequency.setValueAtTime(startFreq, now);
    if (endFreq !== undefined && endFreq !== startFreq) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), now + duration);
    }

    gain.gain.setValueAtTime(volume, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(now);
    osc.stop(now + duration + 0.01);
  }

  playFlap() {
    this._playTone({ type: 'triangle', startFreq: 290, endFreq: 540, duration: 0.09, volume: 0.14 });
  }

  playScore() {
    this._playTone({ type: 'square', startFreq: 660, endFreq: 660, duration: 0.07, volume: 0.09 });
    this._playTone({ type: 'square', startFreq: 990, endFreq: 990, duration: 0.12, volume: 0.09, delay: 0.065 });
  }

  playLevelUp() {
    this._playTone({ type: 'square', startFreq: 523.25, duration: 0.08, volume: 0.1, delay: 0 });
    this._playTone({ type: 'square', startFreq: 659.25, duration: 0.08, volume: 0.1, delay: 0.08 });
    this._playTone({ type: 'square', startFreq: 783.99, duration: 0.14, volume: 0.11, delay: 0.16 });
  }

  playCrash() {
    this._playTone({ type: 'sawtooth', startFreq: 220, endFreq: 55, duration: 0.28, volume: 0.18 });
    this._playTone({ type: 'square', startFreq: 140, endFreq: 42, duration: 0.24, volume: 0.12, delay: 0.04 });
  }

  playClick() {
    this._playTone({ type: 'square', startFreq: 480, endFreq: 620, duration: 0.05, volume: 0.07 });
  }
}

class SkyFlapGame {
  constructor() {
    this.storage = new LocalStorageProvider(GAME_CONFIG.STORAGE_KEYS);
    this.cloud = new CloudLeaderboardService(FIREBASE_CONFIG);
    this.sfx = new RetroSoundEngine(this.storage.getMuted());

    // DOM Elements
    this.canvas = document.getElementById('gameCanvas');
    this.ctx = this.canvas.getContext('2d');

    this.hudNickname = document.getElementById('hudNickname');
    this.hudScore = document.getElementById('hudScore');
    this.hudLevel = document.getElementById('hudLevel');
    this.hudBest = document.getElementById('hudBest');

    this.muteBtn = document.getElementById('muteBtn');
    this.muteIcon = document.getElementById('muteIcon');
    this.muteLabel = document.getElementById('muteLabel');
    this.editNicknameBtn = document.getElementById('editNicknameBtn');

    this.nicknameScreen = document.getElementById('nicknameScreen');
    this.nicknameForm = document.getElementById('nicknameForm');
    this.nicknameInput = document.getElementById('nicknameInput');
    this.nicknameError = document.getElementById('nicknameError');

    this.startScreen = document.getElementById('startScreen');
    this.startBestScore = document.getElementById('startBestScore');
    this.startBestMedal = document.getElementById('startBestMedal');
    this.startGameBtn = document.getElementById('startGameBtn');

    this.gameOverScreen = document.getElementById('gameOverScreen');
    this.newBestBanner = document.getElementById('newBestBanner');
    this.earnedMedalBadge = document.getElementById('earnedMedalBadge');
    this.earnedMedalIcon = document.getElementById('earnedMedalIcon');
    this.earnedMedalName = document.getElementById('earnedMedalName');
    this.finalScore = document.getElementById('finalScore');
    this.finalBest = document.getElementById('finalBest');
    this.finalLevel = document.getElementById('finalLevel');
    this.nextMilestoneText = document.getElementById('nextMilestoneText');
    this.restartBtn = document.getElementById('restartBtn');
    this.changePilotBtn = document.getElementById('changePilotBtn');

    this.leaderboardList = document.getElementById('leaderboardList');
    this.milestonesList = document.getElementById('milestonesList');
    this.cloudStatusBadge = document.getElementById('cloudStatusBadge');
    this.cloudStatusNote = document.getElementById('cloudStatusNote');
    this.playerUidBadge = document.getElementById('playerUidBadge');

    // Runtime state
    this.state = 'nickname'; // 'nickname' | 'start' | 'playing' | 'gameover'
    this.nickname = this.storage.getNickname();
    this.offlineBest = this.storage.getPersonalBest();
    this.cloudBest = null;
    this.personalBest = this.offlineBest;
    this.leaderboardEntries = [];
    this.gameOverAt = 0;

    // World entities
    this.bird = this._createInitialBird();
    this.pipes = [];
    this.particles = [];
    this.popups = [];
    this.clouds = this._createClouds();
    this.stars = this._createStars();
    this.groundOffset = 0;
    this.spawnTimer = 0;
    this.score = 0;
    this.level = 1;
    this.shakeTimer = 0;
    this.flashAlpha = 0;
    this.idleTime = 0;
    this.lastFrameTime = performance.now();

    this._bindEvents();
    this._syncAudioUI();
    this._syncCloudStatusUI('OFFLINE', 'Connecting to Firebase...');
    this._syncHeaderAndStats();
    this._renderLeaderboard();

    this.cloud.init({
      onStatusChange: (status, note) => {
        this._syncCloudStatusUI(status, note);
        this._refreshActivePersonalBest();
        this._renderLeaderboard();
      },
      onLeaderboardChange: (entries) => {
        this.leaderboardEntries = entries;
        this._renderLeaderboard();
      },
      onPersonalBestSync: (cloudScore) => {
        this.cloudBest = Math.max(this.cloudBest ?? 0, cloudScore);
        this._refreshActivePersonalBest();
        this._syncHeaderAndStats();
      },
      onUidChange: (uid) => {
        const shortUid = uid ? `${uid.slice(0, 6)}...` : '---';
        this.playerUidBadge.textContent = `UID: ${shortUid}`;
        this.playerUidBadge.title = `Anonymous Player UID: ${uid}`;
      },
    });

    if (this.nickname) {
      this.showStartScreen();
    } else {
      this.showNicknameScreen();
    }

    requestAnimationFrame((ts) => this._loop(ts));
  }

  _createInitialBird() {
    return {
      x: GAME_CONFIG.BIRD_X,
      y: (GAME_CONFIG.HEIGHT - GAME_CONFIG.GROUND_HEIGHT) * 0.45,
      vy: 0,
      rotation: 0,
      wingPhase: 0,
      alive: true,
    };
  }

  _createClouds() {
    return [
      { x: 40, y: 78, w: 66, speed: 14 },
      { x: 185, y: 124, w: 82, speed: 18 },
      { x: 320, y: 66, w: 58, speed: 12 },
    ];
  }

  _createStars() {
    const stars = [];
    for (let i = 0; i < 24; i += 1) {
      stars.push({
        x: ((i * 73) % (GAME_CONFIG.WIDTH - 16)) + 8,
        y: ((i * 47) % 210) + 16,
        size: i % 3 === 0 ? 2 : 1,
        phase: i * 0.6,
      });
    }
    return stars;
  }

  _bindEvents() {
    // Nickname submission
    this.nicknameForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const raw = this.nicknameInput.value.trim();
      if (raw.length < 2) {
        this.nicknameError.textContent = 'Enter at least 2 characters.';
        this.nicknameInput.focus();
        return;
      }
      if (!/^[a-zA-Z0-9 _-]+$/.test(raw)) {
        this.nicknameError.textContent = 'Use letters, numbers, spaces, _ or -.';
        this.nicknameInput.focus();
        return;
      }

      this.nicknameError.textContent = '';
      this.nickname = this.storage.setNickname(raw);
      this.sfx.playClick();
      this._syncHeaderAndStats();
      this._renderLeaderboard();
      this.showStartScreen();
    });

    this.editNicknameBtn.addEventListener('click', () => {
      this.sfx.playClick();
      this.showNicknameScreen();
    });

    this.changePilotBtn.addEventListener('click', () => {
      this.sfx.playClick();
      this.showNicknameScreen();
    });

    this.startGameBtn.addEventListener('click', () => {
      this.startFlight();
    });

    this.restartBtn.addEventListener('click', () => {
      this.startFlight();
    });

    this.muteBtn.addEventListener('click', () => {
      const nextMuted = !this.sfx.isMuted();
      this.sfx.setMuted(nextMuted);
      this.storage.setMuted(nextMuted);
      this._syncAudioUI();
      if (!nextMuted) {
        this.sfx.playClick();
      }
    });

    // Unified Pointer Controls on Canvas (mouse + touch)
    this.canvas.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (this.state === 'playing') {
        this.flap();
      } else if (this.state === 'start') {
        this.startFlight();
      }
    });

    // Keyboard Controls
    window.addEventListener('keydown', (e) => {
      const activeTag = document.activeElement ? document.activeElement.tagName : '';
      const isTyping = activeTag === 'INPUT' || activeTag === 'TEXTAREA';
      if (isTyping) return;

      if (e.code === 'KeyM') {
        e.preventDefault();
        this.muteBtn.click();
        return;
      }

      const isFlapKey = e.code === 'Space' || e.code === 'ArrowUp' || e.code === 'KeyW';
      const isConfirmKey = e.code === 'Enter' || e.code === 'Space';

      if (this.state === 'playing' && isFlapKey) {
        e.preventDefault();
        if (!e.repeat) {
          this.flap();
        }
        return;
      }

      if (this.state === 'start' && (isFlapKey || isConfirmKey)) {
        e.preventDefault();
        if (!e.repeat) {
          this.startFlight();
        }
        return;
      }

      if (this.state === 'gameover' && (isFlapKey || isConfirmKey)) {
        e.preventDefault();
        const elapsed = performance.now() - this.gameOverAt;
        if (!e.repeat && elapsed >= GAME_CONFIG.GAMEOVER_KEY_COOLDOWN_MS) {
          this.startFlight();
        }
      }
    });
  }

  _syncCloudStatusUI(status, note) {
    const isCloud = status === 'CLOUD';
    this.cloudStatusBadge.textContent = isCloud ? 'CLOUD' : 'OFFLINE';
    this.cloudStatusBadge.classList.toggle('status-cloud', isCloud);
    this.cloudStatusBadge.classList.toggle('status-offline', !isCloud);
    this.cloudStatusNote.textContent = note;
  }

  _refreshActivePersonalBest() {
    if (this.cloud.status === 'CLOUD' && this.cloudBest !== null) {
      this.personalBest = this.cloudBest;
    } else {
      this.personalBest = this.offlineBest;
    }
    this._syncHeaderAndStats();
  }

  _syncAudioUI() {
    const muted = this.sfx.isMuted();
    this.muteBtn.setAttribute('aria-pressed', muted ? 'true' : 'false');
    this.muteIcon.textContent = muted ? '🔇' : '🔊';
    this.muteLabel.textContent = muted ? 'SFX OFF' : 'SFX ON';
  }

  _syncHeaderAndStats() {
    this.hudNickname.textContent = this.nickname || '---';
    this.hudScore.textContent = String(this.score);
    this.hudLevel.textContent = String(this.level);
    this.hudBest.textContent = String(this.personalBest);

    this.startBestScore.textContent = String(this.personalBest);
    const bestMedal = getMedalForScore(this.personalBest);
    this.startBestMedal.textContent = bestMedal ? bestMedal.name : 'NONE';

    // Highlight unlocked milestones in side panel
    const items = this.milestonesList.querySelectorAll('.milestone-item');
    items.forEach((el) => {
      const medalId = el.getAttribute('data-medal');
      const tier = MEDAL_TIERS.find((t) => t.id === medalId);
      if (tier && this.personalBest >= tier.minScore) {
        el.classList.add('unlocked');
      } else {
        el.classList.remove('unlocked');
      }
    });
  }

  _renderLeaderboard() {
    const entries = this.leaderboardEntries;
    this.leaderboardList.innerHTML = '';

    if (entries.length === 0) {
      const empty = document.createElement('li');
      empty.className = 'leaderboard-empty';
      empty.textContent =
        this.cloud.status === 'CLOUD'
          ? 'No global scores yet. Complete a flight to claim #1!'
          : 'Offline mode: Global leaderboard unavailable. Local play remains active!';
      this.leaderboardList.appendChild(empty);
      return;
    }

    entries.forEach((entry, index) => {
      const row = document.createElement('li');
      row.className = 'lb-row';
      if (index === 0) row.classList.add('is-top-1');
      if (this.cloud.uid && entry.uid === this.cloud.uid) {
        row.classList.add('is-current-pilot');
      }

      const rank = document.createElement('span');
      rank.className = 'lb-rank';
      rank.textContent = `#${index + 1}`;

      const nameWrap = document.createElement('div');
      const nameEl = document.createElement('div');
      nameEl.className = 'lb-name';
      nameEl.textContent = entry.playerName;
      const metaEl = document.createElement('div');
      metaEl.className = 'lb-meta';
      const tier = getMedalForScore(entry.bestScore);
      const isSelf = this.cloud.uid && entry.uid === this.cloud.uid;
      metaEl.textContent = isSelf ? 'YOU' : tier ? tier.name : 'PILOT';
      nameWrap.appendChild(nameEl);
      nameWrap.appendChild(metaEl);

      const medalDot = document.createElement('span');
      medalDot.className = 'medal-dot';
      if (tier) {
        medalDot.classList.add(tier.id);
        medalDot.textContent = tier.short;
        medalDot.title = `${tier.name} Medal`;
      } else {
        medalDot.textContent = '—';
        medalDot.title = 'No medal';
      }

      const scoreEl = document.createElement('span');
      scoreEl.className = 'lb-score';
      scoreEl.textContent = String(entry.bestScore);

      row.appendChild(rank);
      row.appendChild(nameWrap);
      row.appendChild(medalDot);
      row.appendChild(scoreEl);
      this.leaderboardList.appendChild(row);
    });
  }

  _hideAllOverlays() {
    this.nicknameScreen.classList.add('hidden');
    this.startScreen.classList.add('hidden');
    this.gameOverScreen.classList.add('hidden');
  }

  showNicknameScreen() {
    this.state = 'nickname';
    this._resetWorld();
    this._hideAllOverlays();
    this.nicknameScreen.classList.remove('hidden');
    this.nicknameInput.value = this.nickname || '';
    this.nicknameError.textContent = '';
    window.setTimeout(() => this.nicknameInput.focus(), 20);
  }

  showStartScreen() {
    this.state = 'start';
    this._resetWorld();
    this._hideAllOverlays();
    this._syncHeaderAndStats();
    this.startScreen.classList.remove('hidden');
  }

  _resetWorld() {
    this.bird = this._createInitialBird();
    this.pipes = [];
    this.particles = [];
    this.popups = [];
    this.score = 0;
    this.level = 1;
    this.spawnTimer = 0.25;
    this.shakeTimer = 0;
    this.flashAlpha = 0;
    this.hudScore.textContent = '0';
    this.hudLevel.textContent = '1';
  }

  startFlight() {
    if (!this.nickname) {
      this.showNicknameScreen();
      return;
    }
    this._resetWorld();
    this._hideAllOverlays();
    this.state = 'playing';
    this.flap();
  }

  flap() {
    if (this.state !== 'playing') return;
    this.bird.vy = GAME_CONFIG.FLAP_VELOCITY;
    this.bird.wingPhase = Math.PI;
    this.sfx.playFlap();
    this._spawnFlapParticles();
  }

  _spawnFlapParticles() {
    for (let i = 0; i < 5; i += 1) {
      this.particles.push({
        x: this.bird.x - 10,
        y: this.bird.y + 4 + (Math.random() - 0.5) * 8,
        vx: -55 - Math.random() * 65,
        vy: 30 + (Math.random() - 0.5) * 60,
        life: 0.32 + Math.random() * 0.14,
        maxLife: 0.45,
        size: 3 + Math.random() * 2,
        color: i % 2 === 0 ? '#fff5a5' : '#ffffff',
      });
    }
  }

  _spawnExplosionParticles() {
    for (let i = 0; i < 16; i += 1) {
      const angle = (Math.PI * 2 * i) / 16;
      const speed = 70 + Math.random() * 140;
      this.particles.push({
        x: this.bird.x,
        y: this.bird.y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        life: 0.45 + Math.random() * 0.25,
        maxLife: 0.7,
        size: 4,
        color: i % 2 === 0 ? '#ff4d6d' : '#ffd447',
      });
    }
  }

  _spawnPopup(text, x, y, color = '#ffd447') {
    this.popups.push({
      text,
      x,
      y,
      vy: -48,
      life: 0.85,
      maxLife: 0.85,
      color,
    });
  }

  _spawnPipe(difficulty) {
    const playableHeight = GAME_CONFIG.HEIGHT - GAME_CONFIG.GROUND_HEIGHT;
    const minMargin = 54;
    const maxCenter = playableHeight - minMargin - difficulty.gap / 2;
    const minCenter = minMargin + difficulty.gap / 2;
    const gapCenter = minCenter + Math.random() * Math.max(10, maxCenter - minCenter);

    const canOscillate = difficulty.movingPipesEnabled && Math.random() < 0.45;

    this.pipes.push({
      x: GAME_CONFIG.WIDTH + 16,
      baseCenter: gapCenter,
      gapCenter,
      gap: difficulty.gap,
      passed: false,
      oscillate: canOscillate,
      oscAmp: canOscillate ? 22 + Math.min(18, (difficulty.level - 4) * 3) : 0,
      oscSpeed: 1.8 + Math.random() * 0.8,
      oscPhase: Math.random() * Math.PI * 2,
    });
  }

  _triggerGameOver() {
    if (this.state !== 'playing') return;
    this.state = 'gameover';
    this.bird.alive = false;
    this.gameOverAt = performance.now();
    this.shakeTimer = 0.26;
    this.flashAlpha = 0.7;
    this.sfx.playCrash();
    this._spawnExplosionParticles();

    const prevBest = this.personalBest;
    const isNewBest = this.score > prevBest;
    if (isNewBest) {
      this.personalBest = this.score;
      if (this.cloud.status === 'CLOUD') {
        this.cloudBest = this.score;
      } else {
        this.offlineBest = this.score;
        this.storage.setPersonalBest(this.score);
      }
    }

    this._syncHeaderAndStats();
    this._populateGameOverModal(isNewBest);
    this.gameOverScreen.classList.remove('hidden');

    if (isNewBest && this.score > 0) {
      this.cloud
        .submitPersonalBest({
          playerName: this.nickname,
          score: this.score,
        })
        .then((res) => {
          if (res.synced && res.bestScore > this.personalBest) {
            this.cloudBest = res.bestScore;
            this.personalBest = res.bestScore;
            this._syncHeaderAndStats();
            if (this.state === 'gameover') {
              this.finalBest.textContent = String(this.personalBest);
            }
          }
        });
    }
  }

  _populateGameOverModal(isNewBest) {
    this.finalScore.textContent = String(this.score);
    this.finalBest.textContent = String(this.personalBest);
    this.finalLevel.textContent = String(this.level);

    if (isNewBest && this.score > 0) {
      this.newBestBanner.classList.remove('hidden');
    } else {
      this.newBestBanner.classList.add('hidden');
    }

    const medal = getMedalForScore(this.score);
    this.earnedMedalBadge.className = 'medal-badge';
    if (medal) {
      this.earnedMedalBadge.classList.add(`medal-${medal.id}`);
      this.earnedMedalIcon.textContent = medal.short;
      this.earnedMedalName.textContent = medal.name;
      this.earnedMedalBadge.setAttribute('aria-label', `${medal.name} medal`);
    } else {
      this.earnedMedalBadge.classList.add('medal-none');
      this.earnedMedalIcon.textContent = '—';
      this.earnedMedalName.textContent = 'NONE';
      this.earnedMedalBadge.setAttribute('aria-label', 'No medal');
    }

    const nextTier = getNextMedalTier(this.score);
    if (nextTier) {
      const remaining = nextTier.minScore - this.score;
      this.nextMilestoneText.textContent = `Next medal: ${nextTier.name} in ${remaining} pt${remaining === 1 ? '' : 's'} (${nextTier.minScore}+)`;
    } else {
      this.nextMilestoneText.textContent = 'Top Platinum tier unlocked! True Arcade Ace!';
    }
  }

  _loop(now) {
    const rawDt = (now - this.lastFrameTime) / 1000;
    this.lastFrameTime = now;
    const dt = Math.min(0.05, Math.max(0.001, rawDt));

    this._update(dt);
    this._render();

    requestAnimationFrame((ts) => this._loop(ts));
  }

  _update(dt) {
    this.idleTime += dt;
    const difficulty = computeDifficulty(this.score);
    const groundY = GAME_CONFIG.HEIGHT - GAME_CONFIG.GROUND_HEIGHT;

    if (this.shakeTimer > 0) {
      this.shakeTimer = Math.max(0, this.shakeTimer - dt);
    }
    if (this.flashAlpha > 0) {
      this.flashAlpha = Math.max(0, this.flashAlpha - dt * 2.4);
    }

    // Update clouds gently in all states except frozen crash
    const cloudFactor = this.state === 'gameover' ? 0.15 : 1;
    for (const cloud of this.clouds) {
      cloud.x -= cloud.speed * cloudFactor * dt;
      if (cloud.x + cloud.w < -10) {
        cloud.x = GAME_CONFIG.WIDTH + 20;
      }
    }

    // Update particles & floating popups
    this.particles = this.particles.filter((p) => {
      p.life -= dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      return p.life > 0;
    });

    this.popups = this.popups.filter((pop) => {
      pop.life -= dt;
      pop.y += pop.vy * dt;
      return pop.life > 0;
    });

    if (this.state === 'start' || this.state === 'nickname') {
      // Hover idle bobbing animation
      this.groundOffset = (this.groundOffset + 80 * dt) % 24;
      this.bird.y = groundY * 0.44 + Math.sin(this.idleTime * 4) * 8;
      this.bird.rotation = Math.sin(this.idleTime * 4) * 0.08;
      this.bird.wingPhase += dt * 10;
      return;
    }

    if (this.state === 'gameover') {
      // Bird falls to ground after collision
      if (this.bird.y + GAME_CONFIG.BIRD_RADIUS < groundY) {
        this.bird.vy = Math.min(GAME_CONFIG.MAX_FALL_SPEED, this.bird.vy + GAME_CONFIG.GRAVITY * dt);
        this.bird.y = Math.min(groundY - GAME_CONFIG.BIRD_RADIUS, this.bird.y + this.bird.vy * dt);
        this.bird.rotation = Math.min(Math.PI * 0.5, this.bird.rotation + dt * 5);
      }
      return;
    }

    // Playing state
    this.groundOffset = (this.groundOffset + difficulty.speed * dt) % 24;

    // Bird physics
    this.bird.vy = Math.min(GAME_CONFIG.MAX_FALL_SPEED, this.bird.vy + GAME_CONFIG.GRAVITY * dt);
    this.bird.y += this.bird.vy * dt;
    this.bird.wingPhase += dt * (this.bird.vy < 0 ? 18 : 9);

    // Prevent leaving top of screen
    if (this.bird.y - GAME_CONFIG.BIRD_RADIUS < 0) {
      this.bird.y = GAME_CONFIG.BIRD_RADIUS;
      if (this.bird.vy < 0) this.bird.vy = 0;
    }

    // Bird rotation based on vertical velocity
    const targetRot =
      this.bird.vy < 0
        ? -0.42
        : Math.min(Math.PI * 0.45, ((this.bird.vy / GAME_CONFIG.MAX_FALL_SPEED) * Math.PI) / 2);
    this.bird.rotation += (targetRot - this.bird.rotation) * Math.min(1, dt * 12);

    // Spawn pipes
    this.spawnTimer -= dt;
    if (this.spawnTimer <= 0) {
      this._spawnPipe(difficulty);
      this.spawnTimer = difficulty.spawnInterval;
    }

    // Move pipes, score, and collision checks
    for (const pipe of this.pipes) {
      pipe.x -= difficulty.speed * dt;
      if (pipe.oscillate) {
        pipe.oscPhase += pipe.oscSpeed * dt;
        const rawCenter = pipe.baseCenter + Math.sin(pipe.oscPhase) * pipe.oscAmp;
        const minC = 52 + pipe.gap / 2;
        const maxC = groundY - 52 - pipe.gap / 2;
        pipe.gapCenter = Math.max(minC, Math.min(maxC, rawCenter));
      }

      // Score check when bird center passes pipe center
      if (!pipe.passed && pipe.x + GAME_CONFIG.PIPE_WIDTH / 2 < this.bird.x) {
        pipe.passed = true;
        this.score += 1;
        const newDifficulty = computeDifficulty(this.score);
        const leveledUp = newDifficulty.level > this.level;
        this.level = newDifficulty.level;

        this.hudScore.textContent = String(this.score);
        this.hudLevel.textContent = String(this.level);
        if (this.score > this.personalBest) {
          this.hudBest.textContent = String(this.score);
        }

        if (leveledUp) {
          this.sfx.playLevelUp();
          this._spawnPopup(`LEVEL ${this.level}!`, this.bird.x + 12, this.bird.y - 28, '#4deeea');
        } else {
          this.sfx.playScore();
          this._spawnPopup('+1', this.bird.x + 8, this.bird.y - 22, '#ffd447');
        }
      }

      // Collision check (circle vs top & bottom pipe rects)
      const topHeight = pipe.gapCenter - pipe.gap / 2;
      const bottomY = pipe.gapCenter + pipe.gap / 2;
      const hitTop = this._circleRectCollide(
        this.bird.x,
        this.bird.y,
        GAME_CONFIG.BIRD_RADIUS - 1,
        pipe.x,
        0,
        GAME_CONFIG.PIPE_WIDTH,
        topHeight
      );
      const hitBottom = this._circleRectCollide(
        this.bird.x,
        this.bird.y,
        GAME_CONFIG.BIRD_RADIUS - 1,
        pipe.x,
        bottomY,
        GAME_CONFIG.PIPE_WIDTH,
        groundY - bottomY
      );

      if (hitTop || hitBottom) {
        this._triggerGameOver();
        return;
      }
    }

    // Remove off-screen pipes
    this.pipes = this.pipes.filter((pipe) => pipe.x + GAME_CONFIG.PIPE_WIDTH > -20);

    // Ground collision
    if (this.bird.y + GAME_CONFIG.BIRD_RADIUS >= groundY) {
      this.bird.y = groundY - GAME_CONFIG.BIRD_RADIUS;
      this._triggerGameOver();
    }
  }

  _circleRectCollide(cx, cy, r, rx, ry, rw, rh) {
    if (rw <= 0 || rh <= 0) return false;
    const closestX = Math.max(rx, Math.min(cx, rx + rw));
    const closestY = Math.max(ry, Math.min(cy, ry + rh));
    const dx = cx - closestX;
    const dy = cy - closestY;
    return dx * dx + dy * dy <= r * r;
  }

  _render() {
    const ctx = this.ctx;
    const W = GAME_CONFIG.WIDTH;
    const H = GAME_CONFIG.HEIGHT;
    const groundY = H - GAME_CONFIG.GROUND_HEIGHT;

    ctx.save();

    // Screen shake on crash
    if (this.shakeTimer > 0) {
      const mag = (this.shakeTimer / 0.26) * 7;
      ctx.translate((Math.random() - 0.5) * mag * 2, (Math.random() - 0.5) * mag * 2);
    }

    // Dynamic retro sky palette shifting with level
    this._drawSky(ctx, W, groundY);
    this._drawCitySilhouette(ctx, W, groundY);
    this._drawClouds(ctx);
    this._drawPipes(ctx, groundY);
    this._drawGround(ctx, W, H, groundY);
    this._drawParticles(ctx);
    this._drawBird(ctx);
    this._drawPopups(ctx);

    // In-canvas live score banner during gameplay
    if (this.state === 'playing') {
      this._drawCanvasScore(ctx, W);
    }

    // Impact flash
    if (this.flashAlpha > 0) {
      ctx.fillStyle = `rgba(255, 255, 255, ${this.flashAlpha.toFixed(2)})`;
      ctx.fillRect(0, 0, W, H);
    }

    ctx.restore();
  }

  _drawSky(ctx, W, groundY) {
    const grad = ctx.createLinearGradient(0, 0, 0, groundY);
    if (this.level >= 6) {
      // Deep cyber dusk
      grad.addColorStop(0, '#130f2e');
      grad.addColorStop(0.6, '#2b1b4d');
      grad.addColorStop(1, '#582e5c');
    } else if (this.level >= 3) {
      // Sunset arcade
      grad.addColorStop(0, '#17254a');
      grad.addColorStop(0.65, '#354378');
      grad.addColorStop(1, '#7a4966');
    } else {
      // Crisp arcade twilight-day
      grad.addColorStop(0, '#19376d');
      grad.addColorStop(0.65, '#2b6cb0');
      grad.addColorStop(1, '#63b3ed');
    }

    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, groundY);

    // Twinkling pixel stars
    const starAlphaBase = this.level >= 3 ? 0.85 : 0.35;
    for (const star of this.stars) {
      const twinkle = 0.5 + 0.5 * Math.sin(this.idleTime * 2.5 + star.phase);
      ctx.fillStyle = `rgba(255, 255, 230, ${(starAlphaBase * twinkle).toFixed(2)})`;
      ctx.fillRect(star.x, star.y, star.size, star.size);
    }
  }

  _drawCitySilhouette(ctx, W, groundY) {
    ctx.fillStyle = this.level >= 6 ? '#1f1638' : '#213a66';
    const buildings = [
      { x: 0, w: 38, h: 68 },
      { x: 42, w: 30, h: 95 },
      { x: 76, w: 46, h: 52 },
      { x: 126, w: 34, h: 86 },
      { x: 164, w: 50, h: 62 },
      { x: 218, w: 36, h: 104 },
      { x: 258, w: 44, h: 72 },
      { x: 306, w: 38, h: 90 },
      { x: 348, w: 52, h: 58 },
    ];

    for (const b of buildings) {
      ctx.fillRect(b.x, groundY - b.h, b.w, b.h);
      ctx.fillStyle = 'rgba(255, 226, 122, 0.22)';
      for (let wy = groundY - b.h + 10; wy < groundY - 12; wy += 14) {
        for (let wx = b.x + 6; wx < b.x + b.w - 8; wx += 10) {
          ctx.fillRect(wx, wy, 4, 6);
        }
      }
      ctx.fillStyle = this.level >= 6 ? '#1f1638' : '#213a66';
    }
  }

  _drawClouds(ctx) {
    ctx.fillStyle = 'rgba(240, 248, 255, 0.78)';
    for (const c of this.clouds) {
      ctx.fillRect(c.x, c.y, c.w, 16);
      ctx.fillRect(c.x + 10, c.y - 10, c.w - 20, 10);
      ctx.fillRect(c.x + 18, c.y - 16, c.w - 38, 8);
    }
  }

  _drawPipes(ctx, groundY) {
    const pw = GAME_CONFIG.PIPE_WIDTH;
    const capH = GAME_CONFIG.PIPE_CAP_HEIGHT;

    const palette =
      this.level >= 6
        ? { main: '#d6456c', light: '#ff7aa0', dark: '#801c3a', outline: '#1a0a14' }
        : this.level >= 4
          ? { main: '#d49a2a', light: '#ffd46b', dark: '#8a5c0d', outline: '#1c1507' }
          : { main: '#44b856', light: '#80ed8f', dark: '#236e30', outline: '#0b2410' };

    for (const pipe of this.pipes) {
      const topH = Math.max(0, pipe.gapCenter - pipe.gap / 2);
      const bottomY = pipe.gapCenter + pipe.gap / 2;
      const bottomH = Math.max(0, groundY - bottomY);

      // Top pipe body + cap
      if (topH > 0) {
        this._drawPipeSegment(ctx, pipe.x, 0, pw, topH, palette);
        this._drawPipeCap(ctx, pipe.x - 4, topH - capH, pw + 8, capH, palette);
      }

      // Bottom pipe body + cap
      if (bottomH > 0) {
        this._drawPipeSegment(ctx, pipe.x, bottomY, pw, bottomH, palette);
        this._drawPipeCap(ctx, pipe.x - 4, bottomY, pw + 8, capH, palette);
      }
    }
  }

  _drawPipeSegment(ctx, x, y, w, h, p) {
    ctx.fillStyle = p.main;
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = p.light;
    ctx.fillRect(x + 6, y, 8, h);
    ctx.fillRect(x + 18, y, 3, h);
    ctx.fillStyle = p.dark;
    ctx.fillRect(x + w - 12, y, 12, h);
    ctx.strokeStyle = p.outline;
    ctx.lineWidth = 3;
    ctx.strokeRect(x, y, w, h);
  }

  _drawPipeCap(ctx, x, y, w, h, p) {
    ctx.fillStyle = p.main;
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = p.light;
    ctx.fillRect(x + 6, y + 2, 10, h - 4);
    ctx.fillStyle = p.dark;
    ctx.fillRect(x + w - 12, y + 2, 10, h - 4);
    ctx.strokeStyle = p.outline;
    ctx.lineWidth = 3;
    ctx.strokeRect(x, y, w, h);
  }

  _drawGround(ctx, W, H, groundY) {
    // Grass top strip
    ctx.fillStyle = '#53cc5e';
    ctx.fillRect(0, groundY, W, 16);
    ctx.fillStyle = '#8ef595';
    ctx.fillRect(0, groundY, W, 4);

    // Moving arcade chevrons
    ctx.fillStyle = '#389942';
    for (let x = -24 + (24 - this.groundOffset); x < W + 24; x += 24) {
      ctx.beginPath();
      ctx.moveTo(x, groundY + 16);
      ctx.lineTo(x + 12, groundY + 4);
      ctx.lineTo(x + 20, groundY + 4);
      ctx.lineTo(x + 8, groundY + 16);
      ctx.closePath();
      ctx.fill();
    }

    // Soil base
    ctx.fillStyle = '#c89e5a';
    ctx.fillRect(0, groundY + 16, W, H - groundY - 16);
    ctx.fillStyle = '#a87d3e';
    for (let x = 8; x < W; x += 36) {
      ctx.fillRect(x, groundY + 28, 12, 6);
      ctx.fillRect(x + 16, groundY + 48, 10, 6);
    }

    ctx.fillStyle = '#1b140d';
    ctx.fillRect(0, groundY, W, 3);
  }

  _drawBird(ctx) {
    const b = this.bird;
    ctx.save();
    ctx.translate(b.x, b.y);
    ctx.rotate(b.rotation);

    // Body (retro pixel-styled rounded sprite)
    ctx.fillStyle = '#14110b';
    ctx.fillRect(-15, -13, 30, 26);

    ctx.fillStyle = '#ffd447';
    ctx.fillRect(-13, -11, 26, 22);

    // Highlight & belly shading
    ctx.fillStyle = '#fff3a6';
    ctx.fillRect(-10, -10, 16, 6);
    ctx.fillStyle = '#e69d1e';
    ctx.fillRect(-11, 4, 22, 6);

    // Wing animated
    const wingY = Math.sin(b.wingPhase) * 4;
    ctx.fillStyle = '#14110b';
    ctx.fillRect(-14, -3 + wingY, 15, 11);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(-12, -1 + wingY, 11, 7);

    // Eye
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(2, -9, 9, 9);
    ctx.fillStyle = '#14110b';
    if (b.alive) {
      ctx.fillRect(7, -6, 3, 4);
    } else {
      // X eye on crash
      ctx.fillRect(4, -7, 2, 2);
      ctx.fillRect(8, -7, 2, 2);
      ctx.fillRect(6, -5, 2, 2);
      ctx.fillRect(4, -3, 2, 2);
      ctx.fillRect(8, -3, 2, 2);
    }

    // Beak
    ctx.fillStyle = '#14110b';
    ctx.fillRect(10, -2, 11, 9);
    ctx.fillStyle = '#ff6b35';
    ctx.fillRect(11, -1, 8, 4);
    ctx.fillStyle = '#d94814';
    ctx.fillRect(11, 3, 7, 3);

    ctx.restore();
  }

  _drawParticles(ctx) {
    for (const p of this.particles) {
      const alpha = Math.max(0, p.life / p.maxLife);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = p.color;
      ctx.fillRect(p.x - p.size / 2, p.y - p.size / 2, p.size, p.size);
    }
    ctx.globalAlpha = 1;
  }

  _drawPopups(ctx) {
    ctx.font = 'bold 16px "Courier New", monospace';
    ctx.textAlign = 'center';
    for (const pop of this.popups) {
      const alpha = Math.max(0, pop.life / pop.maxLife);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = '#000000';
      ctx.fillText(pop.text, pop.x + 2, pop.y + 2);
      ctx.fillStyle = pop.color;
      ctx.fillText(pop.text, pop.x, pop.y);
    }
    ctx.globalAlpha = 1;
  }

  _drawCanvasScore(ctx, W) {
    const text = String(this.score);
    ctx.font = 'bold 38px "Courier New", monospace';
    ctx.textAlign = 'center';
    ctx.fillStyle = '#000000';
    ctx.fillText(text, W / 2 + 3, 55);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(text, W / 2, 52);
  }
}

window.addEventListener('DOMContentLoaded', () => {
  window.skyFlapGame = new SkyFlapGame();
});
