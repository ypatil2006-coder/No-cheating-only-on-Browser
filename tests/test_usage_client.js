const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

function client(endpoint = "https://usage.example.test", initialClock = Date.UTC(2026, 10, 24, 12, 0, 0), { storageDelay = false } = {}) {
  const values = {};
  const requests = [];
  const alarms = [];
  let clock = initialClock;
  let nextResponse = { ok: true };
  const pause = () => storageDelay ? new Promise(resolve => setTimeout(resolve, 2)) : Promise.resolve();
  const storage = {
    async get(keys) { await pause(); return Object.fromEntries(keys.filter(key => key in values).map(key => [key, values[key]])); },
    async set(data) { await pause(); Object.assign(values, data); },
    async remove(keys) { await pause(); for (const key of keys) delete values[key]; }
  };
  const RealDate = Date;
  class MockDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(clock);
      else super(...args);
    }
    static now() { return clock; }
  }
  const context = vm.createContext({
    USAGE_ENDPOINT: endpoint,
    chrome: {
      storage: { local: storage },
      alarms: { create: (name, info) => alarms.push({ name, info }) }
    },
    crypto: { randomUUID: () => "11111111-1111-4111-8111-111111111111" },
    AbortSignal,
    Date: MockDate,
    fetch: async (url, options) => {
      requests.push({ url, ...options });
      return typeof nextResponse === "function" ? nextResponse(options) : nextResponse;
    }
  });
  vm.runInContext(fs.readFileSync("usage.js", "utf8"), context);
  return {
    context,
    values,
    requests,
    alarms,
    setClock: value => { clock = value; },
    setResponse: value => { nextResponse = value; }
  };
}

const plain = value => JSON.parse(JSON.stringify(value));

test("4:00 AM UTC cloud day key and next reset timestamp follow cloud clock offset", () => {
  const { context } = client();
  const beforeReset = Date.UTC(2026, 10, 24, 3, 59, 0);
  const atReset = Date.UTC(2026, 10, 24, 4, 0, 0);
  assert.equal(context.getLogicalDayKey(beforeReset), "2026-11-23");
  assert.equal(context.getLogicalDayKey(atReset), "2026-11-24");
  assert.equal(context.getNextResetTimestamp(beforeReset, 0), Date.UTC(2026, 10, 24, 4, 0, 0));
  assert.equal(context.getNextResetTimestamp(atReset, 0), Date.UTC(2026, 10, 25, 4, 0, 0));

  // If device clock is 3 hours behind cloud UTC, cloud 4 AM UTC reset occurs 3 hours earlier on local wall clock
  const threeHours = 3 * 60 * 60 * 1000;
  const skewedLocal = Date.UTC(2026, 10, 25, 0, 30, 0); // cloud is 03:30 UTC on Nov 25 -> still Nov 24 day before 4 AM UTC
  assert.equal(context.getLogicalDayKey(context.getCloudNow(skewedLocal, threeHours)), "2026-11-24");
  assert.equal(context.getNextResetTimestamp(skewedLocal, threeHours), Date.UTC(2026, 10, 25, 1, 0, 0));
});

test("recordUsage always counts today stats and queues pending days without needing consent, flushing after 4:00 AM UTC reset", async () => {
  const { context, values, requests, setClock } = client();
  await context.recordUsage("snip");
  await context.recordUsage("snip");
  await context.recordUsage("looper");
  assert.equal(requests.length, 0, "recordUsage must batch locally without immediate HTTP");
  assert.equal(values.usageId, undefined);
  assert.deepEqual(plain(values.usageTodayStats), { day: "2026-11-24", snips: 2, looper: 1 });
  assert.deepEqual(plain(values.usagePendingByDay), { "2026-11-24": { snips: 2, looper: 1 } });

  // Crossing 4:00 AM UTC resets usageTodayStats and triggers catch-up flush anonymously (name: "")
  setClock(Date.UTC(2026, 10, 25, 4, 5, 0));
  await context.recordUsage("snip");
  assert.deepEqual(plain(values.usageTodayStats), { day: "2026-11-25", snips: 1, looper: 0 });
  assert.equal(requests.length, 1, "catch-up flush should fire when older pending day exists");
  assert.equal(requests[0].method, "POST");
  const body = JSON.parse(requests[0].body);
  assert.equal(body.id, "11111111-1111-4111-8111-111111111111");
  assert.equal(body.name, "");
  assert.deepEqual(body.days, {
    "2026-11-24": { snips: 2, looper: 1 },
    "2026-11-25": { snips: 1, looper: 0 }
  });
  assert.deepEqual(plain(values.usagePendingByDay), {});
});

