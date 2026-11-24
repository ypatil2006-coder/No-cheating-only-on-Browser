const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

test("the opt-in control and snip event are connected to the background worker", () => {
  const popupHtml = fs.readFileSync("popup.html", "utf8");
  const popupJs = fs.readFileSync("popup.js", "utf8");
  const content = fs.readFileSync("content.js", "utf8");
  const background = fs.readFileSync("background.js", "utf8");
  assert.match(popupHtml, /id="usageConsentCb"/);
  assert.match(popupJs, /action: "setUsageConsent"/);
  assert.match(content, /action: "recordUsage"/);
  assert.match(background, /importScripts\("usage-config\.js", "usage\.js"\)/);
  assert.match(background, /msg\.action === "recordUsage"/);
  assert.match(background, /msg\.action === "setUsageConsent"/);
});
