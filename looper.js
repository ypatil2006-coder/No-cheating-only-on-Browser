(function () {
  if (window.__hsLooperLoaded) return;
  window.__hsLooperLoaded = true;

  const LOOPER_STORAGE_KEYS = [
    "looperEnabled", "looperMode", "looperCaptureMode", "looperViewportScale", "looperViewportQuality", "looperSolveStrategy",
    "looperNextStrategy", "looperAdvanceFlow", "looperAllowSubmit", "looperApproach", "looperPacingMode", "looperDelayMs",
    "looperPostSelectDelayMs", "looperPostSubmitDelayMs", "looperMaxQuestions", "looperAutoWait429",
    "looperPauseUnchanged", "looperForceOption", "looperForceFallback",
    "looperStealthMode", "looperThemeMode", "looperCustomTheme",
    "answerThemeMode", "answerCustomTheme", "answerStealthMode", "themeMode", "customTheme", "splitAnswerTheme",
    "keys", "models", "subject", "lastGood", "globalApproach", "subjectApproaches", "quickApproach"
  ];

  const LOOPER_DEFAULTS = {
    looperEnabled: true,
    looperMode: "hands-free",
    looperCaptureMode: "viewport",
    looperViewportScale: "native",
    looperViewportQuality: 0.85,
    looperSolveStrategy: "vision",
    looperNextStrategy: "pick",
    looperAdvanceFlow: "auto",
    looperAllowSubmit: true,
    looperApproach: "normal",
    looperPacingMode: "auto",
    looperDelayMs: 1500,
    looperPostSelectDelayMs: 600,
    looperPostSubmitDelayMs: 800,
    looperMaxQuestions: 30,
    looperAutoWait429: true,
    looperPauseUnchanged: true,
    looperForceOption: false,
    looperForceFallback: false,
    looperStealthMode: false,
    looperThemeMode: "follow-answer",
    looperCustomTheme: "catppuccin-mocha"
  };

  const DESTRUCTIVE_NAV_RE = /\b(finish\s*(?:test|quiz|exam)|end\s*(?:test|quiz|exam)|complete\s*(?:test|quiz|exam)|turn\s*in|final\s*submit|reset|clear\s*(?:selection|response))\b/i;
  const SUBMIT_WORD_RE = /\bsubmit\b/i;
  const SUBMIT_BTN_RE = /^(?:submit(?:\s*(?:answer|response|code|solution))?|save\s*(?:&|and)\s*submit|submit\s*(?:&|and)\s*next|check(?:\s*answer)?)$/i;
  const SAFE_NEXT_RE = /^(?:save\s*(?:&|and)\s*next|next(?:\s*question)?|continue|proceed|save\s*next|→|»|>)$/i;
  const UNCERTAIN_RE = /\b(cannot\s+(?:determine|be\s+determined|solve|identify|answer)|can'?t\s+(?:determine|tell|solve)|unable\s+to\s+(?:determine|solve|identify)|not\s+sure|unsure|uncertain|insufficient\s+(?:information|data|context)|impossible\s+to\s+(?:tell|determine)|no\s+correct\s+option|none\s+of\s+(?:the|these)\s+(?:options?|choices?)\s+(?:are|is|match)|ambiguous)\b/i;
  const RATE_LIMIT_STORAGE_KEY = "hs_rate_limited_keys";
  const SESSION_TTL_MS = 10 * 60 * 1000;

  const state = {
    active: false,
    running: false,
    paused: false,
    busy: false,
    tabId: null,
    solvedCount: 0,
    savedRect: null,
    submitSelector: "",
    submitText: "",
    nextSelector: "",
    nextText: "",
    lastSignature: "",
    lastStatus: "Idle",
    lastDetail: "",
    mode: "hands-free",
    observer: null,
    semiAutoTimer: null,
    abortWait: false
  };

  // ── Safe helpers (reusing content.js when present, with standalone fallbacks) ──
  const esc = (s) => (typeof escapeHtml === "function")
    ? escapeHtml(s)
    : String(s || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c]));

  const stripThink = (t) => (typeof stripThinkTags === "function")
    ? stripThinkTags(t)
    : String(t || "").replace(/<think>[\s\S]*?<\/think>/gi, "").trim();

  const parseMcq = (t) => (typeof parseAnswer === "function")
    ? parseAnswer(t)
    : { why: "", correct: String(t || "").trim(), final: "" };

  const is429 = (err, status) => status === 429 || (typeof isRateLimitError === "function"
    ? isRateLimitError(err)
    : /429|rate\s*limit|quota|too\s*many\s*requests|resource_exhausted/i.test(err || ""));

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async function interruptibleSleep(ms) {
    const step = 250;
    let elapsed = 0;
    while (elapsed < ms) {
      if (!state.active || state.paused || state.abortWait) return false;
      const chunk = Math.min(step, ms - elapsed);
      await sleep(chunk);
      elapsed += chunk;
    }
    return state.active && !state.paused && !state.abortWait;
  }

  function hashString(str) {
    let h = 2166136261;
    const s = String(str || "");
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16);
  }

  function isElementVisible(el) {
    if (!el || !el.getBoundingClientRect) return false;
    if (el.closest("#hs-looper-pill") || el.closest("#hs-answer-overlay") || el.closest("#hs-dot-trigger") || el.closest("#hs-github-star-toast")) return false;
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || parseFloat(style.opacity || "1") === 0) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function getControlVisualTarget(el) {
    if (!el) return null;
    if (el.tagName === "INPUT" && (el.type === "radio" || el.type === "checkbox")) {
      if (el.labels && el.labels.length > 0) {
        const lbl = Array.from(el.labels).find(isElementVisible);
        if (lbl) return lbl;
      }
      const wrap = el.closest("label, li, tr, .option, .choice, div[class*='option'], div[class*='choice'], div[class*='answer']");
      if (wrap && isElementVisible(wrap)) return wrap;
    }
    return isElementVisible(el) ? el : null;
  }

  function isControlInViewport(el) {
    const target = getControlVisualTarget(el);
    if (!target) return false;
    const r = target.getBoundingClientRect();
    return r.bottom > 0 && r.right > 0 && r.top < window.innerHeight && r.left < window.innerWidth;
  }

  function isInViewport(el) {
    if (!isElementVisible(el)) return false;
    const r = el.getBoundingClientRect();
    return r.bottom > 0 && r.right > 0 && r.top < window.innerHeight && r.left < window.innerWidth;
  }

  function isNavButtonBlocked(text, cfg, { explicitPick = false } = {}) {
    if (DESTRUCTIVE_NAV_RE.test(text || "")) {
      return `Blocked destructive button: "${text}"`;
    }
    if (SUBMIT_WORD_RE.test(text || "") && !cfg.looperAllowSubmit) {
      return explicitPick
        ? "Blocked Submit (enable 'Allow Clicking Submit' in Looper settings)"
        : `Stopped before Submit: "${text}"`;
    }
    return "";
  }

  function rectOverlapScore(elRect, box) {
    if (!box) return 0;
    const xOverlap = Math.max(0, Math.min(elRect.right, box.x + box.w) - Math.max(elRect.left, box.x));
    const yOverlap = Math.max(0, Math.min(elRect.bottom, box.y + box.h) - Math.max(elRect.top, box.y));
    return (xOverlap > 0 && yOverlap > 0) ? 25 : -10;
  }

  async function getTabIdSafe() {
    if (state.tabId !== null) return state.tabId;
    try {
      const res = await chrome.runtime.sendMessage({ action: "getTabId" });
      if (res && typeof res.tabId === "number") {
        state.tabId = res.tabId;
      }
    } catch (e) {}
    return state.tabId;
  }

  async function loadConfig() {
    const data = await chrome.storage.local.get(LOOPER_STORAGE_KEYS);
    const cfg = { ...LOOPER_DEFAULTS };
    for (const k of Object.keys(LOOPER_DEFAULTS)) {
      if (data[k] !== undefined) cfg[k] = data[k];
    }
    cfg.keys = data.keys || {};
    cfg.models = data.models || {};
    cfg.subject = data.subject || "auto";
    cfg.lastGood = data.lastGood || {};
    cfg.globalApproach = data.globalApproach || "normal";
    cfg.subjectApproaches = data.subjectApproaches || {};
    cfg.quickApproach = data.quickApproach || "global";
    cfg.answerThemeMode = data.answerThemeMode || (data.splitAnswerTheme ? "customized" : (data.themeMode === "customized" ? "customized" : "default"));
    cfg.answerCustomTheme = data.answerCustomTheme || data.customTheme || "catppuccin-mocha";
    cfg.answerStealthMode = !!data.answerStealthMode;
    return cfg;
  }

  function resolvePillAppearance(cfg) {
    const followAnswer = (cfg.looperThemeMode === "follow-answer");
    const stealth = !!cfg.looperStealthMode || (followAnswer && !!cfg.answerStealthMode);
    let themeObj = (typeof HS_THEMES !== "undefined" && HS_THEMES["default"]) ? HS_THEMES["default"] : null;

    if (typeof HS_resolveActiveTheme === "function") {
      if (followAnswer) {
        themeObj = HS_resolveActiveTheme(cfg.answerThemeMode, cfg.answerCustomTheme);
      } else if (cfg.looperThemeMode === "customized") {
        themeObj = HS_resolveActiveTheme("customized", cfg.looperCustomTheme);
      } else {
        themeObj = HS_resolveActiveTheme("default", "");
      }
    }

    const inp = (themeObj && themeObj.inpage) ? themeObj.inpage : {
      overlayBg: "#000000",
      overlayBorder: "rgba(255, 255, 255, 0.22)",
      overlayShadow: "none",
      overlayTextPrimary: "#ffffff",
      overlayTextSecondary: "#d4d4d8",
      overlayTextMuted: "#a1a1aa",
      cardBg: "#111111",
      cardBorder: "rgba(255, 255, 255, 0.3)",
      buttonBg: "#ffffff",
      buttonBorder: "#ffffff",
      buttonText: "#000000"
    };

    return { stealth, inp };
  }

  function applyPillTheme(cfg) {
    const pill = document.getElementById("hs-looper-pill");
    if (!pill) return;
    const { stealth, inp } = resolvePillAppearance(cfg || LOOPER_DEFAULTS);

    pill.style.background = stealth ? "transparent" : inp.overlayBg;
    pill.style.border = stealth ? "none" : `1px solid ${inp.overlayBorder}`;
    pill.style.boxShadow = stealth ? "none" : inp.overlayShadow;
    const pillBlur = stealth ? "blur(2px)" : (inp.overlayShadow === "none" ? "none" : "blur(12px)");
    pill.style.backdropFilter = pillBlur;
    pill.style.webkitBackdropFilter = pillBlur;
    pill.style.color = inp.overlayTextPrimary;

    const countEl = pill.querySelector("#hs-looper-count");
    const statusEl = pill.querySelector("#hs-looper-status");
    const detailEl = pill.querySelector("#hs-looper-detail");
    const toggleBtn = pill.querySelector("#hs-looper-toggle-btn");
    const repickBtn = pill.querySelector("#hs-looper-repick-btn");
    const stopBtn = pill.querySelector("#hs-looper-stop-btn");

    if (countEl) {
      countEl.style.background = stealth ? "transparent" : inp.cardBg;
      countEl.style.color = inp.overlayTextSecondary;
      countEl.style.border = stealth ? "none" : `1px solid ${inp.overlayBorder}`;
    }
    if (statusEl) statusEl.style.color = inp.overlayTextSecondary;
    if (detailEl) detailEl.style.color = inp.overlayTextMuted;

    if (toggleBtn) {
      toggleBtn.style.background = stealth ? "transparent" : inp.buttonBg;
      toggleBtn.style.color = stealth ? inp.overlayTextPrimary : inp.buttonText;
      toggleBtn.style.border = stealth ? "none" : `1px solid ${inp.buttonBorder}`;
      toggleBtn.style.opacity = stealth ? "0.75" : "1";
    }
    [repickBtn, stopBtn].forEach(btn => {
      if (!btn) return;
      btn.style.background = stealth ? "transparent" : inp.buttonBg;
      btn.style.color = inp.buttonText;
      btn.style.border = stealth ? "none" : `1px solid ${inp.buttonBorder}`;
      btn.style.opacity = stealth ? "0.7" : "1";
    });
  }

  // ── Persisted session state (survives hard page reloads on Next) ──
  async function saveTabSession() {
    const tabId = await getTabIdSafe();
    if (tabId === null) return;
    const key = `hs_looper_tab_state_${tabId}`;
    if (!state.active) {
      await chrome.storage.local.remove([key]).catch(() => {});
      return;
    }
    await chrome.storage.local.set({
      [key]: {
        active: state.active,
        running: state.running,
        paused: state.paused,
        solvedCount: state.solvedCount,
        savedRect: state.savedRect,
        submitSelector: state.submitSelector,
        submitText: state.submitText,
        nextSelector: state.nextSelector,
        nextText: state.nextText,
        lastSignature: state.lastSignature,
        mode: state.mode,
        origin: location.origin,
        updatedAt: Date.now()
      }
    }).catch(() => {});
  }

  async function clearTabSession() {
    const tabId = await getTabIdSafe();
    if (tabId === null) return;
    await chrome.storage.local.remove([`hs_looper_tab_state_${tabId}`]).catch(() => {});
  }

  // ── Persisted HTTP 429 cooldown tracking ──
  function keyId(key) {
    return `k_${hashString(key)}_${String(key || "").slice(-6)}`;
  }

  async function getPersistedCooldowns() {
    try {
      const data = await chrome.storage.local.get([RATE_LIMIT_STORAGE_KEY]);
      const map = data[RATE_LIMIT_STORAGE_KEY] || {};
      const now = Date.now();
      let changed = false;
      for (const id of Object.keys(map)) {
        if (!map[id] || map[id] <= now) {
          delete map[id];
          changed = true;
        }
      }
      if (changed) {
        chrome.storage.local.set({ [RATE_LIMIT_STORAGE_KEY]: map }).catch(() => {});
      }
      return map;
    } catch (e) {
      return {};
    }
  }

  async function setPersistedCooldown(key, durationMs) {
    if (!key) return;
    const clamped = Math.max(5000, Math.min(180000, Number(durationMs) || 60000));
    const expiresAt = Date.now() + clamped;
    try {
      const map = await getPersistedCooldowns();
      map[keyId(key)] = expiresAt;
      await chrome.storage.local.set({ [RATE_LIMIT_STORAGE_KEY]: map });
    } catch (e) {}
    if (typeof markKeyRateLimited === "function") {
      markKeyRateLimited(key);
    }
  }

  // ── Floating Looper Pill UI ──
  function ensurePill() {
    let pill = document.getElementById("hs-looper-pill");
    if (pill) return pill;

    pill = document.createElement("div");
    pill.id = "hs-looper-pill";
    pill.style.cssText = `
      position: fixed;
      right: 16px;
      bottom: 16px;
      z-index: 2147483646;
      min-width: 260px;
      max-width: 340px;
      background: #000000;
      color: #ffffff;
      border: 1px solid rgba(255, 255, 255, 0.22);
      border-radius: 14px;
      padding: 10px 12px;
      box-shadow: none;
      backdrop-filter: none;
      -webkit-backdrop-filter: none;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      font-size: 12px;
      line-height: 1.4;
      user-select: none;
    `;

    pill.innerHTML = `
      <style>
        #hs-looper-pill button:focus-visible { outline: 2px solid #ffffff; outline-offset: 2px; }
        @media (prefers-reduced-motion: reduce) { #hs-looper-pill * { transition: none !important; } }
      </style>
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;">
        <div style="display:flex;align-items:center;gap:6px;font-weight:700;font-size:12.5px;">
          <span aria-hidden="true">🔁</span>
          <span id="hs-looper-title">MCQ Looper</span>
          <span id="hs-looper-count" style="background:#111111;color:#d4d4d8;border:1px solid rgba(255,255,255,0.22);padding:2px 8px;border-radius:999px;font-family:monospace;font-size:11px;font-variant-numeric:tabular-nums;">0/30</span>
        </div>
        <div style="display:flex;align-items:center;gap:6px;">
          <button id="hs-looper-toggle-btn" type="button" title="Pause / Resume / Solve" style="background:#ffffff;color:#000000;border:1px solid #ffffff;border-radius:7px;padding:4px 9px;min-height:26px;font-size:11px;font-weight:700;cursor:pointer;">⏸ Pause</button>
          <button id="hs-looper-repick-btn" type="button" title="Re-pick Next button or region" aria-label="Re-pick Next button or region" style="background:#ffffff;color:#000000;border:1px solid #ffffff;border-radius:7px;min-width:26px;min-height:26px;padding:4px 8px;font-size:12px;cursor:pointer;"><span aria-hidden="true">🎯</span></button>
          <button id="hs-looper-stop-btn" type="button" title="Stop & Close Looper (Alt+L)" aria-label="Stop and Close Looper" style="background:#ffffff;color:#000000;border:1px solid #ffffff;border-radius:7px;min-width:26px;min-height:26px;padding:4px 8px;font-size:12px;font-weight:700;cursor:pointer;"><span aria-hidden="true">✕</span></button>
        </div>
      </div>
      <div id="hs-looper-status" style="color:#d4d4d8;font-size:11.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">Ready</div>
      <div id="hs-looper-detail" style="color:#a1a1aa;font-size:11px;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;"></div>
    `;

    document.body.appendChild(pill);

    pill.querySelector("#hs-looper-stop-btn").addEventListener("click", () => stopLooper());
    pill.querySelector("#hs-looper-toggle-btn").addEventListener("click", async () => {
      if (state.mode === "semi-auto") {
        if (!state.busy) runSingleStep({ advance: false });
        return;
      }
      if (state.paused) {
        state.paused = false;
        state.running = true;
        updatePill("Resuming...", "");
        await saveTabSession();
        runHandsFreeLoop();
      } else {
        state.paused = true;
        state.abortWait = true;
        updatePill("⏸ Paused by user", state.lastDetail);
        await saveTabSession();
      }
    });
    pill.querySelector("#hs-looper-repick-btn").addEventListener("click", async () => {
      const wasRunning = state.running && !state.paused;
      state.paused = true;
      state.abortWait = true;
      const cfg = await loadConfig();
      if (cfg.looperCaptureMode === "region") {
        const rect = await pickSnipRegion();
        if (rect) state.savedRect = rect;
      }
      if (cfg.looperMode === "hands-free" && cfg.looperNextStrategy === "pick") {
        if (cfg.looperAdvanceFlow === "submit-then-next") {
          const pickedSub = await pickNextButton(cfg, "Looper (1/2): Click the 'Submit' button • Esc to cancel");
          if (pickedSub) {
            state.submitSelector = pickedSub.selector;
            state.submitText = pickedSub.text;
          }
          const pickedNext = await pickNextButton(cfg, "Looper (2/2): Click the 'Next' button • Esc to cancel");
          if (pickedNext) {
            state.nextSelector = pickedNext.selector;
            state.nextText = pickedNext.text;
          }
        } else {
          const picked = await pickNextButton(cfg);
          if (picked) {
            state.nextSelector = picked.selector;
            state.nextText = picked.text;
          }
        }
      }
      await saveTabSession();
      if (wasRunning && state.active) {
        state.paused = false;
        runHandsFreeLoop();
      } else {
        updatePill("Setup updated", state.nextText ? `Next: "${state.nextText}"` : "");
      }
    });

    loadConfig().then(applyPillTheme).catch(() => {});
    return pill;
  }

  function removePill() {
    const pill = document.getElementById("hs-looper-pill");
    if (pill) pill.remove();
  }

  function updatePill(statusText, detailText = "", maxQ = null) {
    if (!state.active) return;
    state.lastStatus = statusText || state.lastStatus;
    state.lastDetail = detailText !== undefined ? detailText : state.lastDetail;
    const pill = ensurePill();
    const statusEl = pill.querySelector("#hs-looper-status");
    const detailEl = pill.querySelector("#hs-looper-detail");
    const countEl = pill.querySelector("#hs-looper-count");
    const toggleBtn = pill.querySelector("#hs-looper-toggle-btn");

    if (statusEl) statusEl.textContent = statusText;
    if (detailEl) detailEl.textContent = detailText || "";
    if (countEl && maxQ !== null) countEl.textContent = `${state.solvedCount}/${maxQ}`;
    if (toggleBtn) {
      if (state.mode === "semi-auto") {
        toggleBtn.textContent = state.busy ? "⏳ Solving" : "⚡ Solve";
      } else {
        toggleBtn.textContent = state.paused ? "▶ Resume" : "⏸ Pause";
      }
    }
  }

  // ── Setup Pickers (isolated from content.js snipping) ──
  function pickSnipRegion() {
    return new Promise((resolve) => {
      const overlay = document.createElement("div");
      overlay.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,0.45);z-index:2147483645;cursor:crosshair;touch-action:none;";
      const hint = document.createElement("div");
      hint.textContent = "Looper: Drag around Question + Options • Right-click or Esc to cancel";
      hint.style.cssText = "position:fixed;top:14px;left:50%;transform:translateX(-50%);background:#000000;color:#ffffff;padding:8px 16px;border-radius:999px;font:600 12px/1.3 sans-serif;z-index:2147483647;pointer-events:none;border:1px solid rgba(255,255,255,0.25);box-shadow:none;";
      const box = document.createElement("div");
      box.style.cssText = "position:fixed;border:2px dashed #ffffff;background:rgba(255,255,255,0.08);box-shadow:0 0 0 1px rgba(0,0,0,0.65);z-index:2147483646;pointer-events:none;display:none;";

      document.body.appendChild(overlay);
      document.body.appendChild(hint);
      document.body.appendChild(box);

      let sx = null, sy = null;
      const done = (rect) => {
        window.removeEventListener("keydown", onKey, true);
        window.removeEventListener("blur", onCancel);
        overlay.remove();
        hint.remove();
        box.remove();
        resolve(rect);
      };
      const onCancel = () => { sx = null; done(null); };
      const onKey = (e) => {
        if (e.key === "Escape") { e.preventDefault(); onCancel(); }
      };
      window.addEventListener("keydown", onKey, true);
      window.addEventListener("blur", onCancel);

      overlay.addEventListener("contextmenu", (e) => { e.preventDefault(); onCancel(); });
      overlay.addEventListener("pointerdown", (e) => {
        if (e.pointerType === "mouse" && e.button !== 0) return;
        e.preventDefault();
        try { overlay.setPointerCapture?.(e.pointerId); } catch (_) {}
        sx = e.clientX;
        sy = e.clientY;
        box.style.left = `${sx}px`;
        box.style.top = `${sy}px`;
        box.style.width = "0px";
        box.style.height = "0px";
        box.style.display = "block";
      });
      overlay.addEventListener("pointermove", (e) => {
        if (sx === null) return;
        const x = Math.min(sx, e.clientX);
        const y = Math.min(sy, e.clientY);
        const w = Math.abs(e.clientX - sx);
        const h = Math.abs(e.clientY - sy);
        box.style.left = `${x}px`;
        box.style.top = `${y}px`;
        box.style.width = `${w}px`;
        box.style.height = `${h}px`;
      });
      overlay.addEventListener("pointerup", (e) => {
        if (sx === null) return;
        const x = Math.min(sx, e.clientX);
        const y = Math.min(sy, e.clientY);
        const w = Math.abs(e.clientX - sx);
        const h = Math.abs(e.clientY - sy);
        sx = null;
        if (w < 40 || h < 40) {
          done(null);
          return;
        }
        done({ x, y, w, h });
      });
      overlay.addEventListener("pointercancel", onCancel);
    });
  }

  function buildSelectorForElement(el) {
    if (!el || el.nodeType !== 1) return "";
    if (el.id) return `#${CSS.escape(el.id)}`;
    const parts = [];
    let cur = el;
    let depth = 0;
    while (cur && cur.nodeType === 1 && cur !== document.body && depth < 5) {
      let part = cur.tagName.toLowerCase();
      if (cur.id) {
        parts.unshift(`#${CSS.escape(cur.id)}`);
        break;
      }
      const parent = cur.parentElement;
      if (parent) {
        const siblings = Array.from(parent.children).filter(c => c.tagName === cur.tagName);
        if (siblings.length > 1) {
          part += `:nth-of-type(${siblings.indexOf(cur) + 1})`;
        }
      }
      parts.unshift(part);
      cur = parent;
      depth++;
    }
    return parts.join(" > ");
  }

  function pickNextButton(cfg = LOOPER_DEFAULTS, promptText = "") {
    return new Promise((resolve) => {
      const hint = document.createElement("div");
      hint.textContent = promptText || "Looper: Click the 'Next' or 'Submit' button once to bind it • Esc to cancel";
      hint.style.cssText = "position:fixed;top:14px;left:50%;transform:translateX(-50%);background:#000000;color:#ffffff;padding:8px 16px;border-radius:999px;font:600 12px/1.3 sans-serif;z-index:2147483647;pointer-events:none;border:1px solid rgba(255,255,255,0.25);box-shadow:none;";

      const ring = document.createElement("div");
      ring.style.cssText = "position:fixed;border:2px solid #ffffff;background:rgba(255,255,255,0.08);box-shadow:0 0 0 1px rgba(0,0,0,0.65);border-radius:6px;z-index:2147483646;pointer-events:none;display:none;";

      document.body.appendChild(hint);
      document.body.appendChild(ring);

      let lastTarget = null;
      const cleanup = (res) => {
        window.removeEventListener("pointermove", onMove, true);
        window.removeEventListener("click", onClick, true);
        window.removeEventListener("keydown", onKey, true);
        hint.remove();
        ring.remove();
        resolve(res);
      };

      const onKey = (e) => {
        if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); cleanup(null); }
      };

      const onMove = (e) => {
        const el = e.target && e.target.closest
          ? (e.target.closest("button, a, [role='button'], input[type='button'], input[type='submit']") || e.target)
          : e.target;
        if (!el || el.closest("#hs-looper-pill")) {
          ring.style.display = "none";
          lastTarget = null;
          return;
        }
        lastTarget = el;
        const r = el.getBoundingClientRect();
        ring.style.left = `${r.left - 2}px`;
        ring.style.top = `${r.top - 2}px`;
        ring.style.width = `${r.width + 4}px`;
        ring.style.height = `${r.height + 4}px`;
        ring.style.display = "block";
      };

      const onClick = (e) => {
        if (e.target && e.target.closest && e.target.closest("#hs-looper-pill")) return;
        e.preventDefault();
        e.stopPropagation();
        const el = lastTarget || e.target;
        if (!el) { cleanup(null); return; }
        const text = (el.innerText || el.value || el.getAttribute("aria-label") || el.getAttribute("title") || "").trim();
        const blockReason = isNavButtonBlocked(text, cfg, { explicitPick: true });
        if (blockReason) {
          hint.textContent = `⚠️ ${blockReason}`;
          hint.style.borderColor = "#f59e0b";
          return;
        }
        cleanup({ selector: buildSelectorForElement(el), text });
      };

      window.addEventListener("pointermove", onMove, true);
      window.addEventListener("click", onClick, true);
      window.addEventListener("keydown", onKey, true);
    });
  }

  // ── Native Quality Capture (Zero Downscaling, Zero Quality Downgrade) ──
  async function hideExtensionOverlaysForCapture() {
    const ids = ["hs-looper-pill", "hs-answer-overlay", "hs-dot-trigger", "hs-github-star-toast"];
    const restored = [];
    for (const id of ids) {
      const el = document.getElementById(id);
      if (el) {
        restored.push({ el, vis: el.style.visibility });
        el.style.visibility = "hidden";
      }
    }
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    return () => {
      for (const item of restored) {
        item.el.style.visibility = item.vis;
      }
    };
  }

  async function captureNativeScreenshot(captureMode, savedRect, cfg = LOOPER_DEFAULTS) {
    const restore = await hideExtensionOverlaysForCapture();
    let dataUrl = null;
    try {
      const res = await chrome.runtime.sendMessage({ action: "captureScreen" });
      dataUrl = res && res.dataUrl ? res.dataUrl : null;
    } finally {
      restore();
    }
    if (!dataUrl) throw new Error("Screen capture failed. Check tab permissions.");

    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const dpr = window.devicePixelRatio || 1;
        const canvas = document.createElement("canvas");
        const ctx = canvas.getContext("2d");
        let jpegQuality = 0.85;

        if (captureMode === "region" && savedRect && savedRect.w > 20 && savedRect.h > 20) {
          const sx = Math.max(0, Math.round(savedRect.x * dpr));
          const sy = Math.max(0, Math.round(savedRect.y * dpr));
          const sw = Math.min(img.naturalWidth - sx, Math.round(savedRect.w * dpr));
          const sh = Math.min(img.naturalHeight - sy, Math.round(savedRect.h * dpr));
          if (sw <= 10 || sh <= 10) {
            reject(new Error("Locked region is outside captured viewport."));
            return;
          }
          canvas.width = sw;
          canvas.height = sh;
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = "high";
          ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
        } else {
          // Fullscreen Viewport: native by default, or user-configured scaling & JPEG quality
          const maxW = (cfg.looperViewportScale && cfg.looperViewportScale !== "native")
            ? Number(cfg.looperViewportScale)
            : 0;
          const q = Number(cfg.looperViewportQuality);
          if (!Number.isNaN(q) && q >= 0.4 && q <= 0.95) {
            jpegQuality = q;
          }
          if (maxW > 0 && img.naturalWidth > maxW) {
            const ratio = maxW / img.naturalWidth;
            canvas.width = maxW;
            canvas.height = Math.max(1, Math.round(img.naturalHeight * ratio));
          } else {
            canvas.width = img.naturalWidth;
            canvas.height = img.naturalHeight;
          }
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = "high";
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        }

        const base64 = canvas.toDataURL("image/jpeg", jpegQuality).split(",")[1];

        // Tiny perceptual pixel sample solely for duplicate-question detection
        let pixelHash = "";
        try {
          const sample = document.createElement("canvas");
          sample.width = 24;
          sample.height = 14;
          const sctx = sample.getContext("2d");
          sctx.drawImage(canvas, 0, 0, 24, 14);
          const pixels = sctx.getImageData(0, 0, 24, 14).data;
          let bits = "";
          for (let i = 0; i < pixels.length; i += 16) {
            const lum = (pixels[i] + pixels[i + 1] + pixels[i + 2]) / 3;
            bits += Math.round(lum / 16).toString(16);
          }
          pixelHash = hashString(bits);
        } catch (e) {}

        resolve({ base64, pixelHash });
      };
      img.onerror = () => reject(new Error("Failed to decode screen capture."));
      img.src = dataUrl;
    });
  }

  // ── DOM Text Extractor for "DOM Text First + Vision Fallback" ──
  function getControlLabelText(ctrl) {
    if (ctrl.labels && ctrl.labels.length > 0) {
      return Array.from(ctrl.labels).map(l => l.innerText || l.textContent).join(" ").trim();
    }
    const parent = ctrl.closest("label, li, tr, .option, .choice, div[class*='option'], div[class*='choice']");
    if (parent) return (parent.innerText || parent.textContent || "").trim();
    if (ctrl.parentElement) return (ctrl.parentElement.innerText || ctrl.parentElement.textContent || "").trim();
    return "";
  }

  function extractDomQuestionForLooper(savedRect) {
    const rawControls = Array.from(document.querySelectorAll('input[type="radio"], input[type="checkbox"], [role="radio"], [role="checkbox"]'));
    const controls = rawControls.filter(el => {
      if (!isControlInViewport(el)) return false;
      if (savedRect) {
        const vis = getControlVisualTarget(el);
        const r = vis ? vis.getBoundingClientRect() : el.getBoundingClientRect();
        if (rectOverlapScore(r, savedRect) < 0) return false;
      }
      return true;
    });

    if (controls.length < 2 || controls.length > 10) {
      return { ok: false, reason: "option-count" };
    }

    // Check if there are large visual elements (diagrams, charts, canvas, large SVGs/images)
    const hasVisualMedia = Array.from(document.querySelectorAll("canvas, img, svg")).some(media => {
      if (!isInViewport(media)) return false;
      const r = media.getBoundingClientRect();
      if (r.width < 90 || r.height < 90) return false;
      if (savedRect && rectOverlapScore(r, savedRect) < 0) return false;
      return true;
    });
    if (hasVisualMedia) {
      return { ok: false, reason: "visual-media" };
    }

    // Find lowest common ancestor wrapping all option controls
    let container = controls[0].parentElement;
    while (container && container !== document.body) {
      if (controls.every(c => container.contains(c))) break;
      container = container.parentElement;
    }
    if (!container || container === document.body) {
      return { ok: false, reason: "no-container" };
    }
    // Walk up 1 level if container only holds options and no question prompt
    if ((container.innerText || "").trim().length < 40 && container.parentElement && container.parentElement !== document.body) {
      const parentText = (container.parentElement.innerText || "").trim();
      if (parentText.length < 3000) container = container.parentElement;
    }

    const fullText = (container.innerText || "").trim();
    if (fullText.length < 20 || fullText.length > 4500) {
      return { ok: false, reason: "text-bounds" };
    }

    const isMulti = controls.some(c => c.type === "checkbox" || c.getAttribute("role") === "checkbox");
    const optionLines = controls.map((c, idx) => {
      const letter = String.fromCharCode(65 + idx);
      const label = getControlLabelText(c).replace(/\s+/g, " ").trim();
      return `${letter}) ${label}`;
    });

    if (optionLines.some(l => l.length <= 3)) {
      return { ok: false, reason: "empty-option-label" };
    }

    return {
      ok: true,
      isMulti,
      textPayload: `Question Context:\n${fullText}\n\nDetected ${isMulti ? "MULTI-SELECT CHECKBOX" : "SINGLE-CHOICE RADIO"} Options:\n${optionLines.join("\n")}`
    };
  }

  function getControlsSignature() {
    const visibleControls = Array.from(document.querySelectorAll('input[type="radio"], input[type="checkbox"], [role="radio"], [role="checkbox"]'))
      .filter(isControlInViewport)
      .slice(0, 8)
      .map(c => getControlLabelText(c).slice(0, 60))
      .join("|");
    return hashString(`${location.href}::${visibleControls}`);
  }

  function getDomSignature(pixelHash = "") {
    const visibleControls = Array.from(document.querySelectorAll('input[type="radio"], input[type="checkbox"], [role="radio"], [role="checkbox"]'))
      .filter(isControlInViewport)
      .slice(0, 8)
      .map(c => getControlLabelText(c).slice(0, 60))
      .join("|");
    const headings = Array.from(document.querySelectorAll("h1, h2, h3, p, legend, [class*='question']"))
      .filter(isInViewport)
      .slice(0, 6)
      .map(el => (el.innerText || "").trim().slice(0, 80))
      .join("|");
    return hashString(`${location.href}::${headings}::${visibleControls}::${pixelHash}`);
  }

  // ── Isolated Stream API Caller (preserves status & retryAfterMs) ──
  function looperCallStream({ url, headers, body, deadlineMs }) {
    return new Promise((resolve) => {
      let port;
      try {
        port = chrome.runtime.connect({ name: "stream_api" });
      } catch (e) {
        resolve({ ok: false, error: "Extension context invalidated. Refresh page (F5).", status: 0, retryAfterMs: 0 });
        return;
      }

      let settled = false;
      const finish = (res) => {
        if (settled) return;
        settled = true;
        try { port.disconnect(); } catch (e) {}
        resolve(res);
      };

      port.onMessage.addListener((msg) => {
        if (msg.type === "done") {
          finish({ ok: true, text: msg.text, truncated: msg.truncated });
        } else if (msg.type === "error") {
          finish({ ok: false, error: msg.error, status: msg.status || 0, retryAfterMs: msg.retryAfterMs || 0 });
        }
      });

      port.onDisconnect.addListener(() => {
        if (chrome.runtime.lastError) {
          finish({ ok: false, error: chrome.runtime.lastError.message || "Background connection lost", status: 0, retryAfterMs: 0 });
        } else {
          finish({ ok: false, error: "Background closed connection early", status: 0, retryAfterMs: 0 });
        }
      });

      port.postMessage({ type: "start", provider: "Groq", url, headers, body, deadlineMs });
    });
  }

  function buildLooperPrompts(cfg, { isDomText, domPayload }) {
    const subjectKey = (cfg.subject === "logical-reasoning") ? "aptitude-reasoning" : (cfg.subject || "auto");
    const domainIntro = (typeof getSubjectPersona === "function")
      ? getSubjectPersona(subjectKey, {})
      : "You are an Expert Academic Problem Solver.";

    const forceRule = cfg.looperForceOption
      ? "\nFORCE COMMITMENT RULE (MANDATORY): NEVER reply 'cannot determine', 'insufficient information', 'ambiguous', or 'none of the options'. Even if uncertain, cut off, or low clarity, you MUST pick your single highest-probability option (or most probable set for multi-select checkboxes) and output it in the exact format below."
      : "\nUNCERTAINTY RULE: If the question is unreadable, missing context, or you are NOT SURE of the answer, write `Correct Option(s): UNSURE` instead of guessing.";

    const sysPrompt = `${domainIntro}
TWO-STEP REASONING PROTOCOL:
Solve concisely inside <think>...</think> (under 100 words).
- Check if options are square checkboxes (multi-select / select all that apply) or circular radio buttons (single choice).${forceRule}
Outside <think>, output EXACTLY two lines and nothing else:
Why: <one short line summarizing why the option(s) are correct>
Correct Option(s): <Option Letter(s)> — <full option text(s)> (For multi-select, separate option texts with ' | ', e.g. "Options A, C — First text | Third text")`;

    const userText = isDomText
      ? `Solve this MCQ from the extracted page text. Output concise <think>...</think> then exactly the two lines (Why: ... and Correct Option(s): ...).\n\n${domPayload}`
      : "Solve the MCQ question in this screenshot. Output concise <think>...</think> then exactly the two lines (Why: ... and Correct Option(s): <Letter(s)> — <full text>).";

    return { sysPrompt, userText };
  }

  async function solveQuestionWithAutoWait(cfg, { base64, domResult }) {
    const rawKeys = (cfg.keys && cfg.keys.Groq) ? cfg.keys.Groq : "";
    const parsedKeys = rawKeys.split(/[\n,]+/).map(k => k.trim()).filter(Boolean);
    if (!parsedKeys.length) {
      return { ok: false, fatal: true, error: "No Groq API keys configured. Add keys in Settings." };
    }

    const customModel = (cfg.models && cfg.models.Groq) || "";
    const lastGoodModel = (cfg.lastGood && cfg.lastGood.GroqModel) || "";
    const visionModels = (typeof getGroqVisionModels === "function")
      ? getGroqVisionModels(customModel, lastGoodModel)
      : ["qwen/qwen3.8-27b"];

    const useDomText = !!(domResult && domResult.ok);
    const modelsToTry = useDomText && !customModel
      ? [...visionModels, "llama-3.3-70b-versatile"]
      : visionModels;

    const { sysPrompt, userText } = buildLooperPrompts(cfg, {
      isDomText: useDomText,
      domPayload: useDomText ? domResult.textPayload : ""
    });

    while (state.active && !state.paused) {
      const cooldowns = await getPersistedCooldowns();
      const readyKeys = [];
      const coolingEntries = [];

      for (const k of parsedKeys) {
        const exp = cooldowns[keyId(k)] || 0;
        if (exp > Date.now()) {
          coolingEntries.push({ key: k, expiresAt: exp });
        } else {
          readyKeys.push(k);
        }
      }

      if (readyKeys.length === 0) {
        if (!cfg.looperAutoWait429) {
          return { ok: false, error: "All Groq keys rate-limited (HTTP 429)." };
        }
        const earliest = Math.min(...coolingEntries.map(e => e.expiresAt));
        while (Date.now() < earliest) {
          if (!state.active || state.paused) return { ok: false, aborted: true };
          const secs = Math.max(1, Math.ceil((earliest - Date.now()) / 1000));
          updatePill(`⏳ Rate limit (429) — resuming in ${secs}s`, "Waiting for key cooldown...", cfg.looperMaxQuestions);
          await sleep(Math.min(1000, Math.max(200, earliest - Date.now())));
        }
        continue;
      }

      // Rotate across ready keys using background reservation when available
      let orderedKeys = readyKeys;
      if (readyKeys.length > 1) {
        try {
          const res = await chrome.runtime.sendMessage({ action: "reserveGroqKeyIndex", total: readyKeys.length });
          if (res && typeof res.index === "number") {
            orderedKeys = [...readyKeys.slice(res.index), ...readyKeys.slice(0, res.index)];
          }
        } catch (e) {}
      }

      let lastErr = "Groq API failed";
      let hitAny429 = false;

      for (const apiKey of orderedKeys) {
        for (const model of modelsToTry) {
          if (!state.active || state.paused) return { ok: false, aborted: true };

          const messages = useDomText
            ? [
                { role: "system", content: sysPrompt },
                { role: "user", content: userText }
              ]
            : [
                { role: "system", content: sysPrompt },
                {
                  role: "user",
                  content: [
                    { type: "text", text: userText },
                    { type: "image_url", image_url: { url: `data:image/jpeg;base64,${base64}` } }
                  ]
                }
              ];

          const res = await looperCallStream({
            url: "https://api.groq.com/openai/v1/chat/completions",
            headers: {
              "Content-Type": "application/json",
              "Authorization": `Bearer ${apiKey}`
            },
            body: {
              model,
              max_tokens: 750,
              temperature: 0,
              messages
            },
            deadlineMs: 14000
          });

          if (res.ok) {
            return {
              ok: true,
              text: res.text,
              usedDomText: useDomText,
              healthyKeyCount: readyKeys.length
            };
          }

          lastErr = res.error || "API call failed";
          if (is429(res.error, res.status)) {
            hitAny429 = true;
            await setPersistedCooldown(apiKey, res.retryAfterMs || 60000);
            break; // Move to next key
          }
          if (/401|invalid_api_key/i.test(lastErr)) {
            break; // Bad key, try next key
          }
        }
      }

      if (hitAny429 && cfg.looperAutoWait429) {
        continue; // Re-enter wait loop until earliest key clears
      }
      return { ok: false, error: lastErr };
    }

    return { ok: false, aborted: true };
  }

  // ── Looper-only Option Selector (Uncertainty Guard, MSQ-safe & Disambiguated) ──
  function isControlChecked(el) {
    if (!el) return false;
    if (el.tagName === "INPUT") return !!el.checked;
    if (el.getAttribute && el.getAttribute("aria-checked") === "true") return true;
    const inner = el.querySelector ? el.querySelector('input[type="radio"], input[type="checkbox"], [role="radio"], [role="checkbox"]') : null;
    if (inner) return !!inner.checked || inner.getAttribute("aria-checked") === "true";
    if (el.tagName === "LABEL" && el.htmlFor) {
      const target = document.getElementById(el.htmlFor);
      if (target) return !!target.checked;
    }
    return false;
  }

  function getUnderlyingControlKey(el) {
    if (!el) return el;
    if (el.tagName === "INPUT" || el.getAttribute?.("role") === "radio" || el.getAttribute?.("role") === "checkbox") {
      return el;
    }
    if (el.tagName === "LABEL" && el.htmlFor) {
      const target = document.getElementById(el.htmlFor);
      if (target) return target;
    }
    const inner = el.querySelector ? el.querySelector('input[type="radio"], input[type="checkbox"], [role="radio"], [role="checkbox"]') : null;
    return inner || el;
  }

  function clickOptionElement(el) {
    try {
      const controlKey = getUnderlyingControlKey(el);
      const isMulti = (controlKey.tagName === "INPUT" && controlKey.type === "checkbox") ||
        (controlKey.getAttribute && controlKey.getAttribute("role") === "checkbox");
      if (isMulti && isControlChecked(controlKey)) return true;

      const clickTarget = getControlVisualTarget(el) || el;
      clickTarget.scrollIntoView({ behavior: "smooth", block: "center" });
      if (el.tagName === "INPUT" && !isElementVisible(el) && clickTarget !== el) {
        clickTarget.click();
      } else {
        el.click();
      }
      el.dispatchEvent(new Event("change", { bubbles: true }));
      el.dispatchEvent(new Event("input", { bubbles: true }));
      return true;
    } catch (e) {
      return false;
    }
  }

  function looperExtractTargets(rawText) {
    if (!rawText) return [];
    const cleaned = String(rawText).replace(/\*\*/g, "").trim();
    if (!cleaned || UNCERTAIN_RE.test(cleaned)) return [];

    const targets = [];
    const lines = cleaned.split(/[\n;]+/).map(s => s.trim()).filter(Boolean);

    for (const line of lines) {
      // Case 1: Repeated pairs on one line: "Option A — Foo, Option C — Bar" or "A) Foo, C) Bar"
      const pairRe = /(?:Options?\s*)?([A-H1-8])(?:\s*[\)\.\:\—\-]\s*|\s+—\s+)([^,;]+?)(?=(?:\s*[,;]\s*(?:Options?\s*)?[A-H1-8](?:\s*[\)\.\:\—\-]|\s+—))|$)/gi;
      const pairMatches = Array.from(line.matchAll(pairRe));
      if (pairMatches.length > 1) {
        for (const m of pairMatches) {
          targets.push({
            letter: m[1].toUpperCase(),
            content: (m[2] || "").replace(/^\s*[-—:]\s*/, "").trim().toLowerCase()
          });
        }
        continue;
      }

      // Case 2: Grouped letters: "Options A, B, C — text1 | text2 | text3" or "Options A and C"
      const multiLetterMatch = line.match(/(?:Options?|Ans(?:wer)?s?)\s*[:\—\-]?\s*([A-H1-8](?:\s*(?:,|&|\/|\band\b)\s*[A-H1-8])+)(?:\s*(?:[:\—\-]|$))?/i) ||
        line.match(/^([A-H1-8](?:\s*(?:,|&|\/|\band\b)\s*[A-H1-8])+)(?:\s*(?:[:\—\-]|$))?/i);

      if (multiLetterMatch) {
        const letters = multiLetterMatch[1].replace(/\band\b/gi, ",").match(/[A-H1-8]/gi) || [];
        const remainder = line.slice(multiLetterMatch[0].length).replace(/^[\s\:\—\-]+/, "").trim();
        let contentParts = remainder ? remainder.split(/\s*[|;]+\s*/).map(s => s.trim()).filter(Boolean) : [];
        if (contentParts.length === 1 && letters.length > 1 && remainder.includes(",")) {
          const commaSplit = remainder.split(/\s*,\s*/).map(s => s.trim()).filter(Boolean);
          if (commaSplit.length === letters.length) contentParts = commaSplit;
        }
        letters.forEach((l, idx) => {
          targets.push({
            letter: l.toUpperCase(),
            content: (contentParts[idx] || "").toLowerCase()
          });
        });
        continue;
      }

      // Case 3: Single option: "Option B — some text" or "B) some text"
      const singleMatch = line.match(/^(?:Options?\s*)?([A-H1-8])\b(?:\s*[\)\.\:\—\-]\s*|\s*$)(.*)$/i);
      if (singleMatch) {
        targets.push({
          letter: singleMatch[1].toUpperCase(),
          content: (singleMatch[2] || "").trim().toLowerCase()
        });
      } else {
        targets.push({
          letter: "",
          content: line.toLowerCase()
        });
      }
    }

    const unique = [];
    const seen = new Set();
    for (const t of targets) {
      const key = t.letter ? `letter_${t.letter}` : `content_${t.content}`;
      if (key && !seen.has(key)) {
        seen.add(key);
        unique.push(t);
      }
    }
    return unique;
  }

  function matchesExplicitLetterPrefix(txt, letter) {
    if (!txt || !letter) return false;
    const escaped = letter.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const prefixRe = new RegExp(`^(?:\\(${escaped}\\)|\\[${escaped}\\]|${escaped}[\\)\\.\\:\\-])(?:\\s|$)`, "i");
    return prefixRe.test(txt) || txt === letter;
  }

  function isUncertainMcqAnswer(parts, cleanText, cfg) {
    if (cfg.looperForceOption) return false;
    const correct = (parts && parts.correct ? parts.correct : "").trim();
    if (!correct) return true;
    if (UNCERTAIN_RE.test(correct)) return true;
    // Detect explicit hedging like "A or B" / "Option A or C"
    if (/\b(?:option\s*)?[A-H1-8]\s+or\s+(?:option\s*)?[A-H1-8]\b/i.test(correct)) return true;
    if (!/^[A-H1-8]\b/i.test(correct) && !/^Options?\s+[A-H1-8]/i.test(correct) && UNCERTAIN_RE.test(cleanText || "")) {
      return true;
    }
    return false;
  }

  function looperSelectOption(optionText, cfg, savedRect) {
    const targets = looperExtractTargets(optionText);
    if (!targets.length) {
      if (cfg.looperForceOption && cfg.looperForceFallback) {
        return tryHardForceFallback(savedRect);
      }
      return { success: false, count: 0, total: 0, fallbackForced: false };
    }

    // Collect ordered visible option controls (supports opacity:0 styled radios/checkboxes)
    const rawInputs = Array.from(document.querySelectorAll('input[type="radio"], input[type="checkbox"], [role="radio"], [role="checkbox"]'))
      .filter(el => {
        if (el.disabled || !isControlInViewport(el)) return false;
        const vis = getControlVisualTarget(el);
        const r = vis ? vis.getBoundingClientRect() : el.getBoundingClientRect();
        if (savedRect && rectOverlapScore(r, savedRect) < 0) return false;
        const txt = getControlLabelText(el);
        return txt && !isNavButtonBlocked(txt, cfg) && !SAFE_NEXT_RE.test(txt);
      });

    const candidates = Array.from(document.querySelectorAll(
      'input[type="radio"], input[type="checkbox"], [role="radio"], [role="checkbox"], ' +
      'label, button, li, div[class*="option"], div[class*="choice"], div[class*="answer"], div[class*="mcq"]'
    )).filter(el => {
      if (!isControlInViewport(el)) return false;
      const txt = (el.tagName === "INPUT") ? getControlLabelText(el) : (el.innerText || el.textContent || "").trim();
      if (!txt || txt.length > 260) return false;
      if (DESTRUCTIVE_NAV_RE.test(txt) || SUBMIT_BTN_RE.test(txt) || SAFE_NEXT_RE.test(txt)) return false;
      return true;
    });

    let clickedCount = 0;
    const usedControlKeys = new Set();

    for (const target of targets) {
      const letter = (target.letter || "").toLowerCase();
      const content = (target.content || "").trim().toLowerCase();
      let bestEl = null;
      let bestScore = 0;

      for (const el of candidates) {
        const controlKey = getUnderlyingControlKey(el);
        if (usedControlKeys.has(controlKey)) continue;

        const txt = ((el.tagName === "INPUT") ? getControlLabelText(el) : (el.innerText || el.textContent || "")).trim().toLowerCase();
        if (!txt) continue;

        let score = 0;
        if (content && txt === content) score += 100;
        else if (content && content.length > 2 && (txt.includes(content) || content.includes(txt))) score += 65;

        if (letter && matchesExplicitLetterPrefix(txt, letter)) {
          score += 80;
        }
        if (score === 0) continue;

        if (el.tagName === "INPUT" || el.getAttribute("role") === "radio" || el.getAttribute("role") === "checkbox") score += 20;
        if (el.tagName === "LABEL") score += 12;
        const vis = getControlVisualTarget(el) || el;
        score += rectOverlapScore(vis.getBoundingClientRect(), savedRect);

        if (score > bestScore) {
          bestScore = score;
          bestEl = el;
        }
      }

      // Positional fallback (A -> index 0, B -> index 1...) when DOM labels lack letter prefixes
      if ((!bestEl || bestScore < 45) && letter && rawInputs.length >= 2 && rawInputs.length <= 8) {
        const idx = /^[a-h]$/.test(letter) ? (letter.charCodeAt(0) - 97) : (/^[1-8]$/.test(letter) ? (Number(letter) - 1) : -1);
        if (idx >= 0 && idx < rawInputs.length) {
          const posEl = rawInputs[idx];
          const posKey = getUnderlyingControlKey(posEl);
          if (!usedControlKeys.has(posKey)) {
            const posTxt = getControlLabelText(posEl).trim().toLowerCase();
            if (!content || posTxt.includes(content) || content.includes(posTxt) || cfg.looperForceOption || targets.length > 1) {
              bestEl = posEl;
              bestScore = 50;
            }
          }
        }
      }

      if (bestEl && bestScore >= 45 && clickOptionElement(bestEl)) {
        usedControlKeys.add(getUnderlyingControlKey(bestEl));
        clickedCount++;
      }
    }

    // For MSQ (multiple options expected), require all targets unless Force Fallback is enabled
    if (targets.length > 1 && clickedCount < targets.length && !(cfg.looperForceOption && cfg.looperForceFallback)) {
      return { success: false, partial: clickedCount > 0, count: clickedCount, total: targets.length, fallbackForced: false };
    }

    if (clickedCount > 0) {
      return { success: true, count: clickedCount, total: targets.length, fallbackForced: false };
    }

    if (cfg.looperForceOption && cfg.looperForceFallback) {
      return tryHardForceFallback(savedRect);
    }

    return { success: false, count: 0, total: targets.length, fallbackForced: false };
  }

  function tryHardForceFallback(savedRect) {
    const fallbackPool = Array.from(document.querySelectorAll(
      'input[type="radio"], input[type="checkbox"], [role="radio"], [role="checkbox"]'
    )).filter(el => {
      if (el.disabled || !isControlInViewport(el)) return false;
      const vis = getControlVisualTarget(el);
      const r = vis ? vis.getBoundingClientRect() : el.getBoundingClientRect();
      if (savedRect && rectOverlapScore(r, savedRect) < 0) return false;
      if (isControlChecked(el)) return false;
      const txt = getControlLabelText(el);
      return !DESTRUCTIVE_NAV_RE.test(txt);
    });

    if (fallbackPool.length > 0 && clickOptionElement(fallbackPool[0])) {
      const lbl = getControlLabelText(fallbackPool[0]).slice(0, 40) || "First option";
      return { success: true, count: 1, total: 1, fallbackForced: true, label: lbl };
    }
    return { success: false, count: 0, total: 1, fallbackForced: false };
  }

  // ── Next / Submit Button Finder & Safety Guard ──
  function findButtonCandidate(cfg, { selector = "", textHint = "", matchRe = null } = {}) {
    const checkCandidate = (el) => {
      if (!el || !isElementVisible(el)) return null;
      const text = (el.innerText || el.value || el.getAttribute("aria-label") || el.getAttribute("title") || "").trim();
      const blocked = isNavButtonBlocked(text, cfg);
      if (blocked) return { blocked: true, reason: blocked };
      if (el.disabled || el.getAttribute("aria-disabled") === "true") {
        return { blocked: true, disabled: true, el, text, reason: `${text || "Button"} is disabled` };
      }
      return { el, text };
    };

    if (selector) {
      try {
        const direct = document.querySelector(selector);
        if (direct) return checkCandidate(direct);
      } catch (e) {}
    }

    const buttons = Array.from(document.querySelectorAll("button, a, [role='button'], input[type='button'], input[type='submit']"));
    if (textHint) {
      const byText = buttons.find(el => isElementVisible(el) && (el.innerText || el.value || el.getAttribute("aria-label") || "").trim() === textHint);
      if (byText) return checkCandidate(byText);
    }

    if (matchRe) {
      for (const el of buttons) {
        if (!isElementVisible(el)) continue;
        const text = (el.innerText || el.value || el.getAttribute("aria-label") || el.getAttribute("title") || "").trim();
        if (!text || isNavButtonBlocked(text, cfg)) continue;
        if (matchRe.test(text)) return checkCandidate(el);
      }
    }

    return null;
  }

  function findSubmitButton(cfg) {
    if (!cfg.looperAllowSubmit) {
      return { blocked: true, reason: "Submit is disabled in Looper settings" };
    }
    const found = findButtonCandidate(cfg, {
      selector: (cfg.looperNextStrategy === "pick") ? state.submitSelector : "",
      textHint: (cfg.looperNextStrategy === "pick") ? state.submitText : "",
      matchRe: SUBMIT_BTN_RE
    });
    return found || { blocked: true, reason: "Submit button not found on page" };
  }

  function findNextButton(cfg, { allowSubmitFallback = true } = {}) {
    if (cfg.looperNextStrategy === "pick" && state.nextSelector) {
      const picked = findButtonCandidate(cfg, {
        selector: state.nextSelector,
        textHint: state.nextText,
        matchRe: null
      });
      if (picked) return picked;

      if (allowSubmitFallback && cfg.looperAllowSubmit) {
        const sub = findButtonCandidate(cfg, { matchRe: SUBMIT_BTN_RE });
        if (sub) return sub;
      }
      return { blocked: true, reason: "Bound Next/Submit button not found on page" };
    }

    const nextMatch = findButtonCandidate(cfg, { matchRe: SAFE_NEXT_RE });
    if (nextMatch) return nextMatch;

    if (allowSubmitFallback && cfg.looperAllowSubmit) {
      const subMatch = findButtonCandidate(cfg, { matchRe: SUBMIT_BTN_RE });
      if (subMatch) return subMatch;
    }
    return { blocked: true, reason: "No Next or Submit button matched" };
  }

  async function waitForEnabledNextOrAdvance(cfg, prevControlsSig, timeoutMs = 4500) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (!state.active || state.paused) return { aborted: true };
      if (getControlsSignature() !== prevControlsSig) {
        return { advanced: true };
      }
      const nextInfo = findNextButton(cfg, { allowSubmitFallback: false });
      if (nextInfo && !nextInfo.blocked && nextInfo.el) {
        return { nextInfo };
      }
      await sleep(220);
    }
    if (getControlsSignature() !== prevControlsSig) {
      return { advanced: true };
    }
    return { nextInfo: findNextButton(cfg, { allowSubmitFallback: false }) };
  }

  async function performPostAnswerAdvance(cfg, pickedSummary) {
    const flow = cfg.looperAdvanceFlow || "auto";
    const controlsBefore = getControlsSignature();
    const domSigBefore = getDomSignature("");

    const clickAndWait = async (btnInfo, label) => {
      updatePill(label, pickedSummary, cfg.looperMaxQuestions);
      btnInfo.el.scrollIntoView({ behavior: "smooth", block: "center" });
      btnInfo.el.click();
    };

    if (flow === "submit-then-next") {
      const subInfo = findSubmitButton(cfg);
      if (!subInfo || subInfo.blocked || !subInfo.el) {
        return { ok: false, reason: subInfo?.reason || "Submit button not ready" };
      }
      await clickAndWait(subInfo, "📤 Submitting answer...");
      if (!(await interruptibleSleep(cfg.looperPostSubmitDelayMs))) return { ok: false, aborted: true };

      const waitRes = await waitForEnabledNextOrAdvance(cfg, controlsBefore, 4500);
      if (waitRes.aborted) return { ok: false, aborted: true };
      if (waitRes.advanced) return { ok: true };

      if (!waitRes.nextInfo || waitRes.nextInfo.blocked || !waitRes.nextInfo.el) {
        return { ok: false, reason: waitRes.nextInfo?.reason || "Next button not ready after Submit" };
      }
      await clickAndWait(waitRes.nextInfo, "➡️ Advancing to next...");
      await waitForQuestionAdvance(domSigBefore, 5500);
      return { ok: true };
    }

    let nextInfo = findNextButton(cfg);
    // In Smart Auto: if Next is disabled and an enabled Submit exists, click Submit first then Next!
    if (flow === "auto" && nextInfo && nextInfo.disabled && cfg.looperAllowSubmit) {
      const subInfo = findSubmitButton(cfg);
      if (subInfo && !subInfo.blocked && subInfo.el) {
        await clickAndWait(subInfo, "📤 Submitting first...");
        if (!(await interruptibleSleep(cfg.looperPostSubmitDelayMs))) return { ok: false, aborted: true };

        const waitRes = await waitForEnabledNextOrAdvance(cfg, controlsBefore, 4500);
        if (waitRes.aborted) return { ok: false, aborted: true };
        if (waitRes.advanced) return { ok: true };
        nextInfo = waitRes.nextInfo;
      }
    }

    if (!nextInfo || nextInfo.blocked || !nextInfo.el) {
      return { ok: false, reason: nextInfo?.reason || "Stopped before Submit" };
    }

    const isSubmitClick = SUBMIT_WORD_RE.test(nextInfo.text || "") || SUBMIT_BTN_RE.test(nextInfo.text || "");
    await clickAndWait(nextInfo, isSubmitClick ? "📤 Submitting answer..." : "➡️ Advancing to next...");

    if (flow === "auto" && isSubmitClick) {
      if (!(await interruptibleSleep(cfg.looperPostSubmitDelayMs))) return { ok: false, aborted: true };
      // If same question options are still on screen, look for a Next button and click it too
      if (getControlsSignature() === controlsBefore) {
        const followNext = findButtonCandidate(cfg, { matchRe: SAFE_NEXT_RE });
        if (followNext && !followNext.blocked && followNext.el) {
          await clickAndWait(followNext, "➡️ Advancing to next...");
          await waitForQuestionAdvance(domSigBefore, 5500);
          return { ok: true };
        }
      }
    }

    await waitForQuestionAdvance(domSigBefore, 5500);
    return { ok: true };
  }

  async function waitForQuestionAdvance(prevSig, timeoutMs = 6000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (!state.active || state.paused) return false;
      await sleep(250);
      if (getDomSignature("") !== prevSig.split("::")[0]) {
        return true;
      }
    }
    return false;
  }

  // ── Core Single Step & Loops ──
  async function runSingleStep({ advance = false } = {}) {
    if (state.busy || !state.active) return { done: true };
    state.busy = true;
    const cfg = await loadConfig();

    try {
      if (state.solvedCount >= cfg.looperMaxQuestions) {
        state.paused = true;
        updatePill(`⏹ Reached max cap (${cfg.looperMaxQuestions})`, "Increase cap in Looper settings", cfg.looperMaxQuestions);
        await saveTabSession();
        return { done: true };
      }

      updatePill("📷 Reading question...", state.mode === "hands-free" ? "Hands-Free Loop" : "Semi-Auto", cfg.looperMaxQuestions);

      let domResult = { ok: false };
      if (cfg.looperSolveStrategy === "dom-first") {
        domResult = extractDomQuestionForLooper(cfg.looperCaptureMode === "region" ? state.savedRect : null);
      }

      let capture = { base64: null, pixelHash: "" };
      if (!domResult.ok) {
        capture = await captureNativeScreenshot(cfg.looperCaptureMode, state.savedRect, cfg);
      }

      const currentSig = getDomSignature(capture.pixelHash);
      if (advance && cfg.looperPauseUnchanged && state.lastSignature && currentSig === state.lastSignature) {
        state.paused = true;
        updatePill("⏸ Question unchanged — paused", "Click Resume after moving to next question", cfg.looperMaxQuestions);
        await saveTabSession();
        return { done: true };
      }

      updatePill(domResult.ok ? "📝 Solving via DOM text..." : "🧠 Solving via Vision...", `Question #${state.solvedCount + 1}`, cfg.looperMaxQuestions);
      const solved = await solveQuestionWithAutoWait(cfg, { base64: capture.base64, domResult });
      if (!solved.ok) {
        if (!solved.aborted) {
          state.paused = true;
          updatePill(`⚠️ Paused: ${solved.error || "Solve failed"}`, "Fix issue and click Resume", cfg.looperMaxQuestions);
          await saveTabSession();
        }
        return { done: true };
      }

      const clean = stripThink(solved.text);
      const parts = parseMcq(clean);

      if (isUncertainMcqAnswer(parts, clean, cfg)) {
        state.paused = true;
        updatePill("⏸ AI unsure — paused safely", (parts.correct || clean).slice(0, 48), cfg.looperMaxQuestions);
        await saveTabSession();
        return { done: true };
      }

      const targetText = (parts.correct || parts.final || "").trim();
      if (!targetText && !(cfg.looperForceOption && cfg.looperForceFallback)) {
        state.paused = true;
        updatePill("⏸ No option detected in answer", clean.slice(0, 48), cfg.looperMaxQuestions);
        await saveTabSession();
        return { done: true };
      }

      const sel = looperSelectOption(targetText, cfg, cfg.looperCaptureMode === "region" ? state.savedRect : null);
      if (!sel.success) {
        state.paused = true;
        const missMsg = sel.partial
          ? `⚠️ Partial MSQ match (${sel.count}/${sel.total}) — paused`
          : "⚠️ Option not matched on page";
        updatePill(missMsg, targetText.slice(0, 48), cfg.looperMaxQuestions);
        await saveTabSession();
        return { done: true };
      }

      state.solvedCount += 1;
      chrome.runtime.sendMessage({ action: "recordUsage", source: "looper" }, () => void chrome.runtime.lastError);
      state.lastSignature = currentSig;

      const pickedSummary = sel.fallbackForced
        ? `⚠️ Forced Fallback: ${sel.label || "Option"}`
        : `Selected: ${(parts.correct || targetText).slice(0, 42)}`;
      updatePill(`✅ Solved #${state.solvedCount}`, pickedSummary, cfg.looperMaxQuestions);
      await saveTabSession();

      if (!advance) {
        return { done: false, healthyKeyCount: solved.healthyKeyCount || 1 };
      }

      // Wait post-select settle delay before advancing
      if (!(await interruptibleSleep(cfg.looperPostSelectDelayMs))) {
        return { done: true };
      }

      const adv = await performPostAnswerAdvance(cfg, pickedSummary);
      if (!adv.ok) {
        if (!adv.aborted) {
          state.paused = true;
          updatePill(`🛑 ${adv.reason || "Stopped before Submit"}`, pickedSummary, cfg.looperMaxQuestions);
          await saveTabSession();
        }
        return { done: true };
      }
      return { done: false, healthyKeyCount: solved.healthyKeyCount || 1 };
    } catch (err) {
      state.paused = true;
      updatePill(`⚠️ Error: ${err.message || err}`, "Paused safely", cfg.looperMaxQuestions);
      await saveTabSession();
      return { done: true };
    } finally {
      state.busy = false;
    }
  }

  async function runHandsFreeLoop() {
    while (state.active && state.running && !state.paused) {
      state.abortWait = false;
      const cfg = await loadConfig();
      const res = await runSingleStep({ advance: true });
      if (res.done || !state.active || state.paused) break;

      const delayMs = (cfg.looperPacingMode === "auto")
        ? Math.max(800, Math.round(4500 / Math.max(1, res.healthyKeyCount || 1)))
        : cfg.looperDelayMs;

      updatePill(`⏳ Pacing (${(delayMs / 1000).toFixed(1)}s)...`, state.lastDetail, cfg.looperMaxQuestions);
      if (!(await interruptibleSleep(delayMs))) break;
    }
  }

  function attachSemiAutoWatcher() {
    detachSemiAutoWatcher();
    const onNextClick = (e) => {
      if (!state.active || state.mode !== "semi-auto") return;
      if (e.target && e.target.closest && e.target.closest("#hs-looper-pill")) return;
      const btn = e.target && e.target.closest ? e.target.closest("button, a, [role='button'], input[type='button'], input[type='submit']") : null;
      if (!btn) return;
      const txt = (btn.innerText || btn.value || btn.getAttribute("aria-label") || btn.getAttribute("title") || "").trim();
      if (DESTRUCTIVE_NAV_RE.test(txt)) return;
      if (SAFE_NEXT_RE.test(txt) || SUBMIT_BTN_RE.test(txt) || (state.nextSelector && btn.matches && btn.matches(state.nextSelector))) {
        clearTimeout(state.semiAutoTimer);
        state.semiAutoTimer = setTimeout(() => {
          if (state.active && state.mode === "semi-auto" && !state.busy) {
            runSingleStep({ advance: false });
          }
        }, 700);
      }
    };
    document.addEventListener("click", onNextClick, true);
    state.observer = () => document.removeEventListener("click", onNextClick, true);
  }

  function detachSemiAutoWatcher() {
    clearTimeout(state.semiAutoTimer);
    if (typeof state.observer === "function") {
      state.observer();
      state.observer = null;
    }
  }

  // ── Start / Stop Entrypoint ──
  async function startLooper() {
    const cfg = await loadConfig();
    if (!cfg.looperEnabled) {
      alert("MCQ Looper is disabled in Settings → 🔁 Looper.");
      return;
    }

    state.active = true;
    state.paused = false;
    state.running = true;
    state.abortWait = false;
    state.mode = cfg.looperMode;
    state.solvedCount = 0;
    state.lastSignature = "";

    ensurePill();
    updatePill("Preparing Looper...", cfg.looperMode === "hands-free" ? "Hands-Free" : "Semi-Auto", cfg.looperMaxQuestions);

    if (cfg.looperCaptureMode === "region" && !state.savedRect) {
      updatePill("📐 Drag question region...", "Right-click or Esc to cancel", cfg.looperMaxQuestions);
      const rect = await pickSnipRegion();
      if (!rect) {
        await stopLooper();
        return;
      }
      state.savedRect = rect;
    }

    if (cfg.looperMode === "hands-free" && cfg.looperNextStrategy === "pick") {
      if (cfg.looperAdvanceFlow === "submit-then-next" && (!state.submitSelector || !state.nextSelector)) {
        if (!state.submitSelector) {
          updatePill("🎯 Step 1/2: Click 'Submit' button...", "Esc to cancel", cfg.looperMaxQuestions);
          const pickedSub = await pickNextButton(cfg, "Looper (1/2): Click the 'Submit' button • Esc to cancel");
          if (!pickedSub) {
            await stopLooper();
            return;
          }
          state.submitSelector = pickedSub.selector;
          state.submitText = pickedSub.text;
        }
        if (!state.nextSelector) {
          updatePill("🎯 Step 2/2: Click 'Next' button...", "Esc to cancel", cfg.looperMaxQuestions);
          const pickedNext = await pickNextButton(cfg, "Looper (2/2): Click the 'Next' button • Esc to cancel");
          if (!pickedNext) {
            await stopLooper();
            return;
          }
          state.nextSelector = pickedNext.selector;
          state.nextText = pickedNext.text;
        }
      } else if (!state.nextSelector) {
        updatePill("🎯 Click 'Next' or 'Submit' button once...", "Esc to cancel", cfg.looperMaxQuestions);
        const picked = await pickNextButton(cfg);
        if (!picked) {
          await stopLooper();
          return;
        }
        state.nextSelector = picked.selector;
        state.nextText = picked.text;
      }
    }

    await saveTabSession();

    if (cfg.looperMode === "semi-auto") {
      attachSemiAutoWatcher();
      await runSingleStep({ advance: false });
    } else {
      runHandsFreeLoop();
    }
  }

  async function stopLooper() {
    state.active = false;
    state.running = false;
    state.paused = false;
    state.abortWait = true;
    state.savedRect = null;
    state.submitSelector = "";
    state.submitText = "";
    state.nextSelector = "";
    state.nextText = "";
    state.lastSignature = "";
    detachSemiAutoWatcher();
    removePill();
    await clearTabSession();
  }

  async function toggleLooper() {
    if (state.active) {
      await stopLooper();
      return;
    }
    await startLooper();
  }

  // ── Resume across full page reloads (for non-SPA quizzes) ──
  async function resumeSessionIfAny() {
    const tabId = await getTabIdSafe();
    if (tabId === null) return;
    const key = `hs_looper_tab_state_${tabId}`;
    const data = await chrome.storage.local.get([key]).catch(() => ({}));
    const saved = data[key];
    if (!saved || !saved.active) return;
    if (saved.origin !== location.origin || (Date.now() - (saved.updatedAt || 0)) > SESSION_TTL_MS) {
      await clearTabSession();
      return;
    }

    const cfg = await loadConfig();
    if (!cfg.looperEnabled) {
      await clearTabSession();
      return;
    }

    state.active = true;
    state.running = !!saved.running;
    state.paused = !!saved.paused;
    state.solvedCount = saved.solvedCount || 0;
    state.savedRect = saved.savedRect || null;
    state.submitSelector = saved.submitSelector || "";
    state.submitText = saved.submitText || "";
    state.nextSelector = saved.nextSelector || "";
    state.nextText = saved.nextText || "";
    state.lastSignature = saved.lastSignature || "";
    state.mode = saved.mode || cfg.looperMode;

    ensurePill();
    if (state.mode === "semi-auto") {
      attachSemiAutoWatcher();
      updatePill("⚡ Semi-Auto Ready", "Click Solve or press Next", cfg.looperMaxQuestions);
      if (!state.paused) {
        setTimeout(() => { if (state.active && !state.busy) runSingleStep({ advance: false }); }, 600);
      }
    } else if (!state.paused) {
      updatePill("🔁 Resuming loop...", `Solved: ${state.solvedCount}`, cfg.looperMaxQuestions);
      setTimeout(() => { if (state.active && !state.paused) runHandsFreeLoop(); }, 800);
    } else {
      updatePill("⏸ Paused", `Solved: ${state.solvedCount}`, cfg.looperMaxQuestions);
    }
  }

  window.addEventListener("hs-toggle-looper", () => toggleLooper());

  if (typeof chrome !== "undefined" && chrome.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (msg && msg.action === "toggleLooper") {
        toggleLooper();
        sendResponse({ ok: true });
      }
    });
  }

  if (typeof chrome !== "undefined" && chrome.storage?.onChanged) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local" || !state.active) return;
      const themeKeys = [
        "looperStealthMode", "looperThemeMode", "looperCustomTheme",
        "answerThemeMode", "answerCustomTheme", "answerStealthMode", "themeMode", "customTheme", "splitAnswerTheme"
      ];
      if (themeKeys.some(k => changes[k] !== undefined)) {
        loadConfig().then(applyPillTheme).catch(() => {});
      }
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", resumeSessionIfAny);
  } else {
    resumeSessionIfAny();
  }
})();