test("flushUsageEvents keeps pending days on failure and clears only on response.ok", async () => {
  const { context, values, requests, setResponse } = client();
  await context.setUsageDisplayName("Alice");
  assert.equal(requests.length, 1); // initial non-empty username validation
  await context.recordUsage("snip");
  await context.recordUsage("looper");
  assert.equal(requests.length, 1);

  setResponse({ ok: false });
  await context.flushUsageEvents();
  assert.equal(requests.length, 2);
  assert.deepEqual(plain(values.usagePendingByDay), { "2026-11-24": { snips: 1, looper: 1 } });

  setResponse({ ok: true });
  await context.flushUsageEvents();
  assert.equal(requests.length, 3);
  const body = JSON.parse(requests[2].body);
  assert.equal(body.name, "Alice");
  assert.deepEqual(body.days, { "2026-11-24": { snips: 1, looper: 1 } });
  assert.deepEqual(plain(values.usagePendingByDay), {});
});

test("setUsageDisplayName sanitizes and sends immediate empty-days event, and clearing keeps anonymous counting active", async () => {
  const { context, values, requests } = client();
  await context.setUsageDisplayName("  <b>Cool_User-1.2</b>!!ExtraLongNameHere  ");
  assert.equal(values.usageDisplayName, "bCool_User-1.2bExtraLong");
  assert.equal(values.usageLastSyncAt, undefined, "saving a name alone must not mark pending usage counts as synced");
  assert.equal(requests.length, 1);
  assert.deepEqual(JSON.parse(requests[0].body), {
    id: "11111111-1111-4111-8111-111111111111",
    name: "bCool_User-1.2bExtraLong",
    days: {}
  });

  await context.setUsageDisplayName("");
  assert.equal(values.usageDisplayName, "");
  assert.equal(requests.length, 2);
  assert.deepEqual(JSON.parse(requests[1].body), {
    id: "11111111-1111-4111-8111-111111111111",
    name: "",
    days: {}
  });

  // Subsequent counts still queue and flush anonymously
  await context.recordUsage("snip");
  await context.flushUsageEvents();
  assert.equal(requests.length, 3);
  assert.deepEqual(JSON.parse(requests[2].body), {
    id: "11111111-1111-4111-8111-111111111111",
    name: "",
    days: { "2026-11-24": { snips: 1, looper: 0 } }
  });
});

test("an unconfigured endpoint never generates or sends an ID even though counts save locally", async () => {
  const { context, values, requests } = client("");
  await context.recordUsage();
  await context.flushUsageEvents({ force: true });
  assert.equal(values.usageId, undefined);
  assert.equal(requests.length, 0);
  assert.deepEqual(plain(values.usageTodayStats), { day: "2026-11-24", snips: 1, looper: 0 });
  assert.deepEqual(plain(values.usagePendingByDay), { "2026-11-24": { snips: 1, looper: 0 } });

  await context.setUsageDisplayName("LocalOnly");
  assert.equal(values.usageDisplayName, "LocalOnly");
  assert.equal(values.usageNameDirty, true);
  assert.equal(values.usageId, undefined);
  const resOffline = await context.setUsageDisplayName("LocalTwo");
  assert.deepEqual(plain(resOffline), { displayName: "LocalTwo", synced: false });
});

