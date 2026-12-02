const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

test("popup has no usage/name UI, options has dedicated Leaderboard tab with all stats, and background always tracks counts", () => {
  const manifest = JSON.parse(fs.readFileSync("manifest.json", "utf8"));
  const popupHtml = fs.readFileSync("popup.html", "utf8");
  const popupJs = fs.readFileSync("popup.js", "utf8");
  const optionsHtml = fs.readFileSync("options.html", "utf8");
  const content = fs.readFileSync("content.js", "utf8");
  const looper = fs.readFileSync("looper.js", "utf8");
  const background = fs.readFileSync("background.js", "utf8");

  assert.equal(manifest.version, "1.8.0");
  assert.ok(manifest.permissions.includes("alarms"));

  // Mini panel must NOT contain usage toggle, prompt card, or display name box
  assert.doesNotMatch(popupHtml, /id="usageConsentCb"/);
  assert.doesNotMatch(popupHtml, /id="usagePromptCard"/);
  assert.doesNotMatch(popupHtml, /id="promptDisplayNameInput"/);
  assert.doesNotMatch(popupHtml, /id="usageDisplayNameInput"/);
  assert.doesNotMatch(popupHtml, /id="usageNameRow"/);
  assert.doesNotMatch(popupJs, /setUsageConsent|setUsageDisplayName/);

  // Options must have dedicated Leaderboard tab without consent toggle
  assert.doesNotMatch(optionsHtml, /id="optUsageConsentToggle"/);
  assert.match(optionsHtml, /data-tab="tab-leaderboard"/);
  assert.match(optionsHtml, /id="tab-leaderboard"/);
  assert.match(optionsHtml, /id="optUsageDisplayNameInput"/);
  assert.match(optionsHtml, /id="optSaveUsageNameBtn"/);
  assert.match(optionsHtml, /id="optClearUsageNameBtn"/);
  assert.match(optionsHtml, /id="optSyncUsageNowBtn"/);
  assert.match(optionsHtml, /id="optAllStatsCard"/);
  assert.match(optionsHtml, /id="optMyWindowsGrid"/);
  assert.match(optionsHtml, /id="optLiveLeaderboardSection"/);
  assert.doesNotMatch(optionsHtml, /id="optRefreshLeaderboardBtn"/);
  assert.match(optionsHtml, /Updates daily at 4:00 AM UTC/);
  assert.match(optionsHtml, /id="headerVersionText">v1\.8<\/span>/);
  assert.match(optionsHtml, /data-tab="tab-looper"[\s\S]*?tab-beta-badge">Beta</);
  assert.match(optionsHtml, /No-cheating-only-on-Browser#snip-leaderboard/);

  assert.match(content, /action: "recordUsage"/);
  assert.match(content, /4:00 AM UTC Daily Clubbed Usage Sync/);
  assert.match(looper, /action: "recordUsage",\s*source: "looper"/);

  assert.match(background, /importScripts\("usage-config\.js", "usage\.js"\)/);
  assert.match(background, /msg\.action === "recordUsage"/);
  assert.doesNotMatch(background, /msg\.action === "setUsageConsent"/);
  assert.match(background, /msg\.action === "setUsageDisplayName"/);
  assert.match(background, /msg\.action === "getUsageSummary"/);
  assert.match(background, /msg\.action === "syncUsageNow"/);
  assert.match(background, /msg\.action === "getUsageLeaderboard"/);
  assert.match(background, /hs-usage-daily-sync/);

  const readme = fs.readFileSync("README.md", "utf8");
  assert.match(readme, /<a id="snip-leaderboard"><\/a>/);
});

const vm = require("node:vm");

function makePopupHarness({ sendMessageImpl, initialStorage = {} } = {}) {
  const store = { ...initialStorage };
  const elements = new Map();
  const makeEl = (id) => ({
    id,
    value: "",
    checked: false,
    disabled: false,
    textContent: "",
    innerText: "",
    innerHTML: "",
    style: {},
    listeners: {},
    addEventListener(ev, fn) {
      (this.listeners[ev] ||= []).push(fn);
    },
    trigger(ev, eventObj = {}) {
      for (const fn of this.listeners[ev] || []) {
        fn({ target: this, ...eventObj });
      }
    }
  });
  const getEl = (id) => {
    if (!elements.has(id)) elements.set(id, makeEl(id));
    return elements.get(id);
  };

  const sentMessages = [];
  const docListeners = {};
  let closedCount = 0;
  const ctx = {
    document: {
      documentElement: { style: { setProperty() {} } },
      activeElement: null,
      getElementById: getEl,
      addEventListener(ev, fn) { (docListeners[ev] ||= []).push(fn); }
    },
    window: {
      close() { closedCount++; },
      open() {}
    },
    chrome: {
      runtime: {
        lastError: null,
        openOptionsPage() {},
        sendMessage(msg, cb) {
          sentMessages.push(msg);
          const res = sendMessageImpl ? sendMessageImpl(msg) : { ok: true };
          if (typeof cb === "function") cb(res);
        }
      },
      tabs: {
        query(_q, cb) { cb([{ id: 42 }]); },
        create() {}
      },
      storage: {
        local: {
          get(keys, cb) {
            const out = {};
            const list = Array.isArray(keys) ? keys : Object.keys(store);
            for (const k of list) if (k in store) out[k] = store[k];
            if (typeof cb === "function") cb(out);
            return Promise.resolve(out);
          },
          set(obj, cb) {
            Object.assign(store, obj);
            if (typeof cb === "function") cb();
            return Promise.resolve();
          }
        },
        onChanged: { addListener() {} }
      }
    },
    alert() {},
    setTimeout: () => 1,
    clearTimeout() {},
    console
  };

  vm.runInNewContext(fs.readFileSync("popup.js", "utf8"), ctx);
  return { ctx, store, elements, getEl, sentMessages, docListeners, getClosedCount: () => closedCount };
}

test("popup.js delegates snip action and closes star modal safely on Escape without usage prompt", () => {
  const harness = makePopupHarness();

  harness.getEl("snipBtn").trigger("click");
  assert.ok(
    harness.sentMessages.some((m) => m.action === "triggerTabAction" && m.tabAction === "startSnip" && m.tabId === 42),
    "popup snipBtn must delegate script injection through background triggerTabAction"
  );
  assert.ok(harness.getClosedCount() >= 1);

  let focusLog = [];
  harness.getEl("popupCancelStarBtn").focus = () => focusLog.push("cancel");
  harness.getEl("popupStarRepoBtn").focus = () => focusLog.push("opener");
  harness.getEl("popupStarRepoBtn").trigger("click");
  assert.equal(harness.getEl("popupStarModal").style.display, "flex");
  for (const fn of harness.docListeners.keydown || []) {
    fn({ key: "Escape", preventDefault() {} });
  }
  assert.equal(harness.getEl("popupStarModal").style.display, "none");
  assert.deepStrictEqual(focusLog, ["cancel", "opener"], "popup star modal must focus cancel on open and restore opener focus on Escape");
});

test("options.js renderOptionsLiveLeaderboard escapes player names, highlights self rank, and populates all stats", () => {
  const optionsSrc = fs.readFileSync("options.js", "utf8");
  const snippet = optionsSrc.slice(
    optionsSrc.indexOf("let cachedLeaderboardPayload"),
    optionsSrc.indexOf("function loadOptionsLiveLeaderboard")
  );

  const makeNode = (tagName = "", initialClassName = "") => ({
    tagName,
    className: initialClassName,
    textContent: "",
    style: {},
    children: [],
    replaceChildren(...nodes) { this.children = [...nodes]; },
    appendChild(node) { this.children.push(node); return node; }
  });
  const nodes = {
    optLiveLeaderboardBody: makeNode("div", "opt-lb-empty opt-lb-scroll"),
    optMyRankBadge: makeNode("span"),
    optStatCommunityRequests: makeNode("span"),
    optStatCommunityUsers: makeNode("span"),
    optStatVisibility: makeNode("span"),
    optStatVisibilityHint: makeNode("span"),
    "optWindowRank-last24h": makeNode("span"),
    "optWindowTotal-last24h": makeNode("span"),
    "optWindowSplit-last24h": makeNode("span"),
    "optWindowRank-lifetime": makeNode("span"),
    "optWindowTotal-lifetime": makeNode("span"),
    "optWindowSplit-lifetime": makeNode("span")
  };
  const ctx = {
    document: {
      getElementById: (id) => nodes[id] || null,
      createElement: (tag) => makeNode(tag)
    }
  };
  vm.runInNewContext(snippet, ctx);

  ctx.renderOptionsLiveLeaderboard({
    ok: true,
    totalUsers: 42,
    totalRequests: 1234,
    leaderboard: {
      last24h: [
        { rank: 1, name: "<img onerror=alert(1)>", snips: 12, manualSnips: 10, looperSnips: 2 },
        { rank: 2, name: "Yash", snips: 5, manualSnips: 4, looperSnips: 1 }
      ]
    },
    me: {
      name: "Yash",
      hidden: false,
      last24h: { rank: 2, snips: 5, manualSnips: 4, looperSnips: 1 },
      lifetime: { rank: 3, snips: 99, manualSnips: 70, looperSnips: 29 }
    }
  });

  const bodyEl = nodes.optLiveLeaderboardBody;
  assert.equal(nodes.optMyRankBadge.textContent, "Your Rank: #2 (5 snips)");
  assert.equal(nodes.optStatCommunityRequests.textContent, "1,234");
  assert.equal(nodes.optStatCommunityUsers.textContent, "42 tracked users");
  assert.equal(nodes.optStatVisibility.textContent, "Yash");
  assert.equal(nodes.optStatVisibilityHint.textContent, "Lifetime rank #3");
  assert.equal(nodes["optWindowRank-last24h"].textContent, "#2");
  assert.equal(nodes["optWindowTotal-lifetime"].textContent, "99");
  assert.equal(nodes["optWindowSplit-lifetime"].textContent, "70 manual • 29 looper");
  assert.match(bodyEl.className, /\bopt-lb-scroll\b/, "leaderboard container must retain horizontal scroll class when table renders");
  assert.equal(/\bopt-lb-empty\b/.test(bodyEl.className), false);
  const table = bodyEl.children[0];
  const tbody = table.children[1];
  assert.equal(tbody.children.length, 2);
  assert.equal(tbody.children[0].children[1].textContent, "<img onerror=alert(1)>");
  assert.equal(tbody.children[0].children[1].children.length, 0, "unsafe name must stay textContent, not parsed child elements");
  assert.equal(tbody.children[1].className, "opt-lb-me");
  assert.equal(tbody.children[1].children[1].textContent, "Yash (You)");
});

test("options.js Leaderboard stats UI and identity controls handle offline queues and clearing without stale state", () => {
  const optionsSrc = fs.readFileSync("options.js", "utf8");
  const snippet = optionsSrc.slice(
    optionsSrc.indexOf("function getOptionsPendingBreakdown"),
    optionsSrc.indexOf("\ninitOptionsUsageControls();")
  );

  const makeEl = (id) => ({
    id,
    value: "",
    disabled: false,
    textContent: "",
    className: "",
    dataset: {},
    style: {},
    attrs: {},
    listeners: {},
    classList: { add() {}, remove() {}, contains: () => false },
    setAttribute(k, v) { this.attrs[k] = v; },
    addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); },
    trigger(ev) { for (const fn of this.listeners[ev] || []) fn({ target: this }); },
    replaceChildren() {},
    appendChild() {}
  });
  const els = new Map();
  const getEl = (id) => {
    if (!els.has(id)) els.set(id, makeEl(id));
    return els.get(id);
  };

  let nextNameResponse = { ok: true, displayName: "Yash", synced: true };
  let nextLbResponse = {
    ok: true,
    totalUsers: 5,
    totalRequests: 25,
    leaderboard: { last24h: [] },
    me: { name: "Yash", hidden: false, last24h: { rank: 1, snips: 4 }, lifetime: { rank: 2, snips: 10 } }
  };

  const ctx = {
    document: {
      activeElement: null,
      getElementById: getEl,
      querySelectorAll: () => [],
      createElement: (tag) => makeEl(tag)
    },
    chrome: {
      runtime: {
        lastError: null,
        sendMessage(msg, cb) {
          if (msg.action === "setUsageDisplayName") return cb?.(nextNameResponse);
          if (msg.action === "getUsageLeaderboard") return cb?.(nextLbResponse);
          if (msg.action === "getUsageSummary") {
            return cb?.({
              ok: true,
              configured: true,
              usageDisplayName: getEl("optUsageDisplayNameInput").value,
              todayStats: { snips: 3, looper: 2 },
              pendingByDay: { "2026-12-02": { snips: 3, looper: 2 }, "2026-12-01": { snips: 1, looper: 0 } },
              usageNameDirty: !nextNameResponse.synced
            });
          }
          cb?.({ ok: true });
        }
      },
      storage: { local: { get() {} }, onChanged: { addListener() {} } }
    },
    wireTablistArrowKeys() {},
    Date
  };
  vm.runInNewContext(snippet, ctx);
  ctx.initOptionsUsageControls();

  // Render local stats + online leaderboard first
  ctx.renderOptionsUsageUI({
    usageDisplayName: "Yash",
    todayStats: { snips: 3, looper: 2 },
    pendingByDay: { "2026-12-02": { snips: 3, looper: 2 }, "2026-12-01": { snips: 1, looper: 0 } }
  });
  assert.equal(getEl("optStatTodayTotal").textContent, "5");
  assert.equal(getEl("optStatTodaySplit").textContent, "3 manual • 2 looper");
  assert.equal(getEl("optStatPendingTotal").textContent, "6");
  assert.equal(getEl("optStatPendingDetail").textContent, "4 manual • 2 looper queued");
  assert.equal(getEl("optUsageVisibilityBadge").textContent, "Named: Yash");

  ctx.loadOptionsLiveLeaderboard();
  assert.equal(getEl("optStatVisibility").textContent, "Yash");

  // Switching to Stay Anonymous while server fails must NOT freeze Public Identity on old "Yash" name
  nextNameResponse = { ok: true, displayName: "", synced: false };
  nextLbResponse = { ok: false, configured: true, error: "Network down" };
  getEl("optClearUsageNameBtn").trigger("click");
  assert.match(getEl("optUsageNameStatus").textContent, /locally.*next sync/i);
  assert.equal(getEl("optUsageVisibilityBadge").textContent, "Anonymous");
  assert.equal(getEl("optStatVisibility").textContent, "Anonymous");

  // Saving a name offline must clearly report local queue instead of pretending server accepted it
  nextNameResponse = { ok: true, displayName: "OfflineUser", synced: false };
  getEl("optUsageDisplayNameInput").value = "OfflineUser";
  getEl("optSaveUsageNameBtn").trigger("click");
  assert.match(getEl("optUsageNameStatus").textContent, /locally.*verify uniqueness/i);
  assert.equal(getEl("optStatVisibility").textContent, "OfflineUser");
  assert.match(getEl("optStatVisibilityHint").textContent, /server offline/i);

  // Sync Now failing with synced=false must show error status instead of claiming stats synced
  ctx.chrome.runtime.sendMessage = (msg, cb) => {
    if (msg.action === "syncUsageNow") {
      return cb?.({
        ok: true,
        configured: true,
        synced: false,
        usageDisplayName: "OfflineUser",
        todayStats: { snips: 1, looper: 0 },
        pendingByDay: { "2026-12-02": { snips: 1, looper: 0 } }
      });
    }
    if (msg.action === "getUsageLeaderboard") return cb?.(nextLbResponse);
    cb?.({ ok: true });
  };
  getEl("optSyncUsageNowBtn").trigger("click");
  assert.match(getEl("optUsageNameStatus").textContent, /Sync failed/i);

  // Stale day in raw usageTodayStats renders 0, and cleared conflict resets red conflict banner
  ctx.renderOptionsUsageUI({
    usageDisplayName: "",
    usageTodayStats: { day: "2000-01-01", snips: 42, looper: 7 },
    pendingByDay: {},
    usageNameConflict: "TakenName"
  });
  assert.equal(getEl("optStatTodayTotal").textContent, "0");
  assert.equal(getEl("optUsageTodayCount").textContent, "Today (since 4 AM UTC): 0 snips");
  assert.match(getEl("optUsageNameStatus").textContent, /TakenName/);

  ctx.renderOptionsUsageUI({
    usageDisplayName: "",
    usageTodayStats: { day: "2000-01-01", snips: 0, looper: 0 },
    pendingByDay: {},
    usageNameConflict: ""
  });
  assert.doesNotMatch(getEl("optUsageNameStatus").textContent, /TakenName/);
});

