# SKY FLAP — Retro Arcade Flappy Bird (Firebase Cloud Edition)

A retro arcade Flappy Bird-style browser game built with **HTML5 Canvas**, **CSS**, **vanilla JavaScript (ES Modules)**, **Firebase Anonymous Authentication**, **Cloud Firestore**, and **Firebase Hosting** — compatible with the free **Firebase Spark plan**.

**Live Website:** https://itishree-flappy-bird.web.app

---

## Features

- **Retro Arcade Styling**: Cabinet bezel, pixel-inspired Canvas rendering, animated bird sprite, parallax clouds & city skyline, dynamic sky palettes by level, impact flash, and screen shake.
- **Nickname Entry & Pilot Badge**: Prompts for a 2–12 character pilot nickname (`[A-Za-z0-9 _-]`) saved locally in `localStorage`, and allows changing it anytime.
- **Progressive Difficulty (`computeDifficulty`)**:
  - Levels advance every 5 points (up to Level 10).
  - Pipe scroll speed increases from `148 px/s` to `256 px/s`.
  - Pipe gap narrows from `152 px` to `110 px`.
  - Spawn interval tightens from `1.62 s` to `1.12 s`.
  - Oscillating (vertically moving) pipes can appear starting at **Level 4**.
- **Medal Milestones**:
  - **Bronze**: `5+`
  - **Silver**: `15+`
  - **Gold**: `30+`
  - **Platinum**: `50+`
- **Web Audio Chiptune SFX (`RetroSoundEngine`)**: Synthesized retro sound effects for flapping, scoring, leveling up, UI clicks, and crashes, with a persisted mute toggle.
- **Global Top 10 Real-Time Leaderboard (`CLOUD` / `OFFLINE`)**:
  - Live Top 10 leaderboard powered by Cloud Firestore (`onSnapshot`).
  - Displays `CLOUD` when connected to Firestore or `OFFLINE` if network/Firebase is unavailable, keeping full local gameplay active.

---

## Controls

| Input | Action |
| --- | --- |
| `Space` / `↑` / `W` | Flap wings (and start/restart from menus) |
| `Click` / `Tap` (on canvas) | Flap wings (or start flight from start screen) |
| `Enter` | Start flight from start screen / fly again from game over |
| `M` | Toggle SFX mute (`SFX ON` / `SFX OFF`) |

---

## Project Structure

```text
.
├── .firebaserc        # Targets Firebase project `itishree-flappy-bird`
├── firebase.json      # Configures Firestore rules and Firebase Hosting (`public/`)
├── firestore.rules    # Strict Cloud Firestore security rules for `leaderboard`
├── .gitignore
├── README.md
└── public/
    ├── index.html     # Arcade shell, HUD, overlays, Global Top 10 Leaderboard & Milestones
    ├── style.css      # Retro arcade styling, responsive grid, CLOUD/OFFLINE status badges
    └── game.js        # Canvas game engine, Firebase SDK integration, and local fallback
```

---

## Cloud Architecture & Security

### 1. Firebase Initialization & Anonymous Auth
- `public/game.js` initializes the Firebase Web SDK (`v13.5.0`) via ES module CDN imports (`firebase-app.js`, `firebase-auth.js`, `firebase-firestore.js`, and optional `firebase-analytics.js`).
- `CloudLeaderboardService` calls `signInAnonymously(auth)` via `onAuthStateChanged` to assign each browser/player a persistent Firebase `uid`.

### 2. Cloud Firestore Data Model (`leaderboard`)
- Collection: `leaderboard`
- Document ID: Authenticated user's `uid`
- Document fields:
  - `playerName` (`string`, 2–12 characters matching `^[A-Za-z0-9 _-]+$`)
  - `bestScore` (`int`, `0..100000`)
  - `updatedAt` (Firestore `serverTimestamp()`)

### 3. Transactions & Real-Time Updates
- **Personal Best Only (`runTransaction`)**: At game over, `submitPersonalBest` runs only when the player beats their previous best (> 0). Inside a Firestore transaction, it reads `leaderboard/{uid}` and writes only if the new `bestScore` is strictly higher than the stored `bestScore`.
- **Single Real-Time Listener (`onSnapshot`)**: The Top 10 global leaderboard subscribes once to `query(collection(db, 'leaderboard'), orderBy('bestScore', 'desc'), limit(10))` with `includeMetadataChanges: true`, updating the UI automatically without polling.
- **No Auto-Migration**: Existing local leaderboard records in `localStorage` are never uploaded automatically to Firestore.

### 4. Offline Resilience & `localStorage`
- `LocalStorageProvider` persists `skyflap_nickname_v1`, `skyflap_sfx_muted_v1`, and an offline fallback `skyflap_best_score_v1`.
- If Firebase Auth or Firestore cannot connect, the status badge switches to `OFFLINE` and gameplay continues locally without errors.

### 5. Firestore Security Rules (`firestore.rules`)
- **Read**: Allowed only when `request.auth != null`.
- **Create**: Allowed only for `request.auth.uid == userId` with exact schema validation (`playerName`, `bestScore`, `updatedAt == request.time`).
- **Update**: Allowed only for `request.auth.uid == userId`, valid schema, and `request.resource.data.bestScore > resource.data.bestScore` (prevents score decreases).
- **Delete & Other Paths**: Explicitly denied (`allow delete: if false`).

---

## Running Locally & Deploying to Firebase

Serve `public/` over HTTP (ES modules require an HTTP server rather than `file://`):

```powershell
python -m http.server 4173 --directory public
```

### Firebase Deployment (Free Spark Plan)

1. Authenticate with the Firebase CLI (if not already logged in):

```powershell
firebase login
```

2. Deploy Firestore security rules only:

```powershell
firebase deploy --only firestore:rules --project itishree-flappy-bird
```

3. Deploy static assets in `public/` to Firebase Hosting:

```powershell
firebase deploy --only hosting --project itishree-flappy-bird
```

Live Hosting URL: https://itishree-flappy-bird.web.app