test("scheduleDailyUsageAlarm schedules daily 4:00 AM UTC cloud alarm and syncs skewed device clock from server responses", async () => {
  const localSkewed = Date.UTC(2026, 10, 24, 12, 0, 0);
  const realCloud = Date.UTC(2026, 10, 25, 3, 30, 0); // local device clock is 15.5h slow; cloud is 03:30 UTC Nov 25
  const { context, alarms, values, setClock, setResponse } = client("https://usage.example.test", localSkewed);

  await context.scheduleDailyUsageAlarm();
  assert.equal(alarms.length, 1);
  assert.equal(alarms[0].name, "hs-usage-daily-sync");
  assert.equal(alarms[0].info.periodInMinutes, 1440);
  assert.equal(alarms[0].info.when, Date.UTC(2026, 10, 25, 4, 0, 0));

  // Fetching leaderboard syncs cloud offset (+15.5h) and reschedules alarm onto 4:00 AM UTC cloud time
  setResponse({
    ok: true,
    status: 200,
    headers: new Headers({ "X-Server-Time": String(realCloud) }),
    json: async () => ({
      serverTime: realCloud,
      totalUsers: 1,
      totalRequests: 0,
      leaderboard: { last24h: [], last7d: [], last30d: [], lifetime: [] },
      me: null
    })
  });
  const lb = await context.fetchUsageLeaderboard();
  assert.equal(lb.configured, true);
  assert.equal(values.usageCloudTimeOffsetMs, realCloud - localSkewed);
  assert.equal(alarms.at(-1).info.when, Date.UTC(2026, 10, 24, 12, 30, 0)); // 30m from localSkewed = cloud 04:00 UTC

  // Still Nov 24 logical day before 04:00 UTC in cloud
  await context.recordUsage("snip");
  assert.deepEqual(plain(values.usageTodayStats), { day: "2026-11-24", snips: 1, looper: 0 });

  // Advance local clock 35m -> local is still Nov 24 12:35, but cloud crossed 04:00 UTC into Nov 25
  setClock(localSkewed + 35 * 60 * 1000);
  const summary = await context.getUsageSummary();
  assert.equal(summary.todayStats.day, "2026-11-25");
  assert.equal(summary.todayStats.snips, 0);
});

test("setUsageDisplayName rejects with taken=true on 409 without overwriting existing name", async () => {
  const { context, values, setResponse } = client();
  setResponse({ ok: true, status: 204 });
  await context.setUsageDisplayName("Original");
  assert.equal(values.usageDisplayName, "Original");

  setResponse({ ok: false, status: 409 });
  await assert.rejects(context.setUsageDisplayName("TakenName"), err => err.taken === true);
  assert.equal(values.usageDisplayName, "Original");
});

test("offline display name changes queue usageNameDirty and 409 during batch flush preserves pending days", async () => {
  const { context, values, requests, setResponse } = client();

  setResponse({ ok: false, status: 503 });
  const saved = await context.setUsageDisplayName("OfflineAlice");
  assert.deepEqual(plain(saved), { displayName: "OfflineAlice", synced: false });
  assert.equal(values.usageDisplayName, "OfflineAlice");
  assert.equal(values.usageNameDirty, true);

  await context.recordUsage("snip");

  // Simulate name becoming taken while offline -> flush retries anonymously with name="" so snips aren't lost
  setResponse((options) => {
    const body = JSON.parse(options.body);
    return body.name === "OfflineAlice" ? { ok: false, status: 409 } : { ok: true, status: 204 };
  });
  await context.flushUsageEvents();
  assert.equal(requests.length, 3);
  assert.equal(JSON.parse(requests[2].body).name, "");
  assert.deepEqual(JSON.parse(requests[2].body).days, { "2026-11-24": { snips: 1, looper: 0 } });
  assert.equal(values.usageDisplayName, "");
  assert.equal(values.usageNameConflict, "OfflineAlice");
  assert.equal(values.usageNameDirty, undefined);
  assert.deepEqual(plain(values.usagePendingByDay), {});
});

