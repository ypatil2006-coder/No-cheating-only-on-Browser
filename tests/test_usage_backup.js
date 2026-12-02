const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

test("settings restore cannot silently enable usage sharing or clone an installation ID", async () => {
  const saved = {};
  const context = vm.createContext({
    chrome: { storage: { local: { set: async data => Object.assign(saved, data) } } }
  });
  vm.runInContext(fs.readFileSync("updater.js", "utf8"), context);
  await context.restoreExtensionSettings({
    usageConsent: true,
    usageId: "copied",
    usagePendingDeleteId: "old",
    usageLastSentAt: 10,
    usagePendingByDay: { "2026-11-24": { snips: 5, looper: 1 } },
    usageTodayStats: { day: "2026-11-24", snips: 5, looper: 1 },
    usageLastSyncAt: 1000,
    usagePrompted: true,
    usageNameDirty: true,
    usageNameConflict: "Taken"
  });
  assert.equal(saved.usageConsent, undefined);
  assert.equal(saved.usageId, undefined);
  assert.equal(saved.usagePendingDeleteId, undefined);
  assert.equal(saved.usageLastSentAt, undefined);
  assert.equal(saved.usagePendingByDay, undefined);
  assert.equal(saved.usageTodayStats, undefined);
  assert.equal(saved.usageLastSyncAt, undefined);
  assert.equal(saved.usagePrompted, undefined);
  assert.equal(saved.usageNameDirty, undefined);
  assert.equal(saved.usageNameConflict, undefined);
});

test("settings restore rejects unknown keys and restores only allowlisted setting keys", async () => {
  const saved = {};
  const context = vm.createContext({
    chrome: { storage: { local: { set: async data => Object.assign(saved, data) } } }
  });
  vm.runInContext(fs.readFileSync("updater.js", "utf8"), context);
  await context.restoreExtensionSettings(JSON.stringify({
    _app: "Homework Solver",
    _version: "1.8.0",
    subject: "dsa",
    looperEnabled: false,
    looperMaxQuestions: 15,
    hsOverlayPos: { x: 12, y: 34 },
    unknownArbitraryKey: "injected",
    hs_just_updated: "9.9.9",
    hs_looper_tab_state_42: { active: true },
    pendingStarIntent: true
  }));
  assert.equal(saved.subject, "dsa");
  assert.equal(saved.looperEnabled, false);
  assert.equal(saved.looperMaxQuestions, 15);
  assert.deepEqual(JSON.parse(JSON.stringify(saved.hsOverlayPos)), { x: 12, y: 34 });
  assert.equal(saved.api, "Groq");
  assert.equal(saved._app, undefined);
  assert.equal(saved.unknownArbitraryKey, undefined);
  assert.equal(saved.hs_just_updated, undefined);
  assert.equal(saved.hs_looper_tab_state_42, undefined);
  assert.equal(saved.pendingStarIntent, undefined);
});
