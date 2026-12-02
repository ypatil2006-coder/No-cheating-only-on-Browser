const assert = require("assert");
const fs = require("fs");

const optHtml = fs.readFileSync("options.html", "utf8");
const optJs = fs.readFileSync("options.js", "utf8");
const popHtml = fs.readFileSync("popup.html", "utf8");
const updJs = fs.readFileSync("updater.js", "utf8");
const looperSrc = fs.readFileSync("looper.js", "utf8");
const manifest = JSON.parse(fs.readFileSync("manifest.json", "utf8"));

assert.strictEqual(manifest.commands["toggle-looper"].suggested_key.default, "Alt+L");
assert(manifest.content_scripts[0].js.includes("looper.js"));
assert(popHtml.includes('id="looperBtn"'));

const requiredIds = [
  "looperEnabledToggle", "looperModeSelect", "looperCaptureModeSelect", "looperViewportQualityBox",
  "looperViewportScaleSelect", "looperViewportQualitySlider", "looperViewportQualityVal",
  "looperSolveStrategySelect", "looperNextStrategySelect", "looperAdvanceFlowSelect",
  "looperAllowSubmitToggle", "looperApproachSelect", "looperPacingModeSelect", "looperDelayField",
  "looperDelaySlider", "looperDelayVal", "looperPostSelectSlider", "looperPostSelectVal",
  "looperPostSubmitSlider", "looperPostSubmitVal", "looperMaxQuestionsSlider", "looperMaxQuestionsVal",
  "looperAutoWait429Toggle", "looperPauseUnchangedToggle", "looperForceOptionToggle",
  "looperForceFallbackToggle", "looperForceFallbackRow", "looperStealthToggle",
  "looperThemeModeSelect", "looperThemeGrid", "looperThemeBadge", "openLooperShortcutsBtn"
];
for (const id of requiredIds) {
  assert(optHtml.includes(`id="${id}"`), `Missing in options.html: ${id}`);
  assert(optJs.includes(id), `Missing in options.js: ${id}`);
}

const exportKeys = [
  "looperEnabled", "looperMode", "looperCaptureMode", "looperViewportScale", "looperViewportQuality",
  "looperSolveStrategy", "looperNextStrategy", "looperAdvanceFlow", "looperAllowSubmit",
  "looperApproach", "looperPacingMode", "looperDelayMs", "looperPostSelectDelayMs",
  "looperPostSubmitDelayMs", "looperMaxQuestions", "looperAutoWait429", "looperPauseUnchanged",
  "looperForceOption", "looperForceFallback", "looperStealthMode", "looperThemeMode", "looperCustomTheme"
];
for (const k of exportKeys) {
  assert(updJs.includes(`"${k}"`), `Missing in updater.js: ${k}`);
}

// Verify all 9 tabs sit at identical top-level nesting and tab-looper has 2 equal columns
const body = optHtml.slice(optHtml.indexOf("<body>"), optHtml.indexOf("<script"));
const tagRe = /<\/?div\b[^>]*>/gi;
let depth = 0;
const tabDepths = {};
const looperCols = [];
let m;
while ((m = tagRe.exec(body)) !== null) {
  const tag = m[0];
  if (tag.startsWith("</")) {
    depth--;
  } else {
    const idMatch = tag.match(/id="([^"]+)"/);
    if (idMatch && idMatch[1].startsWith("tab-")) tabDepths[idMatch[1]] = depth;
    if (tag.includes("grid-col-stack") && tabDepths["tab-looper"] !== undefined && tabDepths["tab-interface"] === undefined) {
      looperCols.push(depth);
    }
    depth++;
  }
}
assert.strictEqual(new Set(Object.values(tabDepths)).size, 1, "All tabs must share identical nesting depth");
assert.strictEqual(Object.keys(tabDepths).length, 10, "Expected 10 tabs");
assert.deepStrictEqual(looperCols, [3, 3], "Expected 2 sibling columns in tab-looper");

// Verify looper.js Submit, Uncertainty Guard, MSQ parsing & letter matching
const fnBlock =
  looperSrc.match(/const DESTRUCTIVE_NAV_RE[\s\S]*?const SESSION_TTL_MS = [^;]+;/)[0] + "\n" +
  looperSrc.match(/function isNavButtonBlocked[\s\S]*?\n  \}/)[0] + "\n" +
  looperSrc.match(/function looperExtractTargets[\s\S]*?\n  function matchesExplicitLetterPrefix[\s\S]*?\n  function isUncertainMcqAnswer[\s\S]*?\n  \}/)[0];

const looperHelpers = new Function(fnBlock + "\nreturn { isNavButtonBlocked, looperExtractTargets, matchesExplicitLetterPrefix, isUncertainMcqAnswer, SUBMIT_BTN_RE };")();

assert.strictEqual(looperHelpers.isNavButtonBlocked("Submit", { looperAllowSubmit: true }), "");
assert(looperHelpers.isNavButtonBlocked("Submit", { looperAllowSubmit: false }).length > 0);
assert(looperHelpers.isNavButtonBlocked("Finish Test", { looperAllowSubmit: true }).length > 0);
assert.strictEqual(looperHelpers.SUBMIT_BTN_RE.test("Submit Answer"), true);

