const assert = require("assert");
const fs = require("fs");
const vm = require("vm");

function section(file, start, end, context) {
  const source = fs.readFileSync(file, "utf8");
  const code = source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
  assert(code, `Missing section in ${file}`);
  vm.runInNewContext(code, context);
}

async function run() {
  let stored = { keys: { Groq: "my-key" }, configVersion: 2 };
  const background = {
    chrome: { storage: { local: {
      get: (_keys, callback) => callback(stored),
      set: (value) => { stored = { ...stored, ...value }; }
    } } }
  };
  background.DEFAULT_GROQ_KEYS = "bundled-1,bundled-2";
  section("background.js", "function initDefaultKeys()", "chrome.runtime.onInstalled", background);
  background.initDefaultKeys();
  assert.strictEqual(stored.keys.Groq, "my-key", "startup must preserve user keys");

  const input = {
    tagName: "INPUT", type: "radio", checked: false,
    labels: [{ textContent: "B) Correct" }],
    scrollIntoView() { throw new Error("cannot scroll"); },
    click() { this.checked = true; },
    getAttribute() { return null; }
  };
  const content = {
    document: { querySelectorAll: (selector) => selector.startsWith("input") ? [input] : [] },
    Event: function () {}
  };
  section("content.js", "function extractOptionTargets", "// ── Answer overlay", content);
  assert.deepStrictEqual(Array.from(content.extractOptionTargets("Options B and C"), x => x.letter), ["B", "C"]);
  const selected = content.selectOptionOnPage("Option B");
  assert.strictEqual(selected.success, false, "a failed click is not a selection");
  const duplicate = { ...input, checked: false, scrollIntoView() {}, click() { this.checked = true; } };
  input.scrollIntoView = () => {};
  content.document.querySelectorAll = selector => selector.startsWith("input") ? [input, duplicate] : [];
  const ambiguous = content.selectOptionOnPage("Option B");
  assert.strictEqual(ambiguous.success, false, "repeated option labels must not select another question");
  assert.strictEqual(input.checked, false);
  assert.strictEqual(duplicate.checked, false);

  const updater = { chrome: { storage: { local: {
    get: async (keys) => Object.fromEntries(Object.entries({ dsaLanguage: "Rust", hsOverlayPos: { x: 10, y: 20 } }).filter(([key]) => keys.includes(key)))
  } }, runtime: { getManifest: () => ({ version: "1.6.2" }) } } };
  section("updater.js", "async function exportExtensionSettings", "// ── 1-Click Restore", updater);
  const backup = await updater.exportExtensionSettings();
  assert.strictEqual(backup.dsaLanguage, "Rust", "DSA preference must be backed up");
  assert.deepStrictEqual(JSON.parse(JSON.stringify(backup.hsOverlayPos)), { x: 10, y: 20 });

  const links = [];
  const clipboardContext = {
    chrome: updater.chrome,
    document: {
      body: { appendChild() {}, removeChild() {} },
      createElement: () => ({ click() { links.push("download"); } })
    },
    navigator: { clipboard: { writeText: async () => {} } },
    URL: { createObjectURL: () => "blob:test", revokeObjectURL() {} },
    Blob, setTimeout: () => 0
  };
  section("updater.js", "async function exportExtensionSettings", "// ── 1-Click Restore", clipboardContext);
  await clipboardContext.exportExtensionSettings({ download: false });
  assert.strictEqual(links.length, 0, "copy-only export must not download a file");
  clipboardContext.navigator.clipboard = undefined;
  await assert.rejects(clipboardContext.exportExtensionSettings({ download: false }), /Clipboard/);

  const releaseContext = {
    chrome: { runtime: { getManifest: () => ({ version: "1.6.2" }) } },
    fetch: async () => ({ ok: true, json: async () => ({
      tag_name: "v1.6.3", assets: [
        { browser_download_url: "https://example.test/checksum.txt" },
        { browser_download_url: "https://example.test/release.zip" }
      ]
    }) }), console
  };
  section("updater.js", "const GITHUB_REPO", "// Check for updates with local caching", releaseContext);
  const release = await releaseContext.fetchLatestReleaseInfo();
  assert.strictEqual(release.release.zipUrl, "https://example.test/release.zip");

  let rotation = {};
  const rotationContext = { chrome: { storage: { local: {
    get: async () => { await new Promise(resolve => setTimeout(resolve, 0)); return { providerKeyIndices: { ...rotation } }; },
    set: async value => { rotation = value.providerKeyIndices; }
  } } }, Promise };
  section("background.js", "let keyIndexQueue", "chrome.commands.onCommand", rotationContext);
  const allocated = await Promise.all([
    rotationContext.reserveGroqKeyIndex(2), rotationContext.reserveGroqKeyIndex(2)
  ]);
  assert.deepStrictEqual(Array.from(allocated), [0, 1], "concurrent tabs must get different rotation keys");

  let captureCalls = 0;
  let messageListener;
  const captureContext = { chrome: {
    runtime: { onMessage: { addListener(listener) { messageListener = listener; } }, lastError: { message: "capture blocked" } },
    tabs: { captureVisibleTab(_windowId, _options, callback) { captureCalls++; callback(null); } }
  } };
  section("background.js", "chrome.runtime.onMessage.addListener", "// ── Stream AI calls", captureContext);
  let captureResponse;
  messageListener({ action: "captureScreen" }, { tab: { windowId: 4 } }, response => { captureResponse = response; });
  assert.strictEqual(captureCalls, 1, "failed capture must not switch windows");
  assert.strictEqual(captureResponse.dataUrl, null);

  let starAttempts = 0;
  const starContext = {
    window: { location: { hostname: "github.com", pathname: "/ypatil2006-coder/homework-extension", hash: "#star" } },
    chrome: { storage: { local: { get: (_keys, callback) => callback({ pendingStarIntent: false }), remove() {} } } },
    runGitHubStarAction() { starAttempts++; }, Date, console
  };
  section("content.js", "function initGitHubAutoStarFlow", "function runGitHubStarAction", starContext);
  starContext.initGitHubAutoStarFlow();
  assert.strictEqual(starAttempts, 0, "a URL fragment alone must not initiate a star");

  let testKeysClick;
  let requestModel;
  const makeNode = (tag) => {
    const node = {
      tagName: tag,
      style: {},
      children: [],
      _text: "",
      innerHTML: "",
      appendChild(child) {
        this.children.push(child);
        return child;
      },
      get textContent() {
        return this._text + this.children.map(c => c.textContent).join("");
      },
      set textContent(val) {
        this._text = String(val);
        this.children = [];
      }
    };
    return node;
  };
  const keyTestButton = { addEventListener(_event, handler) { testKeysClick = handler; } };
  const resultBox = makeNode("div");
  const fields = {
    testKeysBtn: keyTestButton,
    apiKey: { value: "test-key\n<img src=x onerror=alert(1)>" },
    modelInput: { value: "custom-vision-model" },
    keyTestResults: resultBox
  };
  const optionsContext = {
    document: {
      getElementById: id => fields[id],
      createElement: tag => makeNode(tag),
      createTextNode: text => ({ textContent: String(text), children: [] })
    },
    fetch: async (url, options) => {
      if (options?.method === "POST") {
        requestModel = JSON.parse(options.body).model;
        if (options.headers?.Authorization === "Bearer <img src=x onerror=alert(1)>") {
          return { ok: false, status: 400, json: async () => ({ error: { message: "<svg onload=alert(2)>" } }) };
        }
        return { ok: true };
      }
      return { ok: true, json: async () => ({ data: [{ id: "custom-vision-model" }] }) };
    }
  };
  section("options.js", "// Test Groq API Keys", "// Shortcuts link", optionsContext);
  await testKeysClick();
  assert.strictEqual(requestModel, "custom-vision-model", "key test must use the configured model");
  assert.strictEqual(resultBox.innerHTML, "", "testKeysBtn must not write HTML via innerHTML");
  assert.strictEqual(resultBox.children.length, 2, "expected one status row per key");
  assert(resultBox.textContent.includes("<svg onload=alert(2)>"), "error message should render as safe text");
  assert.strictEqual(resultBox.children.some(r => r.children.some(c => c.tagName === "img" || c.tagName === "svg")), false, "no injected HTML nodes allowed");

  // Idempotent guards (#1): themes.js and content.js execute twice cleanly, looper acks only toggleLooper
  const themesSrc = fs.readFileSync("themes.js", "utf8");
  const contentSrc = fs.readFileSync("content.js", "utf8");
  const looperSrc = fs.readFileSync("looper.js", "utf8");
  const contentListeners = [];
  const winListeners = {};
  const sharedCtx = {
    window: {
      location: { hostname: "example.com", pathname: "/" },
      addEventListener(evt, fn) { (winListeners[evt] = winListeners[evt] || []).push(fn); }
    },
    document: {
      readyState: "complete",
      addEventListener() {},
      getElementById: () => null,
      querySelectorAll: () => []
    },
    chrome: {
      runtime: {
        id: "test-ext",
        onMessage: { addListener(fn) { contentListeners.push(fn); } }
      },
      storage: { local: { get: () => {}, set: () => Promise.resolve() }, onChanged: { addListener() {} } }
    },
    sessionStorage: { getItem: () => null, setItem() {} },
    console
  };
  vm.runInNewContext(themesSrc, sharedCtx);
  vm.runInNewContext(themesSrc, sharedCtx);
  assert.strictEqual(sharedCtx.window.__hsThemesLoaded, true, "themes.js must set window.__hsThemesLoaded");

  vm.runInNewContext(contentSrc, sharedCtx);
  vm.runInNewContext(contentSrc, sharedCtx);
  assert.strictEqual(sharedCtx.window.__hsContentLoaded, true, "content.js must set window.__hsContentLoaded");
  assert.strictEqual(contentListeners.length, 1, "re-executing content.js must not duplicate chrome.runtime.onMessage listeners");
  assert.strictEqual((winListeners["hs-start-snip"] || []).length, 1, "re-executing content.js must not duplicate window listeners");

  let toggleAck = null;
  contentListeners[0]({ action: "toggleLooper" }, {}, (resp) => { toggleAck = resp; });
  assert.strictEqual(toggleAck, null, "content.js must NOT ack toggleLooper");

  const looperListeners = [];
  const looperCtx = {
    window: { addEventListener() {}, location: { origin: "https://example.com" } },
    document: { readyState: "loading", addEventListener() {} },
    chrome: {
      runtime: { onMessage: { addListener(fn) { looperListeners.push(fn); } } },
      storage: { local: { get: async () => ({ looperEnabled: false }), set: async () => {}, remove: async () => {} } }
    },
    location: { origin: "https://example.com" },
    alert() {},
    setTimeout, clearTimeout, console
  };
  vm.runInNewContext(looperSrc, looperCtx);
  let looperAck = null;
  looperListeners[0]({ action: "toggleLooper" }, {}, (resp) => { looperAck = resp; });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(looperAck)), { ok: true }, "looper.js must ack toggleLooper with { ok: true }");

  // CSS cursor URL sanitization (#8) & makeDraggable dedupe (#6)
  const cursorCtx = {
    currentSnipCursor: "custom",
    currentCustomCursorUrl: 'javascript:alert(1)',
    CUSTOM_RETICLE_CURSOR: 'url("fallback"), crosshair'
  };
  section("content.js", "function getSnipCursorCss", "let currentSnipThemeMode", cursorCtx);
  assert.strictEqual(cursorCtx.getSnipCursorCss(), 'url("fallback"), crosshair', "javascript: cursor URL must be rejected");
  cursorCtx.currentCustomCursorUrl = 'https://cdn.example.com/a.png");background:red;//';
  assert.strictEqual(cursorCtx.getSnipCursorCss(), 'url("fallback"), crosshair', "quotes/parens in cursor URL must be rejected");
  cursorCtx.currentCustomCursorUrl = "https://cdn.example.com/cursor.png";
  assert.strictEqual(cursorCtx.getSnipCursorCss(), 'url("https://cdn.example.com/cursor.png"), crosshair');
  cursorCtx.currentCustomCursorUrl = "data:image/png;base64,AAAA";
  assert.strictEqual(cursorCtx.getSnipCursorCss(), 'url("data:image/png;base64,AAAA"), crosshair');

  const dragDocListeners = {};
  const dragWinListeners = {};
  const dragCtx = {
    document: {
      addEventListener(evt, fn) { (dragDocListeners[evt] ||= []).push(fn); },
      removeEventListener(evt, fn) { dragDocListeners[evt] = (dragDocListeners[evt] || []).filter(f => f !== fn); },
      body: { style: {} }
    },
    window: {
      innerWidth: 1000,
      innerHeight: 800,
      addEventListener(evt, fn) { (dragWinListeners[evt] ||= []).push(fn); },
      removeEventListener(evt, fn) { dragWinListeners[evt] = (dragWinListeners[evt] || []).filter(f => f !== fn); }
    },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    saveCurrentOverlayPosition() {},
    applyStealthPalette() {}
  };
  section("content.js", "function makeDraggable", "function applyDotOptics", dragCtx);
  const dragBox = {
    dataset: {},
    style: {},
    listenerCounts: {},
    handlers: {},
    getBoundingClientRect: () => ({ left: 10, top: 10, right: 360, bottom: 250, width: 350, height: 240 }),
    addEventListener(evt, fn) {
      this.listenerCounts[evt] = (this.listenerCounts[evt] || 0) + 1;
      this.handlers[evt] = fn;
    }
  };
  dragCtx.makeDraggable(dragBox);
  dragCtx.makeDraggable(dragBox);
  assert.strictEqual(dragBox.dataset.hsDraggable, "1");
  assert.strictEqual(dragBox.listenerCounts.pointerdown, 1, "makeDraggable must not stack pointerdown listeners");
  assert.strictEqual(dragBox.listenerCounts.pointermove, 1, "makeDraggable must not stack pointermove listeners");
  dragBox.handlers.pointerdown({
    pointerType: "touch", button: 0, clientX: 20, clientY: 16, pointerId: 1,
    target: { closest: () => null }, preventDefault() {}
  });
  assert.strictEqual(dragBox.style.willChange, "left, top");
  assert.strictEqual((dragDocListeners.pointercancel || []).length, 1);
  dragDocListeners.pointercancel[0]();
  assert.strictEqual(dragBox.style.willChange, "auto", "pointercancel must reset willChange and drag state");
  assert.strictEqual((dragWinListeners.blur || []).length, 0, "pointercancel must clean up window blur handler");

  // Multi-file copy closures (#16): no data-code/data-script HTML attributes, buttons copy via closure
  const copiedValues = [];
  const makeOverlayBtn = () => ({ style: {}, innerText: "", onclick: null, addEventListener() {} });
  const fileBtns = [makeOverlayBtn(), makeOverlayBtn()];
  const quickTermBtn = makeOverlayBtn();
  const copyTermBtn = makeOverlayBtn();
  const overlayBox = {
    id: "", style: {}, classList: { add() {}, remove() {} },
    querySelectorAll(sel) { return sel === ".hs-copy-single-file" ? fileBtns : []; },
    querySelector(sel) {
      if (sel === "#hs-copy-all-terminal-quick") return quickTermBtn;
      if (sel === "#hs-copy-terminal-btn") return copyTermBtn;
      return null;
    }
  };
  const overlayCtx = {
    currentDotMode: false, currentDotExpanded: false, currentAnswerStealthMode: false,
    currentAnswerDragBar: true, currentAnswerWidth: 350, currentAnswerBorderRadius: 14, currentAnswerFontSize: 13,
    currentAnswerAutoCopy: false, answerHistory: [], lastCroppedBase64: null,
    currentQuickSettings: { style: "detailed", subject: "auto", globalApproach: "normal", autoSelect: false, dsaLanguage: "Python", dsaOptimize: "Optimal", dsaFormat: "Function Solution" },
    activeAnswerConfig: { inpage: themesCtxFallback() },
    document: {
      createElement: () => overlayBox,
      getElementById: () => null,
      body: { appendChild() {} }
    },
    chrome: { storage: { local: { set: async () => {} } } },
    colorWithAlpha: sharedCtx.colorWithAlpha,
    getAnswerEffectiveInp: () => overlayCtx.activeAnswerConfig.inpage,
    getAnswerBoxBlurCss: () => "none",
    getAnswerBoxBg: (inp) => inp.overlayBg,
    getAnswerBoxBorderCss: () => "none",
    removeExistingOverlay() {}, saveCurrentOverlayPosition() {}, applyOverlayPosition() {}, makeDraggable() {},
    copyToClipboard: async (txt) => { copiedValues.push(txt); return true; },
    setTimeout: () => 0, clearTimeout() {}, sessionStorage: { getItem: () => null }
  };
  function themesCtxFallback() {
    return sharedCtx.HS_THEMES["default"].inpage;
  }
  const mfHelpers = ["stripThinkTags", "parseAnswer", "extractPureCode", "sanitizeCodeFormatting", "unwrapSingleFileAnswer", "parseMultiFiles", "generateTerminalScript", "getCleanAnswerOnly", "escapeHtml"];
  for (const fn of mfHelpers) {
    const start = contentSrc.indexOf(`function ${fn}(`);
    let open = contentSrc.indexOf("{", start), d = 1, idx = open + 1;
    while (idx < contentSrc.length && d > 0) {
      if (contentSrc[idx] === "{") d++;
      else if (contentSrc[idx] === "}") d--;
      idx++;
    }
    vm.runInNewContext(contentSrc.slice(start, idx), overlayCtx);
  }
  section("content.js", "function showAnswerOverlay", "function escapeHtml", overlayCtx);
  const sampleMulti = "### FILE: a.js\n```js\nconst a = 1;\n```\n### FILE: b.js\n```js\nconst b = 2;\n```";
  overlayCtx.showAnswerOverlay(sampleMulti, { style: "detailed" });
  assert(!/data-code=/i.test(overlayBox.innerHTML), "showAnswerOverlay must not embed data-code attributes");
  assert(!/data-script=/i.test(overlayBox.innerHTML), "showAnswerOverlay must not embed data-script attributes");
  await fileBtns[0].onclick({ stopPropagation() {} });
  await fileBtns[1].onclick({ stopPropagation() {} });
  await quickTermBtn.onclick({ stopPropagation() {} });
  await copyTermBtn.onclick({ stopPropagation() {} });
  assert.strictEqual(copiedValues[0], "const a = 1;");
  assert.strictEqual(copiedValues[1], "const b = 2;");
  assert(copiedValues[2].includes("a.js") && copiedValues[2].includes("b.js"));
  assert.strictEqual(copiedValues[3], copiedValues[2]);

  // ResizeObserver & roTimer cleanup on removeExistingOverlay (#6)
  let roCallback = null;
  let roDisconnects = 0;
  const clearedTimers = [];
  overlayBox.remove = () => {};
  overlayCtx.ResizeObserver = class {
    constructor(cb) { roCallback = cb; }
    observe() {}
    disconnect() { roDisconnects++; }
  };
  overlayCtx.setTimeout = () => 99;
  overlayCtx.clearTimeout = (id) => { if (id) clearedTimers.push(id); };
  overlayCtx.document.getElementById = (id) => (id === "hs-answer-overlay" ? overlayBox : null);
  section("content.js", "function removeExistingOverlay", "// ── GitHub Auto-Star", overlayCtx);
  overlayCtx.showAnswerOverlay("Final Answer: 42");
  assert(typeof overlayBox._hsDisconnectResize === "function", "showAnswerOverlay must attach _hsDisconnectResize");
  assert(typeof roCallback === "function", "ResizeObserver callback must be registered");
  roCallback([{ contentRect: { width: 420 } }]);
  overlayCtx.removeExistingOverlay();
  assert.strictEqual(roDisconnects, 1, "removeExistingOverlay must disconnect ResizeObserver");
  assert(clearedTimers.includes(99), "removeExistingOverlay must clear pending resize persistence timer");

  // Audit contrast, reduced-motion, font CSP, keyboard dot & theme controls
  const parseRgba = (c) => {
    c = c.trim();
    if (c.startsWith("#")) {
      let h = c.slice(1);
      if (h.length === 3) h = h.split("").map(x => x + x).join("");
      return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), 1];
    }
    const p = c.match(/rgba?\(([^)]+)\)/)[1].split(",").map(x => parseFloat(x.trim()));
    return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1];
  };
  const mixRgba = (fg, bg) => [fg[0] * fg[3] + bg[0] * (1 - fg[3]), fg[1] * fg[3] + bg[1] * (1 - fg[3]), fg[2] * fg[3] + bg[2] * (1 - fg[3]), 1];
  const lum = (rgb) => {
    const ch = rgb.slice(0, 3).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  };
  const ratio = (fg, bg) => { const l1 = lum(fg), l2 = lum(bg); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };

  for (const [id, theme] of Object.entries(sharedCtx.HS_THEMES)) {
    const applied = {};
    sharedCtx.HS_applyThemeVariables({ style: { setProperty(k, v) { applied[k] = v; } } }, theme);
    const cardBg = mixRgba(parseRgba(applied["--glass-surface"]), parseRgba(applied["--sand-bg-mid"]));
    const inputBg = mixRgba(parseRgba(applied["--input-bg"]), cardBg);
    assert(ratio(parseRgba(applied["--input-placeholder"]), inputBg) >= 4.5, `${id} --input-placeholder must be >= 4.5:1`);
    for (const token of ["--star-fg", "--badge-amber-fg", "--badge-slate-fg", "--badge-purple-fg", "--success", "--warning", "--danger"]) {
      assert(ratio(parseRgba(applied[token]), cardBg) >= 4.5, `${id} ${token} must be >= 4.5:1 on glass surface`);
    }
    const tabBg = mixRgba(parseRgba(applied["--tab-active-bg"]), cardBg);
    assert(ratio(parseRgba(applied["--tab-active-text"]), tabBg) >= 4.5, `${id} --tab-active-text must be >= 4.5:1 on --tab-active-bg`);
    const looperBtnBg = mixRgba(parseRgba(theme.inpage.buttonBg), mixRgba(parseRgba(theme.inpage.overlayBg), parseRgba(applied["--sand-bg-mid"])));
    assert(ratio(parseRgba(theme.inpage.buttonText), looperBtnBg) >= 4.5, `${id} inpage.buttonText must be >= 4.5:1 on inpage.buttonBg`);
  }

  const optionsHtml = fs.readFileSync("options.html", "utf8");
  const popupHtml = fs.readFileSync("popup.html", "utf8");
  const looperFile = fs.readFileSync("looper.js", "utf8");
  assert(!/fonts\.googleapis\.com/i.test(contentSrc) && !/fonts\.googleapis\.com/i.test(optionsHtml) && !/fonts\.googleapis\.com/i.test(popupHtml), "No remote Google Fonts imports/links");
  assert(/prefers-reduced-motion:\s*reduce/.test(optionsHtml) && /prefers-reduced-motion:\s*reduce/.test(popupHtml) && /prefers-reduced-motion:\s*reduce/.test(contentSrc) && /prefers-reduced-motion:\s*reduce/.test(looperFile), "All animated UI surfaces must respect prefers-reduced-motion");

  // Keyboard-accessible Floating Dot (#hs-dot-trigger)
  let expandedFromDot = 0;
  const dotAttrs = {};
  const dotListeners = {};
  const dotEl = {
    id: "", style: { setProperty(k, v) { this[k] = v; } }, classList: { add() {} },
    setAttribute(k, v) { dotAttrs[k] = v; },
    addEventListener(ev, fn) { (dotListeners[ev] ||= []).push(fn); },
    getBoundingClientRect: () => ({ left: 20, top: 20 })
  };
  const dotCtx = {
    currentDotMode: true, currentDotSize: 11, currentDotOpacity: 50, currentDotColor: "#1e293b", currentAnswerStealthMode: false,
    savedDotPos: null, savedOverlayPos: null, pendingAnswerPayload: null, lastAnswerPayload: null, isDotHidden: false,
    normalizeHexColor: sharedCtx.normalizeHexColor,
    window: { innerWidth: 1000, innerHeight: 800, addEventListener() {}, removeEventListener() {} },
    document: {
      head: { appendChild() {} },
      body: { appendChild() {} },
      getElementById: () => null,
      createElement: (tag) => tag === "style" ? { id: "", textContent: "" } : dotEl
    },
    saveCurrentOverlayPosition() {},
    expandAnswerFromDot() { expandedFromDot++; }
  };
  section("content.js", "function applyDotOptics", "function expandAnswerFromDot", dotCtx);
  dotCtx.showDotOverlay({ state: "ready", status: "Ready" });
  assert.strictEqual(dotAttrs.role, "button");
  assert.strictEqual(dotAttrs.tabindex, "0");
  assert(dotAttrs["aria-label"] && dotAttrs["aria-label"].length > 0);
  dotListeners.keydown[0]({ key: "Enter", preventDefault() {}, stopPropagation() {} });
  assert.strictEqual(expandedFromDot, 1, "Enter key on floating dot must expand answer overlay");

  // Options renderThemeGrid uses keyboard-accessible <button> with aria-pressed + wireTablistArrowKeys
  const optionsSrc = fs.readFileSync("options.js", "utf8");
  const optGrid = { innerHTML: "", children: [], appendChild(el) { this.children.push(el); } };
  const optUiCtx = {
    HS_THEMES: sharedCtx.HS_THEMES,
    document: {
      getElementById: () => optGrid,
      createElement: (tag) => ({ tagName: tag, type: "", className: "", dataset: {}, attrs: {}, listeners: {}, setAttribute(k, v) { this.attrs[k] = v; }, addEventListener(e, fn) { (this.listeners[e] ||= []).push(fn); } })
    }
  };
  vm.runInNewContext(optionsSrc.slice(optionsSrc.indexOf("function renderThemeGrid"), optionsSrc.indexOf("function renderAllThemeGrids")), optUiCtx);
  vm.runInNewContext(optionsSrc.slice(optionsSrc.indexOf("function wireTablistArrowKeys"), optionsSrc.indexOf("// ── Tab Navigation Controller")), optUiCtx);
  optUiCtx.renderThemeGrid("snipThemeGrid", "nord", () => {});
  assert.strictEqual(optGrid.children[0].tagName, "button");
  assert.strictEqual(optGrid.children[0].type, "button");
  const nordBtn = optGrid.children.find(b => b.dataset.themeId === "nord");
  assert.strictEqual(nordBtn.attrs["aria-pressed"], "true");

  const tabMock = [0, 1, 2].map(() => ({ focused: 0, listeners: {}, focus() { this.focused++; }, addEventListener(e, fn) { (this.listeners[e] ||= []).push(fn); } }));
  const activated = [];
  optUiCtx.wireTablistArrowKeys(tabMock, (t) => activated.push(tabMock.indexOf(t)));
  tabMock[0].listeners.keydown[0]({ key: "ArrowRight", preventDefault() {} });
  tabMock[2].listeners.keydown[0]({ key: "Home", preventDefault() {} });
  assert.deepStrictEqual(activated, [1, 0]);

  // Resize corner exclusion in makeDraggable, DSA select focus/labels, Options tokens & Updater dismissed badge
  const resizeBox = {
    dataset: {},
    style: { resize: "horizontal", cursor: "" },
    handlers: {},
    getBoundingClientRect: () => ({ left: 10, top: 10, right: 360, bottom: 250, width: 350, height: 240 }),
    addEventListener(evt, fn) { this.handlers[evt] = fn; }
  };
  dragCtx.makeDraggable(resizeBox);
  resizeBox.handlers.pointermove({ clientX: 352, clientY: 242, target: { closest: () => null } });
  assert.strictEqual(resizeBox.style.cursor, "ew-resize", "bottom-right corner of resizable overlay must keep resize cursor");
  resizeBox.handlers.pointerdown({
    pointerType: "mouse", button: 0, clientX: 352, clientY: 242, pointerId: 2,
    target: { closest: () => null }, preventDefault() { throw new Error("resize corner must not call preventDefault"); }
  });
  assert.notStrictEqual(resizeBox.style.willChange, "left, top", "bottom-right resize corner must not start dragging");

  assert(!contentSrc.includes("hs-btn-back-solution"), "dead #hs-btn-back-solution query must be removed");
  assert(!fs.readFileSync("background.js", "utf8").includes("clearUpdateBadge"), "dead clearUpdateBadge handler must be removed");
  assert(contentSrc.includes("function initQuickSettingsPanel"), "Quick Settings panel should be extracted out of showAnswerOverlay");
  assert(overlayBox.innerHTML.includes("id=\"hs-popup-header\"") && /id="hs-popup-header"[^>]*touch-action:\s*none/.test(overlayBox.innerHTML), "#hs-popup-header must disable touch scroll interference");
  assert(!optionsSrc.includes("--card-bg"), "options.js must not reference undefined --card-bg variable");
  assert(!/style\.color\s*=\s*"#(?:267344|1d6638|b45309|b91c1c|9e3d17|826a58)"/i.test(optionsSrc), "options.js must use semantic CSS variables for status colors");
  assert(contentSrc.includes('for="hs-dsa-lang"') && contentSrc.includes('for="hs-dsa-opt"') && contentSrc.includes('for="hs-dsa-fmt"'), "DSA sub-select labels must reference their selects");
  const dsaSelectBlock = contentSrc.slice(contentSrc.indexOf("const dsaSubSelectStyle"), contentSrc.indexOf("if (subjVal === \"dsa\")"));
  assert(!/outline:\s*none/i.test(dsaSelectBlock), "DSA dynamic selects must not suppress :focus-visible outline inline");

  const badgeCalls = [];
  const updateCtx = {
    chrome: {
      runtime: { getManifest: () => ({ version: "1.8.0" }) },
      storage: {
        local: {
          get: async () => ({ hs_dismissed_update: "1.9.0" }),
          set: async () => {}
        }
      },
      action: {
        setBadgeText: ({ text }) => badgeCalls.push(text),
        setBadgeBackgroundColor: () => {}
      }
    },
    fetchLatestReleaseInfo: async () => ({
      hasUpdate: true,
      currentVersion: "1.8.0",
      remoteVersion: "1.9.0",
      release: { version: "1.9.0", tagName: "v1.9.0" }
    }),
    compareSemver: () => 1,
    Date,
    console
  };
  section("updater.js", "async function checkForExtensionUpdates", "// ── 1-Click Backup", updateCtx);
  await updateCtx.checkForExtensionUpdates({ force: true });
  assert.deepStrictEqual(badgeCalls, [""], "dismissed update version must keep icon badge cleared");
  updateCtx.fetchLatestReleaseInfo = async () => ({
    hasUpdate: true,
    currentVersion: "1.8.0",
    remoteVersion: "1.9.1",
    release: { version: "1.9.1", tagName: "v1.9.1" }
  });
  await updateCtx.checkForExtensionUpdates({ force: true });
  assert.deepStrictEqual(badgeCalls, ["", "NEW"], "newer non-dismissed version must restore NEW badge");

  // Default UI must be minimal Black Bg + White Buttons Dark Monochrome (zero glow/blur/shadow chrome) across all surfaces
  assert.strictEqual(sharedCtx.HS_THEMES["default"].name, "Pure Monochrome");
  assert.strictEqual(sharedCtx.HS_THEMES["default"].type, "dark");
  assert.strictEqual(sharedCtx.HS_THEMES["default"].vars["--sand-bg-mid"], "#000000");
  assert.strictEqual(sharedCtx.HS_THEMES["default"].vars["--text-primary"], "#ffffff");
  assert.strictEqual(sharedCtx.HS_THEMES["default"].vars["--primary"], "#ffffff");
  assert.strictEqual(sharedCtx.HS_THEMES["default"].vars["--popup-btn-grad"], "#ffffff");
  assert.strictEqual(sharedCtx.HS_THEMES["default"].vars["--popup-btn-text"], "#000000");
  assert.strictEqual(sharedCtx.HS_THEMES["default"].inpage.overlayBg, "#000000");
  assert.strictEqual(sharedCtx.HS_THEMES["default"].inpage.buttonBg, "#ffffff");
  assert.strictEqual(sharedCtx.HS_THEMES["default"].inpage.buttonText, "#000000");
  assert.strictEqual(sharedCtx.HS_THEMES["default"].vars["--primary-glow"], "transparent");
  assert.strictEqual(sharedCtx.HS_THEMES["default"].vars["--glass-shadow"], "none");
  assert.strictEqual(sharedCtx.HS_THEMES["default"].vars["--glass-blur"], "none");
  assert.strictEqual(sharedCtx.HS_THEMES["default"].inpage.overlayShadow, "none");
  assert.strictEqual(sharedCtx.HS_THEMES["default"].inpage.snipHintShadow, "none");
  assert.strictEqual(sharedCtx.HS_THEMES["default"].inpage.snipBoxShadow, "none");
  assert(!/Atelier Sand|#9b5329|#83421d|#ede3d4|#f8f3ec/i.test(optionsHtml), "options.html default UI must not retain sand/terracotta colors");
  assert(!/#9b5329|#83421d|#ede3d4|#f8f3ec|#852e0d/i.test(popupHtml), "popup.html default chrome must not retain terracotta colors");
  assert(/input:checked \+ \.slider:before\s*\{[^}]*var\(--popup-btn-text/.test(optionsHtml), "options.html checked switch knob must contrast with primary fill");
  assert(/input:checked \+ \.slider:before\s*\{[^}]*var\(--popup-btn-text/.test(popupHtml), "popup.html checked switch knob must contrast with primary fill");
  assert(!contentSrc.includes("#9b5329") && !looperFile.includes("#9b5329") && !looperFile.includes("#c84e1b"), "in-page fallbacks must use monochrome defaults");
  assert(/let currentSnipBorderGlow = false;/.test(contentSrc) && /let currentAnswerBlur = 0;/.test(contentSrc), "minimal default theme must disable snip glow and answer blur");

  // Default Answer Style must be "mcq" everywhere (popup, options, reset, content, HTML dropdowns)
  const popupEls = {
    subjectSelect: { value: "" },
    styleSelect: { value: "" },
    autoSelectCb: { checked: true },
    approachSelect: { value: "" },
    looperBtn: { style: { display: "" } }
  };
  const popupCtx = {
    document: { getElementById: id => popupEls[id] || null },
    chrome: { storage: { local: { get: (_keys, cb) => cb({}) } } }
  };
  section("popup.js", "function loadSettings()", "// Auto-save changes", popupCtx);
  popupCtx.loadSettings();
  assert.strictEqual(popupEls.styleSelect.value, "mcq", "popup default style must be mcq when storage is empty");

  overlayCtx.showAnswerOverlay("Why: Correct.\nCorrect Option(s): Option B — 42", {});
  assert.strictEqual(overlayCtx.lastAnswerPayload.options.style, "mcq", "showAnswerOverlay fallback style must be mcq");
  assert(/let currentQuickSettings = \{[\s\S]*?style:\s*"mcq"/.test(contentSrc), "content.js currentQuickSettings default style must be mcq");
  assert(/const answerStyle = forceStyle \|\| style \|\| "mcq";/.test(contentSrc), "content.js callAPI default answerStyle must be mcq");
  assert(/document\.getElementById\("styleSelect"\)\.value = data\.style \|\| "mcq";/.test(optionsSrc), "options.js loadSettings default style must be mcq");
  const resetStart = optionsSrc.indexOf('document.getElementById("resetDefaultsBtn")');
  const resetBlock = optionsSrc.slice(resetStart, optionsSrc.indexOf("// Test Groq API Keys", resetStart));
  assert(/\bstyle:\s*"mcq"/.test(resetBlock), "options.js Reset to Defaults must restore style to mcq");
  assert(/<select id="styleSelect">\s*<option value="mcq" selected>/s.test(popupHtml), "popup.html styleSelect must default to mcq");
  assert(/<select id="styleSelect">\s*<option value="mcq" selected>/s.test(optionsHtml), "options.html styleSelect must default to mcq");

  console.log("Audit regression checks passed");
}

run().catch(error => { console.error(error); process.exitCode = 1; });
