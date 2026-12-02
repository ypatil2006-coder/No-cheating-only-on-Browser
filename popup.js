// Load and restore quick toggles
function loadSettings() {
  chrome.storage.local.get([
    "style", "subject", "autoSelect", "quickApproach", "looperEnabled"
  ], (data) => {
    const savedSubject = data.subject === "logical-reasoning" ? "aptitude-reasoning" : (data.subject || "auto");
    document.getElementById("subjectSelect").value = savedSubject;
    document.getElementById("styleSelect").value = data.style || "mcq";
    document.getElementById("autoSelectCb").checked = !!data.autoSelect;
    const approachEl = document.getElementById("approachSelect");
    if (approachEl) approachEl.value = data.quickApproach || "global";
    const looperBtn = document.getElementById("looperBtn");
    if (looperBtn) {
      looperBtn.style.display = (data.looperEnabled !== false) ? "flex" : "none";
    }
  });
}

// Auto-save changes immediately when toggles change
function saveQuickSettings(callback) {
  const subject = document.getElementById("subjectSelect").value;
  const style = document.getElementById("styleSelect").value;
  const autoSelect = document.getElementById("autoSelectCb").checked;
  const approachEl = document.getElementById("approachSelect");
  const quickApproach = approachEl ? approachEl.value : "global";
  const payload = { subject, style, autoSelect, quickApproach, api: "Groq" };
  let called = false;
  const done = () => {
    if (!called) {
      called = true;
      if (typeof callback === "function") callback();
    }
  };
  try {
    const res = chrome.storage.local.set(payload, done);
    if (chrome.storage.local.set.length < 2 && res && typeof res.then === "function") {
      res.then(done, done);
    } else if (chrome.storage.local.set.length < 2) {
      done();
    }
  } catch (e) {
    done();
  }
}

document.getElementById("subjectSelect").addEventListener("change", saveQuickSettings);
document.getElementById("approachSelect").addEventListener("change", saveQuickSettings);
document.getElementById("styleSelect").addEventListener("change", saveQuickSettings);
document.getElementById("autoSelectCb").addEventListener("change", saveQuickSettings);

function triggerPopupTabAction(tabAction) {
  let closed = false;
  const doClose = () => {
    if (!closed) {
      closed = true;
      try { window.close(); } catch (e) {}
    }
  };
  saveQuickSettings(() => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (!tabs || !tabs[0]) {
        doClose();
        return;
      }
      chrome.runtime.sendMessage({ action: "triggerTabAction", tabAction, tabId: tabs[0].id }, () => {
        void chrome.runtime.lastError;
        doClose();
      });
      // Fallback timeout to close popup if browser tab message lags
      setTimeout(doClose, 800);
    });
  });
}

// Start Snipping directly from popup
document.getElementById("snipBtn").addEventListener("click", () => {
  triggerPopupTabAction("startSnip");
});

// Toggle MCQ Looper directly from popup
const looperBtnEl = document.getElementById("looperBtn");
if (looperBtnEl) {
  looperBtnEl.addEventListener("click", () => {
    triggerPopupTabAction("toggleLooper");
  });
}

// Launch More Settings Tab
document.getElementById("openSettingsBtn").addEventListener("click", () => {
  if (chrome.runtime.openOptionsPage) {
    chrome.runtime.openOptionsPage();
  } else {
    chrome.tabs.create({ url: "options.html" });
  }
  window.close();
});

function applyActivePopupTheme(data) {
  const mode = data.tabThemeMode || (data.themeScope === "inpage-only" ? "default" : data.themeMode) || "default";
  const custom = data.tabCustomTheme || data.customTheme || "catppuccin-mocha";
  const badge = document.getElementById("popupThemeBadge");

  if (mode === "customized" && typeof HS_THEMES !== "undefined") {
    const theme = HS_THEMES[custom] || HS_THEMES["catppuccin-mocha"];
    if (typeof HS_applyThemeVariables === "function" && theme) {
      HS_applyThemeVariables(document.documentElement, theme);
    }
    if (badge && theme) {
      badge.innerText = `${theme.name.split(" ")[0]} ⚡`;
    }
  } else if (typeof HS_THEMES !== "undefined") {
    if (typeof HS_applyThemeVariables === "function") {
      HS_applyThemeVariables(document.documentElement, HS_THEMES["default"]);
    }
    if (badge) {
      badge.innerText = "Groq ⚡";
    }
  }
}

function loadTheme() {
  chrome.storage.local.get(["tabThemeMode", "tabCustomTheme", "themeMode", "customTheme", "themeScope"], (data) => {
    applyActivePopupTheme(data || {});
  });
}

chrome.storage.onChanged?.addListener((changes, area) => {
  if (area === "local") {
    chrome.storage.local.get([
      "tabThemeMode", "tabCustomTheme", "themeMode", "customTheme", "themeScope"
    ], (data) => {
      applyActivePopupTheme(data || {});
    });
  }
});