assert.strictEqual(looperHelpers.isUncertainMcqAnswer({ correct: "UNSURE" }, "", { looperForceOption: false }), true);
assert.strictEqual(looperHelpers.isUncertainMcqAnswer({ correct: "Option A or Option B" }, "", { looperForceOption: false }), true);
assert.strictEqual(looperHelpers.isUncertainMcqAnswer({ correct: "Options A, C — Python | Rust" }, "", { looperForceOption: false }), false);
assert.strictEqual(looperHelpers.isUncertainMcqAnswer({ correct: "UNSURE" }, "", { looperForceOption: true }), false);

assert.deepStrictEqual(
  looperHelpers.looperExtractTargets("Options A, C — Python | Rust"),
  [{ letter: "A", content: "python" }, { letter: "C", content: "rust" }]
);
assert.deepStrictEqual(
  looperHelpers.looperExtractTargets("Option A — Alpha, Option C — Gamma, Option E — Epsilon"),
  [{ letter: "A", content: "alpha" }, { letter: "C", content: "gamma" }, { letter: "E", content: "epsilon" }]
);
assert.strictEqual(looperHelpers.matchesExplicitLetterPrefix("a binary search tree", "a"), false);
assert.strictEqual(looperHelpers.matchesExplicitLetterPrefix("a) binary search tree", "a"), true);

// Verify hideExtensionOverlaysForCapture hides #hs-dot-trigger and applyPillTheme uses readable buttonText on Cyberpunk
const vm = require("node:vm");
const themesSrc = fs.readFileSync("themes.js", "utf8");
const pillDom = new Map();
const makePillEl = (id, initVis = "visible") => {
  const el = {
    id,
    style: { visibility: initVis },
    children: {},
    querySelector(sel) {
      if (sel.startsWith("#")) return this.children[sel.slice(1)] || null;
      return null;
    }
  };
  pillDom.set(id, el);
  return el;
};
const pillEl = makePillEl("hs-looper-pill");
for (const cid of ["hs-looper-count", "hs-looper-status", "hs-looper-detail", "hs-looper-toggle-btn", "hs-looper-repick-btn", "hs-looper-stop-btn"]) {
  pillEl.children[cid] = { style: {} };
}
makePillEl("hs-answer-overlay");
const dotTrigger = makePillEl("hs-dot-trigger");
dotTrigger.closest = (sel) => (sel.includes("#hs-dot-trigger") ? dotTrigger : null);
dotTrigger.getBoundingClientRect = () => ({ width: 28, height: 28 });

let capturedVisDuringShot = null;
const looperDomCtx = {
  LOOPER_DEFAULTS: { looperThemeMode: "customized", looperCustomTheme: "cyberpunk-neon", looperStealthMode: false },
  window: { getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1" }) },
  globalThis: {},
  requestAnimationFrame: (cb) => cb(),
  chrome: {
    runtime: {
      sendMessage: async (msg) => {
        if (msg.action === "captureScreen") {
          capturedVisDuringShot = {
            pill: pillDom.get("hs-looper-pill").style.visibility,
            overlay: pillDom.get("hs-answer-overlay").style.visibility,
            dot: pillDom.get("hs-dot-trigger").style.visibility
          };
        }
        return { dataUrl: null };
      }
    }
  },
  document: {
    getElementById: (id) => pillDom.get(id) || null
  }
};
vm.runInNewContext(themesSrc, looperDomCtx);
const looperUiSnippets =
  looperSrc.match(/function isElementVisible[\s\S]*?\n  \}/)[0] + "\n" +
  looperSrc.match(/function resolvePillAppearance[\s\S]*?\n  function applyPillTheme[\s\S]*?\n  \}/)[0] + "\n" +
  looperSrc.match(/async function hideExtensionOverlaysForCapture[\s\S]*?\n  \}/)[0];
vm.runInNewContext(looperUiSnippets, looperDomCtx);

assert.strictEqual(looperDomCtx.isElementVisible(dotTrigger), false, "#hs-dot-trigger must not count as page UI");
looperDomCtx.applyPillTheme({ looperThemeMode: "customized", looperCustomTheme: "cyberpunk-neon", looperStealthMode: false });
const toggleStyle = pillEl.children["hs-looper-toggle-btn"].style;
assert.strictEqual(toggleStyle.background, looperDomCtx.HS_THEMES["cyberpunk-neon"].inpage.buttonBg);
assert.strictEqual(toggleStyle.color, looperDomCtx.HS_THEMES["cyberpunk-neon"].inpage.buttonText);
assert.notStrictEqual(toggleStyle.color, "#ffffff");

(async () => {
  const restore = await looperDomCtx.hideExtensionOverlaysForCapture();
  assert.strictEqual(pillDom.get("hs-dot-trigger").style.visibility, "hidden", "#hs-dot-trigger must be hidden before Looper capture");
  assert.strictEqual(pillDom.get("hs-looper-pill").style.visibility, "hidden");
  assert.strictEqual(pillDom.get("hs-answer-overlay").style.visibility, "hidden");
  restore();
  assert.strictEqual(pillDom.get("hs-dot-trigger").style.visibility, "visible", "#hs-dot-trigger visibility must restore after capture");
  console.log("✅ All Looper UI, nesting, Submit, Uncertainty & MSQ tests passed!");
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
