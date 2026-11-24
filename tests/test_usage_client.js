const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

function client(endpoint = "https://usage.example.test") {
  const values = {};
  const requests = [];
  let clock = Date.UTC(2026, 10, 24, 12);
  let nextResponse = { ok: true };
  const storage = {
    async get(keys) { return Object.fromEntries(keys.filter(key => key in values).map(key => [key, values[key]])); },
    async set(data) { Object.assign(values, data); },
    async remove(keys) { for (const key of keys) delete values[key]; }
  };
  const context = vm.createContext({
    USAGE_ENDPOINT: endpoint,
    chrome: { storage: { local: storage } },
    crypto: { randomUUID: () => "11111111-1111-4111-8111-111111111111" },
    AbortSignal,
    Date: { now: () => clock },
    fetch: async (url, options) => { requests.push({ url, ...options }); return typeof nextResponse === "function" ? nextResponse(options) : nextResponse; }
  });
  vm.runInContext(fs.readFileSync("usage.js", "utf8"), context);
  return { context, values, requests, setClock: value => { clock = value; }, setResponse: value => { nextResponse = value; } };
}

test("usage is off until opted in and sends only an anonymous ID", async () => {
  const { context, values, requests, setClock } = client();
  await context.recordUsage();
  assert.equal(requests.length, 0);
  assert.equal(values.usageId, undefined);
  await context.setUsageConsent(true);
  await context.recordUsage();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].method, "POST");
  assert.ok(requests[0].signal, "usage request needs a timeout");
  assert.deepEqual(JSON.parse(requests[0].body), { id: values.usageId });
  await context.recordUsage();
  assert.equal(requests.length, 1, "same install is throttled for one minute");
  setClock(Date.UTC(2026, 10, 24, 12, 2));
  await context.recordUsage();
  assert.equal(requests.length, 2);
  assert.equal(JSON.parse(requests[1].body).id, values.usageId);
});

test("opting out deletes the remote ID and retries failed deletion", async () => {
  const { context, values, requests, setResponse } = client();
  await context.setUsageConsent(true);
  await context.recordUsage();
  setResponse({ ok: false });
  await context.setUsageConsent(false);
  assert.equal(values.usageConsent, false);
  assert.equal(values.usageId, undefined);
  assert.equal(values.usagePendingDeleteId, "11111111-1111-4111-8111-111111111111");
  await context.recordUsage();
  assert.equal(requests.filter(req => req.method === "POST").length, 1);
  setResponse({ ok: true });
  await context.retryUsageDeletion();
  assert.equal(values.usagePendingDeleteId, undefined);
  assert.equal(requests.at(-1).method, "DELETE");
  assert.ok(requests.at(-1).signal, "deletion request needs a timeout");
});

test("an unconfigured endpoint never generates or sends an ID", async () => {
  const { context, values, requests } = client("");
  await context.setUsageConsent(true);
  await context.recordUsage();
  assert.equal(values.usageId, undefined);
  assert.equal(requests.length, 0);
});

test("re-enabling while offline reuses the pending ID", async () => {
  const { context, values, setResponse } = client();
  await context.setUsageConsent(true);
  await context.recordUsage();
  setResponse({ ok: false });
  await context.setUsageConsent(false);
  await context.setUsageConsent(true);
  assert.equal(values.usageId, "11111111-1111-4111-8111-111111111111");
  assert.equal(values.usagePendingDeleteId, undefined);
});

test("opt-out waits for an in-flight event before deleting the ID", async () => {
  const { context, requests, setResponse } = client();
  await context.setUsageConsent(true);
  let finishPost;
  setResponse(options => options.method === "POST"
    ? new Promise(resolve => { finishPost = resolve; })
    : { ok: true });
  const recording = context.recordUsage();
  for (let i = 0; i < 10 && requests.length === 0; i++) await Promise.resolve();
  assert.equal(requests[0].method, "POST");
  const disabling = context.setUsageConsent(false);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests.length, 1, "DELETE must wait for POST");
  finishPost({ ok: true });
  await Promise.all([recording, disabling]);
  assert.equal(requests[1].method, "DELETE");
});
