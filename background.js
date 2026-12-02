importScripts("updater.js");
importScripts("usage-config.js", "usage.js");
try {
  importScripts("keys.local.js");
} catch (e) {}

const DEFAULT_GROQ_KEYS = typeof LOCAL_GROQ_KEYS !== "undefined" ? LOCAL_GROQ_KEYS : "";

function initDefaultKeys() {
  chrome.storage.local.get(["keys", "configVersion"], (data) => {
    const keys = data.keys || {};
    const defaultList = DEFAULT_GROQ_KEYS.split(/[\n,]+/).map(k => k.trim()).filter(Boolean);
    if (!keys.Groq && defaultList.length) {
      keys.Groq = DEFAULT_GROQ_KEYS;
      chrome.storage.local.set({ keys, configVersion: 2 });
    }
  });
}

chrome.runtime.onInstalled.addListener((details) => {
  initDefaultKeys();
  scheduleDailyUsageAlarm().catch(() => {});
  if (details && details.reason === "update") {
    // Clear update badge on successful upgrade
    if (chrome.action && chrome.action.setBadgeText) {
      chrome.action.setBadgeText({ text: "" });
    }
    // Flag to show v1.8.0 notification toast on next active page
    chrome.storage.local.set({ hs_just_updated: "1.8.0", hs_rate_limited_keys: {} });
  }
  // Check for updates on extension installation or refresh
  checkForExtensionUpdates().catch(() => {});
});

const LOOPER_TAB_STATE_PREFIX = "hs_looper_tab_state_";
const LOOPER_TAB_STATE_TTL_MS = 10 * 60 * 1000;

async function pruneStaleLooperTabStates() {
  const all = await chrome.storage.local.get(null);
  const now = Date.now();
  const staleKeys = Object.entries(all || {})
    .filter(([key, val]) => {
      if (!key.startsWith(LOOPER_TAB_STATE_PREFIX)) return false;
      if (!val || !val.active) return true;
      return !val.updatedAt || (now - val.updatedAt > LOOPER_TAB_STATE_TTL_MS);
    })
    .map(([key]) => key);
  if (staleKeys.length > 0) {
    await chrome.storage.local.remove(staleKeys);
  }
}

chrome.runtime.onStartup.addListener(() => {
  initDefaultKeys();
  scheduleDailyUsageAlarm().catch(() => {});
  pruneStaleLooperTabStates().catch(() => {});
  flushUsageEvents().catch(() => {});
  checkForExtensionUpdates().catch(() => {});
});

if (typeof chrome !== "undefined" && chrome.tabs && chrome.tabs.onRemoved) {
  chrome.tabs.onRemoved.addListener((tabId) => {
    Promise.resolve(chrome.storage.local.remove([`${LOOPER_TAB_STATE_PREFIX}${tabId}`])).catch(() => {});
  });
}

if (typeof chrome !== "undefined" && chrome.alarms && chrome.alarms.onAlarm) {
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm && alarm.name === "hs-usage-daily-sync") {
      flushUsageEvents({ force: true }).catch(() => {});
    }
  });
}

if (typeof chrome !== "undefined" && chrome.alarms && chrome.alarms.get) {
  chrome.alarms.get("hs-usage-daily-sync", (existing) => {
    if (!existing) scheduleDailyUsageAlarm().catch(() => {});
  });
}

let keyIndexQueue = Promise.resolve();
function reserveGroqKeyIndex(total) {
  if (!Number.isInteger(total) || total < 1) {
    return Promise.reject(new Error("Invalid Groq key count"));
  }
  const result = keyIndexQueue.then(async () => {
    const stored = await chrome.storage.local.get(["providerKeyIndices"]);
    const indices = stored.providerKeyIndices || {};
    const index = (indices.Groq || 0) % total;
    indices.Groq = (index + 1) % total;
    await chrome.storage.local.set({ providerKeyIndices: indices });
    return index;
  });
  keyIndexQueue = result.catch(() => {});
  return result;
}

const TAB_ACTIONS = {
  startSnip: { files: ["themes.js", "content.js"], fallbackEvent: "hs-start-snip" },
  toggleLooper: { files: ["themes.js", "content.js", "looper.js"], fallbackEvent: "hs-toggle-looper" }
};

