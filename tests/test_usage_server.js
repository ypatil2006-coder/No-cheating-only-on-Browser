const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Readable } = require("node:stream");
const { createUsageServer } = require("../usage-server/server.js");

function makeHarness(t, { initialData, initialNow = Date.UTC(2026, 10, 24, 12, 0, 0) } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-usage-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const dataFile = path.join(dir, "usage.json");
  if (initialData !== undefined) {
    fs.writeFileSync(dataFile, JSON.stringify(initialData));
  }
  let now = initialNow;
  const server = createUsageServer({ dataFile, adminToken: "test-secret", now: () => now });
  const request = (method, route, body, token) => new Promise(resolve => {
    const req = Readable.from(body !== undefined && body !== null ? [JSON.stringify(body)] : []);
    req.method = method;
    req.url = route;
    req.headers = token ? { authorization: `Bearer ${token}` } : {};
    const res = {
      status: 0,
      writeHead(status) { this.status = status; },
      end(raw) { resolve({ status: this.status, json: async () => (raw ? JSON.parse(raw) : null) }); }
    };
    server.emit("request", req, res);
  });
  return {
    dataFile,
    request,
    stats: async () => (await request("GET", "/stats", null, "test-secret")).json(),
    advance: ms => { now += ms; },
    getNow: () => now
  };
}

const ID1 = "11111111-1111-4111-8111-111111111111";
const ID2 = "22222222-2222-4222-8222-222222222222";
const ID3 = "33333333-3333-4333-8333-333333333333";

test("auto-migrates legacy { [id]: timestamp } data on startup", async (t) => {
  const baseNow = Date.UTC(2026, 10, 24, 12, 0, 0);
  const { stats, dataFile } = makeHarness(t, {
    initialNow: baseNow,
    initialData: {
      [ID1]: baseNow - 2 * 60 * 1000,
      [ID2]: baseNow - 2 * 24 * 60 * 60 * 1000,
      "not-a-uuid": baseNow
    }
  });
  const s = await stats();
  assert.equal(s.last5Minutes, 1);
  assert.equal(s.last24Hours, 1);
  assert.equal(s.last7Days, 2);
  assert.equal(s.last30Days, 2);
  assert.equal(s.totalUsers, 2);
  assert.equal(s.totalRequests, 2);
  assert.equal(s.totalSnipRequests, 2);
  assert.equal(s.totalLooperRequests, 0);

  const saved = JSON.parse(fs.readFileSync(dataFile, "utf8"));
  assert.ok(saved.users && saved.daily && saved.totals);
  assert.equal(saved.users[ID1].lifetime, 1);
  assert.equal(saved.users[ID1].name, "");
});

test("validates auth, UUID v4, unknown keys, and counts legacy/direct events", async (t) => {
  const { request, stats, advance } = makeHarness(t);

  assert.equal((await request("GET", "/stats")).status, 401);
  assert.equal((await request("POST", "/event", { id: "bad" })).status, 400);
  assert.equal((await request("POST", "/event", { id: ID1, pageUrl: "secret" })).status, 400);
  assert.equal((await request("POST", "/event", { id: ID1, snipCount: -1 })).status, 400);

  assert.equal((await request("POST", "/event", { id: ID1 })).status, 204);
  assert.equal((await request("POST", "/event", { id: ID1, snipCount: 2, looperCount: 3 })).status, 204);

  advance(6 * 60 * 1000);
  assert.equal((await request("POST", "/event", { id: ID2, snipCount: 1, looperCount: 0 })).status, 204);

  const s = await stats();
  assert.equal(s.last5Minutes, 1);
  assert.equal(s.last24Hours, 2);
  assert.equal(s.last7Days, 2);
  assert.equal(s.last30Days, 2);
  assert.equal(s.totalUsers, 2);
  assert.equal(s.newUsersToday, 2);
  assert.equal(s.totalRequests, 7);
  assert.equal(s.totalSnipRequests, 4);
  assert.equal(s.totalLooperRequests, 3);
  assert.equal(s.requestsToday, 7);
  assert.equal(s.avgRequestsPerUser, 3.5);
  assert.deepEqual(s.peakDay, { date: "2026-11-24", requests: 7 });
  assert.equal(s.daily.length, 30);
  assert.equal(s.daily[29].date, "2026-11-24");
  assert.equal(s.daily[29].activeUsers, 2);
  assert.equal(s.daily[28].requests, 0);
});