test("options.js boots cleanly onto #leaderboard without TDZ ReferenceError or duplicate requests", () => {
  const optionsSrc = fs.readFileSync("options.js", "utf8");
  const slice = optionsSrc.slice(optionsSrc.indexOf("function wireTablistArrowKeys"));
  const sentActions = [];
  const makeNode = (id = "") => ({
    id,
    value: "",
    disabled: false,
    textContent: "",
    className: "",
    dataset: id === "tab-leaderboard" ? { tab: id } : {},
    style: {},
    attrs: {},
    listeners: {},
    classList: {
      add(c) { if (id === "tab-leaderboard" && c === "active") this._active = true; },
      remove(c) { if (c === "active") this._active = false; },
      contains(c) { return c === "active" && Boolean(this._active); }
    },
    setAttribute(k, v) { this.attrs[k] = v; },
    addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); },
    replaceChildren() {},
    appendChild() {},
    focus() {}
  });
  const nodes = new Map([
    ["tab-leaderboard", makeNode("tab-leaderboard")],
    ["optLiveLeaderboardBody", makeNode("optLiveLeaderboardBody")],
    ["optSaveUsageNameBtn", makeNode("optSaveUsageNameBtn")],
    ["optUsageDisplayNameInput", makeNode("optUsageDisplayNameInput")],
    ["optUsageNameStatus", makeNode("optUsageNameStatus")]
  ]);
  const getNode = (id) => {
    if (!nodes.has(id)) nodes.set(id, makeNode(id));
    return nodes.get(id);
  };
  const ctx = {
    window: { location: { hash: "#leaderboard" } },
    sessionStorage: { getItem: () => null, setItem() {} },
    history: { replaceState() {} },
    document: {
      activeElement: null,
      getElementById: getNode,
      querySelector: (sel) => sel.includes("tab-leaderboard") ? getNode("tab-leaderboard") : null,
      querySelectorAll: () => [],
      createElement: (tag) => makeNode(tag),
      addEventListener() {}
    },
    chrome: {
      runtime: {
        lastError: null,
        sendMessage(msg, cb) {
          sentActions.push(msg.action);
          if (msg.action === "getUsageLeaderboard") {
            return cb?.({ ok: true, totalUsers: 1, totalRequests: 1, leaderboard: { last24h: [] }, me: null });
          }
          if (msg.action === "setUsageDisplayName") {
            return cb?.({ ok: true, displayName: "Yash", synced: true });
          }
          cb?.({ ok: true });
        }
      },
      storage: { local: { get() {}, set() {} }, onChanged: { addListener() {} } },
      tabs: { create() {} }
    },
    Date
  };

  vm.runInNewContext(slice, ctx);
  assert.equal(sentActions.filter(a => a === "getUsageLeaderboard").length, 1, "must fetch leaderboard once on #leaderboard boot");

  // Save unsanitized input -> confirmation must use sanitized savedName returned by server
  getNode("optUsageDisplayNameInput").value = "Yash!!!";
  getNode("optSaveUsageNameBtn").listeners.click[0]();
  assert.match(getNode("optUsageNameStatus").textContent, /Display name saved as "Yash"\./);
});

test("popup.js waits for storage commit before triggering Looper on fast click", async () => {
  const order = [];
  const asyncHarness = makePopupHarness();
  asyncHarness.ctx.chrome.storage.local.set = (obj, cb) => {
    order.push("set:start");
    Object.assign(asyncHarness.store, obj);
    setTimeout(() => {
      order.push("set:done");
      if (typeof cb === "function") cb();
    }, 0);
  };
  asyncHarness.ctx.setTimeout = setTimeout;
  const origSend = asyncHarness.ctx.chrome.runtime.sendMessage;
  asyncHarness.ctx.chrome.runtime.sendMessage = (msg, cb) => {
    if (msg.action === "triggerTabAction") order.push("send:" + msg.tabAction);
    origSend(msg, cb);
  };
  asyncHarness.getEl("subjectSelect").value = "dsa";
  asyncHarness.getEl("looperBtn").trigger("click");
  assert.deepEqual(order, ["set:start"], "must wait for storage.local.set callback before triggering tab action");
  await new Promise((r) => setTimeout(r, 15));
  assert.deepEqual(order, ["set:start", "set:done", "send:toggleLooper"]);
});