function triggerTabAction(tabId, action, onDone) {
  const cfg = TAB_ACTIONS[action];
  if (!cfg || typeof tabId !== "number") {
    if (onDone) onDone(false);
    return;
  }
  let done = false;
  const finish = (ok) => {
    if (!done) {
      done = true;
      if (onDone) onDone(ok);
    }
  };
  const dispatchFallback = () => {
    chrome.scripting.executeScript({
      target: { tabId },
      func: (ev) => { window.dispatchEvent(new CustomEvent(ev)); },
      args: [cfg.fallbackEvent]
    }).catch(() => {});
  };

  chrome.tabs.sendMessage(tabId, { action }, (res) => {
    if (!chrome.runtime.lastError && res && res.ok) {
      finish(true);
      return;
    }

    chrome.scripting.executeScript({
      target: { tabId },
      func: () => ({
        t: !!window.__hsThemesLoaded,
        c: !!window.__hsContentLoaded,
        l: !!window.__hsLooperLoaded
      })
    }, (results) => {
      if (chrome.runtime.lastError || !results || !results[0]) {
        finish(false);
        return;
      }
      const loaded = results[0].result || {};
      const flagByFile = { "themes.js": loaded.t, "content.js": loaded.c, "looper.js": loaded.l };
      const missing = cfg.files.filter((f) => !flagByFile[f]);
      if (missing.length === 0) {
        dispatchFallback();
        finish(true);
        return;
      }
      chrome.scripting.executeScript({ target: { tabId }, files: missing }, () => {
        if (chrome.runtime.lastError) {
          finish(false);
          return;
        }
        chrome.tabs.sendMessage(tabId, { action }, (retryRes) => {
          if (chrome.runtime.lastError || !retryRes || !retryRes.ok) {
            dispatchFallback();
          }
          finish(true);
        });
      });
    });
  });
}

chrome.commands.onCommand.addListener((command) => {
  if (command === "activate-snip") {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (tabs && tabs[0]) {
        triggerTabAction(tabs[0].id, "startSnip");
      }
    });
  } else if (command === "close-overlay") {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (tabs && tabs[0]) {
        chrome.tabs.sendMessage(tabs[0].id, { action: "closeOverlayAndDot" }, (res) => {
          if (chrome.runtime.lastError || !res || !res.ok) {
            chrome.scripting.executeScript({
              target: { tabId: tabs[0].id },
              func: () => { window.dispatchEvent(new CustomEvent("hs-close-overlay-and-dot")); }
            }).catch(() => {});
          }
        });
      }
    });
  } else if (command === "toggle-looper") {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (tabs && tabs[0]) {
        triggerTabAction(tabs[0].id, "toggleLooper");
      }
    });
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.action === "getTabId") {
    sendResponse({ tabId: (sender && sender.tab && typeof sender.tab.id === "number") ? sender.tab.id : null });
    return true;
  }
  if (msg.action === "recordUsage") {
    recordUsage(msg.source || "snip").then(() => sendResponse({ ok: true })).catch(() => sendResponse({ ok: false }));
    return true;
  }
  if (msg.action === "setUsageDisplayName") {
    setUsageDisplayName(msg.displayName)
      .then((res) => sendResponse({ ok: true, displayName: res.displayName, synced: Boolean(res.synced) }))
      .catch(error => sendResponse({ error: error.message, taken: Boolean(error.taken) }));
    return true;
  }
  if (msg.action === "getUsageSummary") {
    getUsageSummary()
      .then((summary) => sendResponse({ ok: true, ...summary }))
      .catch(error => sendResponse({ error: error.message }));
    return true;
  }
  if (msg.action === "syncUsageNow") {
    syncUsageNow()
      .then((summary) => sendResponse({ ok: true, ...summary }))
      .catch(error => sendResponse({ error: error.message }));
    return true;
  }
  if (msg.action === "getUsageLeaderboard") {
    fetchUsageLeaderboard()
      .then((data) => sendResponse(data))
      .catch(error => sendResponse({ ok: false, error: error.message }));
    return true;
  }
  if (msg.action === "reserveGroqKeyIndex") {
    reserveGroqKeyIndex(msg.total)
      .then(index => sendResponse({ index }))
      .catch(error => sendResponse({ error: error.message }));
    return true;
  }
  if (msg.action === "triggerTabAction") {
    const tabAction = msg.tabAction;
    if (!TAB_ACTIONS[tabAction]) {
      sendResponse({ ok: false, error: "Unknown tab action" });
      return true;
    }
    const handleTab = (tabId) => {
      if (typeof tabId !== "number") {
        sendResponse({ ok: false });
        return;
      }
      triggerTabAction(tabId, tabAction, (ok) => sendResponse({ ok }));
    };
    if (typeof msg.tabId === "number") {
      handleTab(msg.tabId);
    } else {
      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        handleTab(tabs && tabs[0] ? tabs[0].id : null);
      });
    }
    return true;
  }
  if (msg.action === "captureScreen") {
    const winId = (sender && sender.tab && sender.tab.windowId) ? sender.tab.windowId : null;
    chrome.tabs.captureVisibleTab(winId, { format: "png" }, (dataUrl) => {
      if (chrome.runtime.lastError || !dataUrl) {
        sendResponse({ dataUrl: null });
        return;
      }
      sendResponse({ dataUrl });
    });
    return true;
  }
  if (msg.action === "checkForUpdates") {
    checkForExtensionUpdates({ force: !!msg.force })
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ error: err.message }));
    return true;
  }
});

