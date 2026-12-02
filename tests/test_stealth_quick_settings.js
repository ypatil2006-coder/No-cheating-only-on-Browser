const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const source = fs.readFileSync("content.js", "utf8");
const themesSource = fs.readFileSync("themes.js", "utf8");
const themesCtx = { window: {}, globalThis: {} };
vm.runInNewContext(themesSource, themesCtx);
const inp = {
  cardBg: "var(--hs-stealth-tint)",
  cardBorder: "var(--hs-stealth-border)",
  cardLabel: "var(--hs-stealth-fg)",
  cardValue: "var(--hs-stealth-fg)",
  overlayTextPrimary: "var(--hs-stealth-fg)",
  overlayTextMuted: "var(--hs-stealth-muted)",
  buttonBg: "var(--hs-stealth-tint)",
  buttonText: "var(--hs-stealth-fg)"
};

test("stealth quick settings use the adaptive palette for pills, selects and actions", () => {
  const pillStart = source.indexOf("const getStylePillStyles =");
  const pillEnd = source.indexOf("const mcqPill =", pillStart);
  const controlsStart = source.indexOf("const styleGroupContainerStyle =", pillEnd);
  const controlsEnd = source.indexOf("box.innerHTML =", controlsStart);
  assert.ok(pillStart > 0 && pillEnd > pillStart && controlsStart > pillEnd && controlsEnd > controlsStart);
  const context = vm.createContext({ isStealth: true, inp, colorWithAlpha: themesCtx.colorWithAlpha });
  const pill = vm.runInContext(`(() => { ${source.slice(pillStart, pillEnd)}; return getStylePillStyles; })()`, context);
  const active = pill("detailed", "detailed");
  const inactive = pill("mcq", "detailed");
  assert.equal(active.bg, "var(--hs-stealth-active)");
  assert.equal(active.color, "var(--hs-stealth-active-text)");
  assert.equal(inactive.color, inp.overlayTextMuted);

  const styles = vm.runInContext(`(() => { ${source.slice(controlsStart, controlsEnd)}; return { selectBoxStyle, dynamicCardStyle, backBottomBtnStyle, saveBtnStyle, resolveBtnStyle }; })()`, context);
  assert.match(styles.selectBoxStyle, /color: var\(--hs-stealth-fg\)/);
  assert.match(styles.dynamicCardStyle, /border: 1px solid var\(--hs-stealth-border\)/);
  assert.match(styles.backBottomBtnStyle, /color: var\(--hs-stealth-fg\)/);
  assert.match(styles.saveBtnStyle, /color: var\(--hs-stealth-fg\)/);
  assert.match(styles.resolveBtnStyle, /background: var\(--hs-stealth-active\)/);
  assert.match(styles.resolveBtnStyle, /color: var\(--hs-stealth-active-text\)/);
});
