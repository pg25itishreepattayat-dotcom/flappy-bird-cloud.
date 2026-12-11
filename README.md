# SKY FLAP — Retro Arcade Flappy Bird

A retro arcade Flappy Bird-style browser game built with **HTML5 Canvas**, **CSS**, and **vanilla JavaScript** (no React, external game engines, or paid APIs).

> **Current Storage Mode:** **LOCAL ONLY** (`localStorage`). Nickname, personal best, sound preference, and the leaderboard are stored locally in the browser. Firebase/cloud sync is intentionally not connected yet.

---

## Features

- **Retro Arcade Styling**: Cabinet bezel, pixel-inspired Canvas rendering, animated bird sprite, parallax clouds & city skyline, dynamic sky palettes by level, impact flash, and screen shake.
- **Nickname Entry & Pilot Badge**: Prompts for a 2–12 character pilot nickname on first visit (persisted in `localStorage`) and allows changing it anytime.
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
- **LOCAL Leaderboard Panel**: Displays the top 10 local runs with rank, pilot nickname, level, medal badge, and score, plus a two-click **RESET LOCAL** control.

---

## Controls

| Input | Action |
| --- | --- |
| `Space` / `↑` / `W` | Flap wings (and start/restart from menus) |
| `Click` / `Tap` (on canvas) | Flap wings (or start flight from start screen) |
| `Enter` | Start flight from start screen / fly again from game over |
| `M` | Toggle SFX mute (`SFX ON` / `SFX OFF`) |

*(Note: A short `450 ms` cooldown prevents accidental instant restart from rapid flapping right at crash.)*

---

## Project Structure

```text
.
├── .gitignore
├── README.md
└── public/
    ├── index.html   # Arcade shell, HUD, overlays (nickname/start/gameover), LOCAL leaderboard & milestones
    ├── style.css    # Retro arcade styling, responsive grid, medal badges, overlay cards
    └── game.js      # Canvas game loop, physics, Web Audio synth, and LocalStorageProvider
```

---

## Architecture & Current `localStorage` Implementation

All persistence and leaderboard operations in `public/game.js` are encapsulated inside `LocalStorageProvider`, separate from `SkyFlapGame` (rendering, physics, and input) and `RetroSoundEngine` (Web Audio synthesis).

### `localStorage` Keys Used

| Key | Purpose |
| --- | --- |
| `skyflap_nickname_v1` | Saved pilot nickname (uppercase, max 12 chars) |
| `skyflap_best_score_v1` | Highest local score achieved |
| `skyflap_local_leaderboard_v1` | JSON array of up to 10 top local runs (`id`, `nickname`, `score`, `level`, `medal`, `timestamp`) |
| `skyflap_sfx_muted_v1` | Persisted mute preference (`"true"` / `"false"`) |

### Future Cloud Integration

`LocalStorageProvider` exposes a clean boundary (`getNickname`, `setNickname`, `getPersonalBest`, `submitRun`, `getLeaderboard`, `clearLeaderboard`) so a future Firebase/cloud provider can be swapped in without rewriting the core game loop or Canvas rendering logic.

---

## Running Locally

Serve the `public/` directory with any static HTTP server, for example:

```powershell
npx --yes serve public
```

or with Python:

```powershell
python -m http.server 4173 --directory public
```

Then open `http://localhost:4173` (or the printed local URL) in your browser.