// ── Stream AI calls through the Service Worker ─────
// Content scripts inherit the page's CORS/CSP, so a fetch() there is killed on
// restrictive sites. The service worker runs isolated and bypasses that, so
// content.js opens a "stream_api" port and we do the fetch + streaming here,
// pushing (ttft, delta, done, error) chunks back over the port.
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "stream_api") return;

  let ctrl = null;
  let disconnected = false;

  port.onDisconnect.addListener(() => {
    disconnected = true;
    if (ctrl) ctrl.abort(); // page closed / navigated away mid-stream
  });

  const send = (msg) => {
    if (disconnected) return;
    try { port.postMessage(msg); } catch (e) {}
  };

  port.onMessage.addListener((msg) => {
    if (!msg || msg.type !== "start") return;
    const { provider, url, headers, body, deadlineMs } = msg;

    ctrl = new AbortController();
    let timer = setTimeout(() => ctrl.abort(), deadlineMs);
    const t0 = performance.now();

    (async () => {
      try {
        const res = await fetch(url, {
          method: "POST",
          headers,
          signal: ctrl.signal,
          body: JSON.stringify({ temperature: 0, ...body, stream: true })
        });

        if (!res.ok) {
          const errJson = await res.json().catch(() => ({}));
          const apiMsg = errJson?.error?.message || "";
          let retryAfterMs = 0;
          const retryHeader = res.headers.get("retry-after");
          if (retryHeader) {
            const sec = Number(retryHeader);
            if (!Number.isNaN(sec) && sec > 0) {
              retryAfterMs = Math.round(sec * 1000);
            } else {
              const dt = Date.parse(retryHeader);
              if (!Number.isNaN(dt)) retryAfterMs = Math.max(0, dt - Date.now());
            }
          }
          if (!retryAfterMs && apiMsg) {
            const minSec = apiMsg.match(/try again in\s+(?:(\d+)m\s*)?([\d.]+)s/i);
            const msOnly = apiMsg.match(/try again in\s+([\d.]+)ms/i);
            if (minSec) {
              retryAfterMs = Math.round(((Number(minSec[1] || 0) * 60) + Number(minSec[2] || 0)) * 1000);
            } else if (msOnly) {
              retryAfterMs = Math.round(Number(msOnly[1] || 0));
            }
          }
          // Include the status code so 401 (bad key), 403 (blocked region/network),
          // and 429 (rate limit) are distinguishable in the overlay.
          send({
            type: "error",
            error: `HTTP ${res.status}${apiMsg ? ` — ${apiMsg}` : ""}`,
            status: res.status,
            retryAfterMs
          });
          return;
        }

        const reader = res.body.getReader();
        const dec = new TextDecoder();
        let buf = "";
        let text = "";
        let ttft = 0;
        let finishReason = "";

        let streamDone = false;
        while (!streamDone) {
          const { done, value } = await reader.read();
          if (done) break;

          buf += dec.decode(value, { stream: true });
          const lines = buf.split("\n");
          buf = lines.pop() || "";

          for (const line of lines) {
            const p = line.trim();
            if (!p.startsWith("data:")) continue;
            const d = p.slice(5).trim();
            if (d === "[DONE]") {
              streamDone = true;
              break;
            }

            try {
              const j = JSON.parse(d);
              const choice = j.choices?.[0];
              const delta = choice?.delta?.content || choice?.delta?.reasoning || choice?.delta?.reasoning_content || "";
              if (choice?.finish_reason) {
                finishReason = choice.finish_reason;
              }

              if (delta) {
                if (!ttft) {
                  ttft = performance.now() - t0;
                  clearTimeout(timer);
                  timer = setTimeout(() => ctrl.abort(), 180000); // 180s hard deadline after first token
                }
                text += delta;
                send({ type: "delta", text });
              }
            } catch (e) {}
          }
        }

        if (text.length === 0) {
          // Stream produced no tokens — typical when a network filter or proxy
          // returns a 200 block page, or the model name is wrong. Surface it as
          // a real error instead of a silent empty answer box.
          send({ type: "error", error: "API returned an empty response (network filter or bad model?)" });
          return;
        }

        send({
          type: "done",
          ok: true,
          text,
          ttft,
          truncated: finishReason === "length" || finishReason === "max_tokens",
          total: performance.now() - t0
        });
      } catch (e) {
        send({ type: "error", error: e.name === "AbortError" ? "Timeout" : e.message });
      } finally {
        clearTimeout(timer);
      }
    })();
  });
});
