const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const source = fs.readFileSync("content.js", "utf8");

test("stealth uses palette variables and a readable surface", () => {
  const section = source.slice(source.indexOf("function getAnswerEffectiveInp"), source.indexOf("const defaultThemeObj"));
  const context = {
    activeAnswerConfig: { inpage: { badgeSuccess: "green" } },
    currentAnswerStealthMode: true,
    currentAnswerCustomColorEnabled: false,
    currentAnswerOpacity: 98
  };
  vm.runInNewContext(section, context);
  const theme = context.getAnswerEffectiveInp();
  assert.match(theme.overlayTextPrimary, /var\(--hs-stealth-fg\)/);
  assert.match(theme.cardValue, /var\(--hs-stealth-fg\)/);
  assert.match(context.getAnswerBoxBg(theme), /var\(--hs-stealth-bg\)/);
});

test("stealth samples the page beneath the overlay and chooses both palettes", () => {
  const start = source.indexOf("function getPageBackgroundIsDark");
  assert.notEqual(start, -1, "page-background detector is missing");
  const section = source.slice(start, source.indexOf("function getAnswerEffectiveInp"));
  const root = { backgroundColor: "rgb(255, 255, 255)", parentElement: null };
  const body = { backgroundColor: "rgb(10, 12, 18)", parentElement: root };
  const leaf = { backgroundColor: "rgba(0, 0, 0, 0)", parentElement: body };
  const vars = {};
  const box = {
    style: { visibility: "", setProperty: (name, value) => { vars[name] = value; } },
    getBoundingClientRect: () => ({ left: 10, top: 10, width: 300, height: 200 })
  };
  const context = {
    currentAnswerStealthMode: true,
    document: { documentElement: root, elementFromPoint: () => leaf },
    getComputedStyle: element => ({ backgroundColor: element.backgroundColor })
  };
  vm.runInNewContext(section, context);
  context.applyStealthPalette(box);
  assert.equal(vars["--hs-stealth-fg"], "#f8fafc");
  assert.equal(box.style.visibility, "");
  assert.equal(box.style.colorScheme, "dark");
  leaf.backgroundColor = "rgb(248, 248, 248)";
  context.applyStealthPalette(box);
  assert.equal(vars["--hs-stealth-fg"], "#111827");
  assert.match(vars["--hs-stealth-bg"], /rgba\(255, 255, 255,/);
  assert.equal(box.style.colorScheme, "light");

  leaf.backgroundColor = "rgba(255, 255, 255, 0.1)";
  context.applyStealthPalette(box);
  assert.equal(vars["--hs-stealth-fg"], "#f8fafc", "a mostly transparent light layer must not hide a dark parent");
});

test("stealth text retains AA contrast even over the opposite page color", () => {
  const section = source.slice(source.indexOf("function getPageBackgroundIsDark"), source.indexOf("function getAnswerEffectiveInp"));
  const root = { backgroundColor: "rgb(255, 255, 255)", parentElement: null };
  const leaf = { backgroundColor: "rgb(0, 0, 0)", parentElement: root };
  const vars = {};
  const box = {
    style: { visibility: "", setProperty: (name, value) => { vars[name] = value; } },
    getBoundingClientRect: () => ({ left: 10, top: 10, width: 300, height: 200 })
  };
  const context = {
    currentAnswerStealthMode: true,
    document: { documentElement: root, elementFromPoint: () => leaf },
    getComputedStyle: element => ({ backgroundColor: element.backgroundColor })
  };
  vm.runInNewContext(section, context);
  const parse = color => color.match(/[\d.]+/g).map(Number);
  const luminance = rgb => {
    const linear = value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    return [0.2126, 0.7152, 0.0722].reduce((total, weight, i) => total + weight * linear(rgb[i] / 255), 0);
  };
  const contrast = (a, b) => (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);
  for (const [sample, page] of [["rgb(0, 0, 0)", [255, 255, 255]], ["rgb(255, 255, 255)", [0, 0, 0]]]) {
    leaf.backgroundColor = sample;
    context.applyStealthPalette(box);
    const surface = vars["--hs-stealth-bg"];
    const foreground = vars["--hs-stealth-fg"];
    const [red, green, blue, alpha] = parse(surface);
    const blended = [red, green, blue].map((value, i) => value * alpha + page[i] * (1 - alpha));
    const text = [1, 3, 5].map(index => parseInt(foreground.slice(index, index + 2), 16));
    assert.ok(contrast(blended, text) >= 4.5);
  }
});

test("palette refreshes when the overlay is positioned and after dragging", () => {
  const positionStart = source.indexOf("function applyOverlayPosition");
  const dragStart = source.indexOf("function makeDraggable", positionStart);
  let calls = 0;
  const context = {
    getOverlayPosition: () => ({ left: 20, top: 30 }),
    applyStealthPalette: () => { calls++; }
  };
  vm.runInNewContext(source.slice(positionStart, dragStart), context);
  context.applyOverlayPosition({ style: {} });
  assert.equal(calls, 1);
  assert.match(source.slice(dragStart, dragStart + 5000), /saveCurrentOverlayPosition\(box\);\s*applyStealthPalette\(box\)/);
});