test("syncUsageNow and fetchUsageLeaderboard work for both anonymous and named users", async () => {
  const { context, requests, setResponse } = client();
  await context.syncUsageNow();
  assert.equal(requests.length, 1);

  setResponse({
    ok: true,
    status: 200,
    json: async () => ({
      totalUsers: 5,
      totalRequests: 42,
      leaderboard: { last24h: [], last7d: [], last30d: [], lifetime: [] },
      me: { name: "", hidden: true, last24h: { rank: null, snips: 0 } }
    })
  });
  const anonLb = await context.fetchUsageLeaderboard();
  assert.equal(anonLb.configured, true);
  assert.equal(anonLb.me.hidden, true);
  assert.match(requests.at(-1).url, /\/leaderboard\?id=11111111-1111-4111-8111-111111111111$/);

  setResponse({ ok: true, status: 204 });
  await context.setUsageDisplayName("Alice");
  setResponse({
    ok: true,
    status: 200,
    json: async () => ({
      totalUsers: 5,
      totalRequests: 42,
      leaderboard: { last24h: [], last7d: [], last30d: [], lifetime: [] },
      me: { name: "Alice", hidden: false, last24h: { rank: 1, snips: 10 } }
    })
  });
  const namedLb = await context.fetchUsageLeaderboard();
  assert.equal(namedLb.me.name, "Alice");
});

test("concurrent recordUsage calls serialize without overwriting each other's counts", async () => {
  const { context, values } = client("https://usage.example.test", undefined, { storageDelay: true });
  await Promise.all([
    context.recordUsage("snip"),
    context.recordUsage("looper"),
    context.recordUsage("snip")
  ]);
  assert.deepEqual(plain(values.usageTodayStats), { day: "2026-11-24", snips: 2, looper: 1 });
  assert.deepEqual(plain(values.usagePendingByDay), { "2026-11-24": { snips: 2, looper: 1 } });
});

test("flushUsageEvents and setUsageDisplayName serialize cleanly with in-flight HTTP calls", async () => {
  const { context, values, requests, setResponse } = client();

  let serverName = null;
  setResponse(async (options) => {
    await new Promise(resolve => setTimeout(resolve, 15));
    const body = JSON.parse(options.body);
    if (options.method === "POST") serverName = body.name;
    return { ok: true, status: 204 };
  });

  await context.setUsageDisplayName("OldName");
  await context.recordUsage("snip");
  await Promise.all([
    context.flushUsageEvents(),
    context.setUsageDisplayName("NewName")
  ]);
  assert.equal(values.usageDisplayName, "NewName");
  assert.equal(serverName, "NewName");
  assert.equal(JSON.parse(requests.at(-1).body).name, "NewName");
});

test("syncUsageNow reports synced=false on HTTP 500 or network error and offline edits clear stale conflict", async () => {
  const { context, values, setResponse } = client();
  await context.recordUsage("snip");

  setResponse({ ok: false, status: 503 });
  const httpFail = await context.syncUsageNow();
  assert.equal(httpFail.synced, false);
  assert.deepEqual(plain(httpFail.pendingByDay), { "2026-11-24": { snips: 1, looper: 0 } });

  setResponse(() => { throw new Error("offline"); });
  const netFail = await context.syncUsageNow();
  assert.equal(netFail.synced, false);

  // Simulate previous conflict, then user sets a new name while offline -> old conflict must clear
  values.usageNameConflict = "OldTaken";
  await context.setUsageDisplayName("FreshName");
  assert.equal(values.usageNameConflict, undefined);
  assert.equal(values.usageDisplayName, "FreshName");

  // Re-introduce conflict and verify successful flush clears usageNameConflict too
  values.usageNameConflict = "OldTaken";
  setResponse({ ok: true, status: 204 });
  const recovered = await context.syncUsageNow();
  assert.equal(recovered.synced, true);
  assert.equal(values.usageNameConflict, undefined);
  assert.deepEqual(plain(recovered.pendingByDay), {});
  assert.deepEqual(plain(values.usagePendingByDay), {});
});
