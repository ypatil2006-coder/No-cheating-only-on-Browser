## ⚠️ Disclaimer

This extension is built for personal productivity and learning purposes only.
I do **not** endorse, promote, or condone the use of this tool during exams,
assessments, or any academic evaluation. If you're using it to cheat — that's
on you, not me.



# 📚 Homework Solver — AI-Powered Problem Solving Chrome Extension

[![Watch the Homework Solver v1.8 launch video](assets/launch-poster.jpg)](assets/homework-solver-v18-launch.mp4)

> **▶ [Watch the Homework Solver v1.8 Launch Video (`0:45` · `2K 60fps`)](assets/homework-solver-v18-launch.mp4)**

[![Chrome Manifest V3](https://img.shields.io/badge/Chrome-Manifest%20V3-4285F4?logo=googlechrome&logoColor=white)](https://developer.chrome.com/docs/extensions/mv3/)
[![Powered by Groq](https://img.shields.io/badge/Powered%20By-Groq%20LPU-f55036?logo=groq&logoColor=white)](https://groq.com)
[![Model: Qwen 3.8 27B](https://img.shields.io/badge/Model-Qwen%203.8%2027B-8b5cf6)](https://console.groq.com)
[![License: MIT](https://img.shields.io/badge/License-MIT-10b981.svg)](LICENSE)

> **Homework Solver** is a high-speed, unobtrusive screen-snipping browser assistant engineered for students, engineers, and competitive test-takers. Snip any question or diagram directly off your screen with `Alt+C` and receive instant, streaming visual solutions powered by Groq's high-throughput LPU inference (`qwen/qwen3.8-27b`).

> ✅ **v1.8 Release:** **v1.8** is the finest, most rock-solid release yet for all core snipping, AI failover, Pure Monochrome UI, MCQ default mode, and 4:00 AM UTC cloud leaderboard features (while **MCQ Looper (`Alt+L`) remains in Beta**), patching script-injection/TDZ crashes, XSS/CSS/attribute holes, ResizeObserver/listener/SSE leaks, 429/decommissioned-model failover gaps, theme AA-contrast/a11y bugs, storage/sync/conflict races, and D1 delete/full-scan bottlenecks. Report issues at [GitHub Issues](https://github.com/ypatil2006-coder/No-cheating-only-on-Browser/issues).

---

- **🔁 MCQ Looper (Beta — `Alt+L`):** Isolated loop workflow (`looper.js`) with an on-page floating pill controller (`#hs-looper-pill`) supporting **Hands-Free** (auto-advance) and **Semi-Auto** (solve on Next/hotkey) modes without affecting standard `Alt+C` snipping.
  - **Two-Step `Submit ➔ Next` & Smart Auto Flow:** Supports single-step (`Next` or `Submit`), explicit two-step (`Select ➔ Submit ➔ Wait ➔ Next`), and Smart Auto chaining, while blocking destructive exits (`Finish Test`, `End Exam`, `Turn In`, `Reset`).
  - **Flexible Capture & Token Saver Options:** Choose **Full Visible Viewport** (with optional Fullscreen max-width scaling & JPEG quality `0.40–0.90` slider) or **Locked Snip Region** (native quality), plus **DOM Text First + Vision Fallback**.
  - **HTTP 429 Cooldown Persistence & Auto-Wait:** Persists rate-limit cooldowns across reloads, paces requests by healthy Groq key count, and auto-resumes after countdowns.
  - **Force Option (Opt-In) & Pill Theme / Stealth:** Optional Force AI Commitment + Scored DOM Disambiguation + Hard Fallback under an explicit opt-in disclaimer, plus independent Pill Theme & Stealth Ghost Mode.

- **🔍 Inline Step-by-Step Derivations:** Click `🔍 Explain Step-by-Step` directly on MCQ or Short answers to deep-dive into complete mathematical derivations without re-snipping the question.
- **⚡ Display-Synced Streaming (requestAnimationFrame):** Renders high-speed (300+ token/s) Groq inference with 60Hz/120Hz V-Sync throttling, completely preventing DOM micro-stutters and layout thrashing.
- **⏳ Smart 60s Rate-Limit (HTTP 429) Backoff Memory:** In-memory tracking automatically puts exhausted keys on a 60-second cooldown and prioritizes healthy keys, eliminating wasteful 500ms–1500ms failed HTTP roundtrips.
- **🎨 Pure Monochrome Default & Theme Presets:** Clean black background with white controls out of the box (plus adaptive Stealth Mode and custom themes in Settings) using local system fonts.
- **✂️ Seamless Screen Snipping (`Alt+C`):** Select any question, mathematical equation, or complex diagram on any webpage with zero lag.
- **🖱️ Instant Right-Click Cancellation:** Easily abort snipping mode immediately by simply **right-clicking** anywhere or pressing **Esc**.
- **🎯 Customizable Snipping Cursors:**
  - `crosshair` *(Default)* — High-precision reticle for exact boundary selection.
  - `default` — Standard system arrow pointer.
  - `custom` — Cyberpunk Neon Cyan precision reticle, with support for custom image URLs (`.png`, `.svg`, `.cur`).
- **⚡ Dedicated Groq LPU Engine:**
  - Exclusively optimized for Groq vision models (`qwen/qwen3.8-27b`).
  - **Round-Robin Multi-Key Rotation:** Paste multiple free Groq API keys to eliminate rate limits (`429 Too Many Requests`).
  - **Live Streaming & CoT:** Watch the model's `<think>` chain-of-thought stream in real time.
- **🔘 3 Tailored Answer Modes:**
  - **MCQ Mode:** Rapid elimination of wrong options with the final letter prominently highlighted.
  - **Short Mode:** Quick two-line rationale and immediate final answer.
  - **Detailed Mode:** Deep step-by-step mathematical breakdown, formula derivation, or clean code implementation.
- **🎓 6 Specialized Subject Personas:**
  - 🧩 Aptitude, Logical Reasoning & Math
  - 📊 Probability & Statistics
  - ⚡ Algorithms & Data Structures (DSA)
  - ⚙️ Backend Development & System Architecture
  - 🤖 AI For Finance & Quantitative Methods
  - 💬 Verbal Ability & Business Communication
- **⚡ Page Auto-Select (Optional):** Automatically detects and checks the corresponding radio button or checkbox on supported quiz portals upon solving.
- **🎛️ Minimal Draggable UI:**
  - Floating answer widget with full drag, copy-to-clipboard, and instant dismiss.
  - Quick-action popup for instant tweaks without clutter.
  - Dedicated full-tab **Options Dashboard** (`options.html`) with key validation, JSON backup/restore, and cursor customizer.

---

## ⌨️ Keyboard & Mouse Controls

| Shortcut / Action | Function |
| :--- | :--- |
| <kbd>Alt</kbd> + <kbd>C</kbd> | Activate drag-and-crop snipping tool on any active tab |
| <kbd>Alt</kbd> + <kbd>D</kbd> | Close active answer overlay and floating widget |
| <kbd>Alt</kbd> + <kbd>L</kbd> | Start or stop MCQ Looper (Beta) on the active quiz tab |
| <kbd>Right-Click</kbd> | Cancel snipping mode immediately |
| <kbd>Esc</kbd> | Cancel snipping mode or close overlay |

> *Tip: You can rebind keyboard shortcuts anytime at `chrome://extensions/shortcuts`.*

---

## 🛠️ Installation Guide

### 1. Clone or Download Repository
```bash
git clone https://github.com/ypatil2006-coder/No-cheating-only-on-Browser.git
```
*(Or download the ZIP archive and extract it).*

### 2. Load into Google Chrome (or Chromium-based browsers)
1. Open Google Chrome and visit:
   ```text
   chrome://extensions/
   ```
2. Enable **Developer mode** using the toggle switch in the top-right corner.
3. Click the **Load unpacked** button.
4. Select the project directory (`homework-extension`).

### 3. Configure Your Groq API Key
1. Get your free API key at [console.groq.com/keys](https://console.groq.com/keys).
2. Click the **Homework Solver** extension icon in your toolbar, then click **⚙️ More Settings (New Tab)** (or right-click the extension icon and choose **Options**).
3. Paste your Groq API key(s) into the text area.
   - *Pro-Tip: You can paste multiple keys separated by newlines to enable automatic round-robin rotation.*
4. Click **⚡ Test Keys Now** to verify model access and inference, then click **💾 Save Settings**.

---

## 🏗️ Architecture & Project Structure

Built on **Manifest V3** adhering to modern Chrome extension security and performance standards:

```text
homework-extension/
├── manifest.json       # Chrome MV3 manifest declaration, permissions & shortcuts
├── background.js       # Background service worker: Tab capture & Groq streaming
├── usage.js            # Optional anonymous usage events
├── usage-config.js     # URL of the owner's usage server
├── usage-server/       # Small self-hosted counting service
├── content.js          # Injected script: Snipping tool, RAF throttler, Acrylic Sand UI
├── looper.js           # Isolated MCQ Looper (Beta) automation & rate-limit controller
├── themes.js           # Theme presets & CSS variable resolver
├── updater.js          # Release checker & 1-click JSON backup/restore
├── popup.html          # Lightweight quick-action toolbar popup
├── popup.js            # Subject persona & answer style quick switcher
├── options.html        # Comprehensive settings dashboard & live cursor previewer
├── options.js          # API key validator, JSON backup/restore & cursor manager
├── .gitignore          # Git exclusion rules
├── LICENSE             # MIT Open Source License
└── README.md           # Documentation & guides
```

---

<a id="snip-leaderboard"></a>
## 📊 Usage Graph & 🏆 Snip Leaderboard

![Daily Usage & Request Graph](assets/usage-graph.svg)

<!-- USAGE_STATS_START -->
**Live Summary** *(Updated 2026-12-20 UTC)*

| Total Requests | Manual Snips | Looper Solves | Total Users | Active (24h / 7d / 30d) | Avg / User | Peak Day |
| ---: | ---: | ---: | ---: | :---: | ---: | :---: |
| 81 | 49 | 32 | 5 | 0 / 2 / 5 | 16.2 | 39 (2026\-12\-02) |

### 🏆 Top-10 Snip Leaderboard

> All installations contribute anonymous aggregate counts automatically; only users who set a Display Name in **Settings → 🏆 Leaderboard** appear below. Clearing your Display Name (**Stay Anonymous**) hides you from all tables.

#### ⚡ Last 24 Hours

_No players with a display name in this window yet._

#### 📅 Last 7 Days (1 Week)

| Rank | Display Name | Total Snips | Manual | Looper |
| :---: | :--- | ---: | ---: | ---: |
| 🥇 1 | LowSkillBigMeatt | 25 | 25 | 0 |

#### 🗓️ Last 30 Days

| Rank | Display Name | Total Snips | Manual | Looper |
| :---: | :--- | ---: | ---: | ---: |
| 🥇 1 | LowSkillBigMeatt | 46 | 32 | 14 |

#### 🏆 Lifetime

| Rank | Display Name | Total Snips | Manual | Looper |
| :---: | :--- | ---: | ---: | ---: |
| 🥇 1 | LowSkillBigMeatt | 46 | 32 | 14 |
| 🥈 2 | Aand bhatt | 19 | 1 | 18 |
<!-- USAGE_STATS_END -->

---

## 🔒 Privacy & Permissions

- **Anonymous daily counting is always on (Display Name is optional):** The extension counts manual snips (`Alt+C`) and successful MCQ Looper solves locally using cloud-synced UTC time and sends **only one batched anonymous summary (`POST /event`) per day at 4:00 AM UTC** (plus catch-up on browser startup if your device was asleep) to the configured usage Worker in [usage-config.js](usage-config.js). No screenshots, questions, page URLs, or Groq API keys are ever sent.
- **Anonymous by default / Set Display Name anytime:** By default, no public name is attached to your installation ID (`usageId`). Setting a Display Name (up to 24 characters) in **Settings → 🏆 Leaderboard** places your accumulated 24h, 7d, 30d, and Lifetime counts on the public leaderboard; clicking **Stay Anonymous** clears your Display Name and hides you from public leaderboard tables while anonymous aggregate counting continues.
- **Local settings:** API keys, preferences, and positions remain in `chrome.storage.local`. Usage state (`usageId`, `usagePendingByDay`, `usageTodayStats`, `usageLastSyncAt`) is excluded from settings backups.
- **Direct API Communication:** Screen captures are sent directly from your browser to Groq's official API (`api.groq.com`) using your own keys.
- **Minimal Required Permissions:**
  - `activeTab` & `scripting`: Needed to capture the selected screen region and render the solver overlay.
  - `storage`: Needed to persist your API keys and UI preferences across browser sessions.
  - `alarms`: Needed to schedule the once-a-day 4:00 AM UTC cloud usage sync.

---

## ☁️ 100% Free Usage Server Setup (Cloudflare Workers + D1)

A default Cloudflare Workers + D1 endpoint is configured in [usage-config.js](usage-config.js). To host your own 100% free usage & leaderboard backend on Cloudflare's free tier (100,000 requests/day, 5 GB D1 SQLite storage):

1. **Install Wrangler & log in:**
   ```bash
   npm install -g wrangler
   wrangler login
   ```
2. **Create a free D1 database:**
   ```bash
   wrangler d1 create homework-solver-usage
   ```
   Copy the `database_id` from the output into `usage-server/wrangler.toml`.
3. **Initialize the SQLite schema:**
   ```bash
   wrangler d1 execute homework-solver-usage --remote --config usage-server/wrangler.toml --file=usage-server/schema.sql
   ```
4. **Set your private admin token & deploy:**
   ```bash
   wrangler secret put USAGE_ADMIN_TOKEN --config usage-server/wrangler.toml
   wrangler deploy --config usage-server/wrangler.toml
   ```
5. **Connect the extension & GitHub Action:**
   - Put your deployed `https://<worker>.workers.dev` URL into `usage-config.js` as `USAGE_ENDPOINT`.
   - In your GitHub repository **Settings → Secrets and variables → Actions**, add `USAGE_ENDPOINT` and `USAGE_ADMIN_TOKEN`. The `.github/workflows/update-usage-graph.yml` workflow will automatically update `assets/usage-graph.svg` and the `README.md` leaderboard every 6 hours.

<details>
<summary>Alternative: Self-hosted Node.js server (no npm deps)</summary>

```bash
USAGE_ADMIN_TOKEN='replace-with-a-long-random-secret' node usage-server/server.js
```
Listens on `127.0.0.1:8787` by default; place behind an HTTPS reverse proxy and keep `usage-data.json` on persistent storage.

</details>

---

## 📄 License

Distributed under the **MIT License**. See [`LICENSE`](LICENSE) for complete details.

Created with ❤️ by **Yash Patil**.