loadSettings();
loadTheme();

async function initPopupUpdateBanner() {
  const banner = document.getElementById("updateBanner");
  const verText = document.getElementById("updateVerText");
  const oneClickBtn = document.getElementById("oneClickUpdateBtn");
  const dismissBtn = document.getElementById("dismissUpdateBtn");
  const statusMsg = document.getElementById("popupUpdateStatus");

  if (!banner || !verText || !oneClickBtn || !dismissBtn) return;

  try {
    const data = await chrome.storage.local.get(["hs_update_available", "hs_dismissed_update"]);
    let update = data.hs_update_available;

    // If no cached update flag, run a quick check
    if (!update && typeof checkForExtensionUpdates === "function") {
      const res = await checkForExtensionUpdates().catch(() => null);
      if (res && res.hasUpdate) {
        update = res.release;
      }
    }

    if (update && update.version && update.version !== data.hs_dismissed_update) {
      verText.textContent = `v${update.version}`;
      banner.style.display = "flex";

      oneClickBtn.onclick = async () => {
        oneClickBtn.disabled = true;
        oneClickBtn.innerHTML = "<span>⏳ Saving Backup...</span>";
        try {
          if (typeof exportExtensionSettings === "function") {
            await exportExtensionSettings();
          }
          if (statusMsg) {
            statusMsg.textContent = "Backup download requested. Check Downloads before replacing extension files.";
            statusMsg.style.display = "block";
          }
          const downloadUrl = update.zipUrl || update.htmlUrl;
          if (chrome.tabs && chrome.tabs.create) {
            chrome.tabs.create({ url: downloadUrl });
          } else {
            window.open(downloadUrl, "_blank");
          }
          setTimeout(() => {
            oneClickBtn.innerHTML = "<span>Check Downloads for backup and update</span>";
          }, 1000);
        } catch (err) {
          oneClickBtn.disabled = false;
          oneClickBtn.innerHTML = "<span>📦 1-Click Update</span>";
          alert("Backup failed: " + err.message);
        }
      };

      dismissBtn.onclick = () => {
        banner.style.display = "none";
        chrome.storage.local.set({ hs_dismissed_update: update.version }).catch(() => {});
        if (chrome.action && chrome.action.setBadgeText) {
          chrome.action.setBadgeText({ text: "" }).catch(() => {});
        }
      };
    }
  } catch (e) {
    console.warn("[popup] Update check error:", e);
  }
}

initPopupUpdateBanner();

// ── GitHub Star Repo Consent Flow for Popup ──────────
function initPopupStarFlow() {
  const starBtn = document.getElementById("popupStarRepoBtn");
  const modal = document.getElementById("popupStarModal");
  const cancelBtn = document.getElementById("popupCancelStarBtn");
  const confirmBtn = document.getElementById("popupConfirmStarBtn");

  if (!starBtn || !modal) return;

  function refreshStarredStatus() {
    chrome.storage.local.get(["hasStarredRepo"], (data) => {
      if (data.hasStarredRepo) {
        starBtn.innerHTML = "<span>⭐ Starred on GitHub (Thanks!)</span>";
      }
    });
  }

  refreshStarredStatus();
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.hasStarredRepo) {
      refreshStarredStatus();
    }
  });

  function openModal() {
    modal.style.display = "flex";
    cancelBtn?.focus?.();
  }

  function closeModal() {
    modal.style.display = "none";
    starBtn?.focus?.();
  }

  starBtn.addEventListener("click", openModal);

  if (cancelBtn) {
    cancelBtn.addEventListener("click", closeModal);
  }

  modal.addEventListener("click", (e) => {
    if (e.target === modal) closeModal();
  });

  document.addEventListener?.("keydown", (e) => {
    if (modal.style.display !== "flex") return;
    if (e.key === "Escape") {
      e.preventDefault();
      closeModal();
      return;
    }
    if (e.key === "Tab" && cancelBtn && confirmBtn) {
      const active = document.activeElement;
      if (e.shiftKey && active !== cancelBtn) {
        e.preventDefault();
        cancelBtn.focus?.();
      } else if (!e.shiftKey && active === confirmBtn) {
        e.preventDefault();
        cancelBtn.focus?.();
      } else if (!e.shiftKey && active !== confirmBtn && active !== cancelBtn) {
        e.preventDefault();
        cancelBtn.focus?.();
      }
    }
  });

  if (confirmBtn) {
    confirmBtn.addEventListener("click", () => {
      modal.style.display = "none";
      chrome.storage.local.set({ pendingStarIntent: true, starRequestedAt: Date.now() }, () => {
        chrome.tabs.create({ url: "https://github.com/ypatil2006-coder/No-cheating-only-on-Browser#autostar=1" });
        window.close();
      });
    });
  }
}

initPopupStarFlow();