test("tracks unnamed users, ranks prior stats when name is set, and hides when unset", async (t) => {
  const { request, stats, advance } = makeHarness(t);

  // Unnamed user accumulates snips across days
  assert.equal((await request("POST", "/event", {
    id: ID1,
    days: {
      "2026-11-24": { snips: 10, looper: 5 },
      "2026-11-20": { snips: 20, looper: 0 },
      "2026-11-01": { snips: 30, looper: 0 }
    }
  })).status, 204);

  // Named user with fewer snips
  assert.equal((await request("POST", "/event", {
    id: ID2,
    name: "<b>Bob_99!@#</b>",
    snipCount: 5,
    looperCount: 0
  })).status, 204);

  let s = await stats();
  assert.equal(s.leaderboard.lifetime.length, 1);
  assert.equal(s.leaderboard.lifetime[0].name, "Bob_99");
  assert.equal(s.leaderboard.lifetime[0].snips, 5);

  // Unnamed user sets name later (with empty days: {}) -> prior stats immediately appear on all 4 windows
  assert.equal((await request("POST", "/event", {
    id: ID1,
    name: "  Alice <script>alert(1)</script> ExtraLongNameBeyond24 ",
    days: {}
  })).status, 204);

  s = await stats();
  assert.equal(s.leaderboard.last24h[0].name, "Alice alert1 ExtraLongNa");
  assert.equal(s.leaderboard.last24h[0].snips, 15);
  assert.equal(s.leaderboard.last7d[0].snips, 35);
  assert.equal(s.leaderboard.last30d[0].snips, 65);
  assert.equal(s.leaderboard.lifetime[0].snips, 65);

  // Clearing name hides user without erasing history or totals
  assert.equal((await request("POST", "/event", { id: ID1, name: "", days: {} })).status, 204);
  s = await stats();
  assert.equal(s.leaderboard.lifetime.length, 1);
  assert.equal(s.leaderboard.lifetime[0].name, "Bob_99");
  assert.equal(s.totalRequests, 70);

  // Re-setting name brings history back
  advance(1000);
  assert.equal((await request("POST", "/event", { id: ID1, name: "Alice" })).status, 204);
  s = await stats();
  assert.equal(s.leaderboard.lifetime[0].name, "Alice");
  assert.equal(s.leaderboard.lifetime[0].snips, 65);
});

test("enforces <= 500 per-day cap and <= 500/hr ingestion cap per UUID", async (t) => {
  const { request, stats, advance } = makeHarness(t);

  // Single day capped at 500
  assert.equal((await request("POST", "/event", {
    id: ID1,
    name: "CapUser",
    days: {
      "2026-11-24": { snips: 400, looper: 250 }
    }
  })).status, 204);

  let s = await stats();
  assert.equal(s.totalRequests, 500);
  assert.equal(s.leaderboard.last24h[0].snips, 500);

  // Same hour: 0 hourly budget left even for another day
  assert.equal((await request("POST", "/event", {
    id: ID1,
    days: {
      "2026-11-23": { snips: 100, looper: 0 }
    }
  })).status, 204);
  s = await stats();
  assert.equal(s.totalRequests, 500);

  // Next hour: can ingest up to 500 for a different day, but 2026-11-24 remains capped at 500
  advance(61 * 60 * 1000);
  assert.equal((await request("POST", "/event", {
    id: ID1,
    days: {
      "2026-11-24": { snips: 50, looper: 0 },
      "2026-11-23": { snips: 200, looper: 0 }
    }
  })).status, 204);
  s = await stats();
  assert.equal(s.totalRequests, 700);
  assert.equal(s.leaderboard.last7d[0].snips, 700);
});

test("rejects DELETE /event (404) and keeps GET /leaderboard read-only without rewriting disk", async (t) => {
  const { request, stats, advance, dataFile } = makeHarness(t);

  assert.equal((await request("POST", "/event", { id: ID1, name: "One", snipCount: 3 })).status, 204);
  assert.equal((await request("DELETE", "/event", { id: ID1 })).status, 404);

  advance(95 * 24 * 60 * 60 * 1000);
  const beforeDisk = fs.readFileSync(dataFile, "utf8");
  const lbRes = await request("GET", `/leaderboard?id=${ID1}`);
  assert.equal(lbRes.status, 200);
  const lb = await lbRes.json();
  assert.ok(Number.isFinite(lb.serverTime));
  assert.equal(fs.readFileSync(dataFile, "utf8"), beforeDisk, "GET /leaderboard must not prune or write disk");

  const s = await stats();
  assert.equal(s.totalUsers, 1);
  assert.equal(s.leaderboard.lifetime[0].name, "One");
});

test("prunes hourly > 48h, user.days > 31d, daily > 90d while preserving totals and lifetime", async (t) => {
  const { request, stats, advance, dataFile } = makeHarness(t);

  assert.equal((await request("POST", "/event", { id: ID1, name: "Veteran", snipCount: 10, looperCount: 5 })).status, 204);

  advance(95 * 24 * 60 * 60 * 1000);
  const s = await stats();
  assert.equal(s.last5Minutes, 0);
  assert.equal(s.last24Hours, 0);
  assert.equal(s.last7Days, 0);
  assert.equal(s.last30Days, 0);
  assert.equal(s.totalUsers, 1);
  assert.equal(s.totalRequests, 15);
  assert.equal(s.leaderboard.last24h.length, 0);
  assert.equal(s.leaderboard.last7d.length, 0);
  assert.equal(s.leaderboard.last30d.length, 0);
  assert.equal(s.leaderboard.lifetime.length, 1);
  assert.equal(s.leaderboard.lifetime[0].snips, 15);

  const saved = JSON.parse(fs.readFileSync(dataFile, "utf8"));
  assert.deepEqual(saved.users[ID1].hourly, {});
  assert.deepEqual(saved.users[ID1].days, {});
  assert.deepEqual(saved.daily, {});
});

