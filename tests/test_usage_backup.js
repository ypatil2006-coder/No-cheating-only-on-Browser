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
  await context.restoreExtensionSettings({ usageConsent: true, usageId: "copied", usagePendingDeleteId: "old", usageLastSentAt: 10 });
  assert.equal(saved.usageConsent, undefined);
  assert.equal(saved.usageId, undefined);
  assert.equal(saved.usagePendingDeleteId, undefined);
  assert.equal(saved.usageLastSentAt, undefined);
});