test("leaderboard returns Top 10 sorted descending", async (t) => {
  const { request, stats } = makeHarness(t);
  for (let i = 1; i <= 12; i++) {
    const hex = i.toString(16).padStart(2, "0");
    const id = `00000000-0000-4000-8000-0000000000${hex}`;
    assert.equal((await request("POST", "/event", { id, name: `User${i}`, snipCount: i * 10 })).status, 204);
  }
  const s = await stats();
  assert.equal(s.leaderboard.lifetime.length, 10);
  assert.equal(s.leaderboard.lifetime[0].name, "User12");
  assert.equal(s.leaderboard.lifetime[0].snips, 120);
  assert.equal(s.leaderboard.lifetime[9].name, "User3");
  assert.equal(s.leaderboard.lifetime[9].snips, 30);
});

test("rejects duplicate display names case-insensitively with 409 and serves public GET /leaderboard with caller rank", async (t) => {
  const { request } = makeHarness(t);

  for (let i = 1; i <= 11; i++) {
    const hex = i.toString(16).padStart(2, "0");
    const uid = `00000000-0000-4000-8000-0000000000${hex}`;
    assert.equal((await request("POST", "/event", { id: uid, name: `Player${i}`, snipCount: i * 10 })).status, 204);
  }

  const dup = await request("POST", "/event", { id: ID1, name: "player11", snipCount: 5 });
  assert.equal(dup.status, 409);
  assert.match((await dup.json()).error, /already taken/i);

  // Self-update preserves ownership, clearing to "" allows others
  assert.equal((await request("POST", "/event", { id: "00000000-0000-4000-8000-00000000000b", name: "player11", days: {} })).status, 204);
  assert.equal((await request("POST", "/event", { id: ID2, name: "", snipCount: 500 })).status, 204);

  const outsideId = "00000000-0000-4000-8000-000000000001";
  const res = await request("GET", `/leaderboard?id=${outsideId}`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.leaderboard.lifetime.length, 10);
  assert.equal(body.me.name, "Player1");
  assert.equal(body.me.lifetime.rank, 11);
  assert.equal(body.me.lifetime.snips, 10);
  assert.equal(JSON.stringify(body).includes(outsideId), false);

  const hiddenBody = await (await request("GET", `/leaderboard?id=${ID2}`)).json();
  assert.equal(hiddenBody.me.hidden, true);
  assert.equal(hiddenBody.me.lifetime.rank, null);
  assert.equal(hiddenBody.me.lifetime.snips, 500);
});

test("caps last24h at MAX_PER_DAY across UTC midnight and excludes < yesterday", async (t) => {
  const { request, stats, advance } = makeHarness(t);

  assert.equal((await request("POST", "/event", {
    id: ID1,
    name: "MidnightCap",
    days: {
      "2026-11-23": { snips: 400, looper: 0 },
      "2026-11-22": { snips: 100, looper: 0 }
    }
  })).status, 204);

  advance(61 * 60 * 1000);
  assert.equal((await request("POST", "/event", {
    id: ID1,
    days: { "2026-11-24": { snips: 300, looper: 0 } }
  })).status, 204);

  const s = await stats();
  assert.equal(s.leaderboard.last24h[0].snips, 500);
  assert.equal(s.leaderboard.last7d[0].snips, 800);

  const lb = await (await request("GET", `/leaderboard?id=${ID1}`)).json();
  assert.equal(lb.me.last24h.snips, 500);
  assert.equal(lb.me.last7d.snips, 800);
});

test("serializes concurrent async saves without .tmp races and preserves unique activeIds array on disk", async (t) => {
  const { request, dataFile } = makeHarness(t);

  const results = await Promise.all([
    request("POST", "/event", { id: ID1, name: "User1", snipCount: 2 }),
    request("POST", "/event", { id: ID1, snipCount: 3 }),
    request("POST", "/event", { id: ID2, name: "User2", snipCount: 4 }),
    request("POST", "/event", { id: ID2, looperCount: 1 }),
    request("POST", "/event", { id: ID3, name: "User3", snipCount: 5 }),
    request("POST", "/event", { id: ID1, snipCount: 1 })
  ]);
  for (const r of results) assert.equal(r.status, 204);

  assert.equal(fs.existsSync(`${dataFile}.tmp`), false);
  let saved = JSON.parse(fs.readFileSync(dataFile, "utf8"));
  assert.equal(saved.totals.totalUsers, 3);
  assert.equal(saved.totals.totalRequests, 16);
  assert.deepEqual([...saved.daily["2026-11-24"].activeIds].sort(), [ID1, ID2, ID3].sort());
});
