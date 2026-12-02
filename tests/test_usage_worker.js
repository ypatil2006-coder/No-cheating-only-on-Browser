const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

function createMockD1() {
  const sqlite = new DatabaseSync(":memory:");
  const schema = fs.readFileSync(path.join(__dirname, "../usage-server/schema.sql"), "utf8");
  sqlite.exec(schema);

  const makeStmt = (sql, params = []) => ({
    sql,
    params,
    bind(...args) { return makeStmt(sql, args); },
    async first() {
      const row = sqlite.prepare(sql).get(...params);
      return row ?? null;
    },
    async all() {
      const results = sqlite.prepare(sql).all(...params);
      return { results, success: true };
    },
    async run() {
      const info = sqlite.prepare(sql).run(...params);
      return { success: true, meta: { changes: info.changes } };
    }
  });

  let txQueue = Promise.resolve();
  return {
    sqlite,
    prepare(sql) { return makeStmt(sql); },
    batch(stmts) {
      const run = txQueue.then(async () => {
        sqlite.exec("BEGIN");
        try {
          const out = [];
          for (const s of stmts) out.push(await s.run());
          sqlite.exec("COMMIT");
          return out;
        } catch (err) {
          sqlite.exec("ROLLBACK");
          throw err;
        }
      });
      txQueue = run.catch(() => {});
      return run;
    }
  };
}

async function makeHarness(initialNow = Date.UTC(2026, 10, 24, 12, 0, 0)) {
  const { createWorkerHandler } = await import("../usage-server/worker.js");
  const DB = createMockD1();
  let now = initialNow;
  const handler = createWorkerHandler({ now: () => now });
  const env = { DB, USAGE_ADMIN_TOKEN: "worker-secret" };

  const request = async (method, route, body, token) => {
    const headers = {};
    if (token) headers.authorization = `Bearer ${token}`;
    if (body !== undefined && body !== null) headers["content-type"] = "application/json";
    const req = new Request(`https://usage.example.com${route}`, {
      method,
      headers,
      body: body !== undefined && body !== null ? JSON.stringify(body) : undefined
    });
    const res = await handler.fetch(req, env);
    const text = await res.text();
    return {
      status: res.status,
      headers: res.headers,
      json: async () => (text ? JSON.parse(text) : null)
    };
  };

  return {
    DB,
    request,
    stats: async () => (await request("GET", "/stats", null, "worker-secret")).json(),
    advance: ms => { now += ms; }
  };
}

const ID1 = "11111111-1111-4111-8111-111111111111";
const ID2 = "22222222-2222-4222-8222-222222222222";

test("worker handles CORS preflight and auth/validation", async () => {
  const { request } = await makeHarness();

  const preflight = await request("OPTIONS", "/event");
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), "*");

  assert.equal((await request("GET", "/stats")).status, 401);
  assert.equal((await request("POST", "/event", { id: "bad" })).status, 400);
  assert.equal((await request("POST", "/event", { id: ID1, pageUrl: "secret" })).status, 400);
});

test("worker tracks unnamed users, ranks prior stats when name is set, and hides when unset", async () => {
  const { request, stats } = await makeHarness();

  assert.equal((await request("POST", "/event", {
    id: ID1,
    days: {
      "2026-11-24": { snips: 12, looper: 3 },
      "2026-11-20": { snips: 10, looper: 0 },
      "2026-11-01": { snips: 25, looper: 0 }
    }
  })).status, 204);

  assert.equal((await request("POST", "/event", { id: ID2, name: "Bob", snipCount: 4 })).status, 204);

  let s = await stats();
  assert.equal(s.totalUsers, 2);
  assert.equal(s.totalRequests, 54);
  assert.equal(s.leaderboard.lifetime.length, 1);
  assert.equal(s.leaderboard.lifetime[0].name, "Bob");

  // Set name later -> prior 24h/7d/30d/lifetime stats appear on leaderboard
  assert.equal((await request("POST", "/event", {
    id: ID1,
    name: "<i>Alice_01</i>",
    days: {}
  })).status, 204);

  s = await stats();
  assert.equal(s.leaderboard.last24h[0].name, "Alice_01");
  assert.equal(s.leaderboard.last24h[0].snips, 15);
  assert.equal(s.leaderboard.last7d[0].snips, 25);
  assert.equal(s.leaderboard.last30d[0].snips, 50);
  assert.equal(s.leaderboard.lifetime[0].snips, 50);

  // Unset name -> hides from leaderboard without erasing totals
  assert.equal((await request("POST", "/event", { id: ID1, name: "", days: {} })).status, 204);
  s = await stats();
  assert.equal(s.leaderboard.lifetime.length, 1);
  assert.equal(s.leaderboard.lifetime[0].name, "Bob");
  assert.equal(s.totalRequests, 54);
});

test("worker enforces <= 500 per-day cap and <= 500/hr ingestion cap", async () => {
  const { request, stats, advance } = await makeHarness();

  assert.equal((await request("POST", "/event", {
    id: ID1,
    name: "CapUser",
    days: { "2026-11-24": { snips: 400, looper: 200 } }
  })).status, 204);

  let s = await stats();
  assert.equal(s.totalRequests, 500);
  assert.equal(s.leaderboard.last24h[0].snips, 500);

  // Same hour: 0 hourly budget left
  assert.equal((await request("POST", "/event", {
    id: ID1,
    days: { "2026-11-23": { snips: 100, looper: 0 } }
  })).status, 204);
  s = await stats();
  assert.equal(s.totalRequests, 500);

  // Next hour: can ingest for 2026-11-23
  advance(61 * 60 * 1000);
  assert.equal((await request("POST", "/event", {
    id: ID1,
    days: { "2026-11-23": { snips: 150, looper: 0 } }
  })).status, 204);
  s = await stats();
  assert.equal(s.totalRequests, 650);
});

test("worker rejects DELETE /event (404) and prunes old windows on /stats", async () => {
  const { request, stats, advance } = await makeHarness();

  assert.equal((await request("POST", "/event", { id: ID1, name: "One", snipCount: 5 })).status, 204);
  assert.equal((await request("DELETE", "/event", { id: ID1 })).status, 404);

  let s = await stats();
  assert.equal(s.totalUsers, 1);
  assert.equal(s.daily[29].activeUsers, 1);
  assert.equal(s.leaderboard.lifetime.length, 1);

  advance(95 * 24 * 60 * 60 * 1000);
  s = await stats();
  assert.equal(s.last30Days, 0);
  assert.equal(s.totalUsers, 1);
  assert.equal(s.totalRequests, 5);
  assert.equal(s.leaderboard.last30d.length, 0);
  assert.equal(s.leaderboard.lifetime.length, 1);
  assert.equal(s.leaderboard.lifetime[0].snips, 5);
});

const ID3 = "33333333-3333-4333-8333-333333333333";

test("worker enforces case-insensitive unique usernames (409) while allowing self-updates and multiple hidden users", async () => {
  const { request } = await makeHarness();

  assert.equal((await request("POST", "/event", { id: ID1, name: "Alice", snipCount: 5 })).status, 204);

  const dup = await request("POST", "/event", { id: ID2, name: "alice", snipCount: 3 });
  assert.equal(dup.status, 409);
  assert.match((await dup.json()).error, /already taken/i);

  // Same user can re-save / change casing of their own name
  assert.equal((await request("POST", "/event", { id: ID1, name: "alice", days: {} })).status, 204);

  // Multiple users can hide with empty name ""
  assert.equal((await request("POST", "/event", { id: ID1, name: "", days: {} })).status, 204);
  assert.equal((await request("POST", "/event", { id: ID2, name: "", days: {} })).status, 204);

  // After ID1 hides, ID3 can now claim "Alice"
  assert.equal((await request("POST", "/event", { id: ID3, name: "Alice", snipCount: 1 })).status, 204);
});

test("worker public GET /leaderboard returns all 4 windows and caller rank without exposing UUIDs", async () => {
  const { request } = await makeHarness();

  for (let i = 1; i <= 12; i++) {
    const hex = i.toString(16).padStart(2, "0");
    const uid = `00000000-0000-4000-8000-0000000000${hex}`;
    assert.equal((await request("POST", "/event", { id: uid, name: `Player${i}`, snipCount: i * 5 })).status, 204);
  }
  assert.equal((await request("POST", "/event", { id: ID1, name: "", snipCount: 500 })).status, 204);

  const outsideId = "00000000-0000-4000-8000-000000000001";
  const res = await request("GET", `/leaderboard?id=${outsideId}`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.leaderboard.lifetime.length, 10);
  assert.equal(body.leaderboard.lifetime[0].name, "Player12");
  assert.equal(body.me.name, "Player1");
  assert.equal(body.me.hidden, false);
  assert.equal(body.me.lifetime.rank, 12);
  assert.equal(body.me.lifetime.snips, 5);
  assert.equal(JSON.stringify(body).includes(outsideId), false);

  const hiddenRes = await request("GET", `/leaderboard?id=${ID1}`);
  const hiddenBody = await hiddenRes.json();
  assert.equal(hiddenBody.me.hidden, true);
  assert.equal(hiddenBody.me.lifetime.rank, null);
  assert.equal(hiddenBody.me.lifetime.snips, 500);
});

const ID4 = "44444444-4444-4444-8444-444444444444";

test("worker GET /leaderboard is read-only and POST /event prunes lazily while GET /stats always prunes", async () => {
  const { DB, request, stats, advance } = await makeHarness();

  assert.equal((await request("POST", "/event", { id: ID1, name: "OldUser", snipCount: 5 })).status, 204);
  advance(95 * 24 * 60 * 60 * 1000);

  let writeQueries = 0;
  let batchCalls = 0;
  const origPrepare = DB.prepare.bind(DB);
  const origBatch = DB.batch.bind(DB);
  const wrapStmt = stmt => ({
    ...stmt,
    bind(...args) { return wrapStmt(stmt.bind(...args)); },
    async run() {
      if (/^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(stmt.sql)) writeQueries++;
      return stmt.run();
    }
  });
  DB.prepare = sql => wrapStmt(origPrepare(sql));
  DB.batch = async stmts => {
    batchCalls++;
    return origBatch(stmts);
  };

  const lbRes = await request("GET", `/leaderboard?id=${ID1}`);
  assert.equal(lbRes.status, 200);
  assert.equal(writeQueries, 0);
  assert.equal(batchCalls, 0);
  assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS cnt FROM daily_stats WHERE day = '2026-11-24'").get().cnt, 1);

  const origRandom = Math.random;
  try {
    Math.random = () => 0.5;
    assert.equal((await request("POST", "/event", { id: ID2, name: "NewUser", snipCount: 1 })).status, 204);
    assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS cnt FROM daily_stats WHERE day = '2026-11-24'").get().cnt, 1);

    Math.random = () => 0.01;
    assert.equal((await request("POST", "/event", { id: ID2, snipCount: 1 })).status, 204);
    assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS cnt FROM daily_stats WHERE day = '2026-11-24'").get().cnt, 0);
  } finally {
    Math.random = origRandom;
  }

  const s = await stats();
  assert.equal(s.totalUsers, 2);
});

test("worker concurrent first-time POST /event for same UUID avoids fake 409 and double-counting", async () => {
  const { request, stats } = await makeHarness();

  const [r1, r2] = await Promise.all([
    request("POST", "/event", { id: ID1, name: "RaceSame", snipCount: 3 }),
    request("POST", "/event", { id: ID1, name: "RaceSame", snipCount: 4 })
  ]);
  assert.equal(r1.status, 204);
  assert.equal(r2.status, 204);

  const [r3, r4] = await Promise.all([
    request("POST", "/event", { id: ID2, name: "RaceKeep", snipCount: 2 }),
    request("POST", "/event", { id: ID2, snipCount: 5 })
  ]);
  assert.equal(r3.status, 204);
  assert.equal(r4.status, 204);

  const [c1, c2] = await Promise.all([
    request("POST", "/event", { id: ID3, name: "ClashName", snipCount: 1 }),
    request("POST", "/event", { id: ID4, name: "clashname", snipCount: 1 })
  ]);
  assert.deepEqual([c1.status, c2.status].sort((a, b) => a - b), [204, 409]);

  const s = await stats();
  assert.equal(s.totalUsers, 3);
  assert.equal(s.newUsersToday, 3);
  assert.equal(s.totalRequests, 15);
  assert.equal(s.leaderboard.lifetime.find(u => u.name === "RaceSame").snips, 7);
  assert.equal(s.leaderboard.lifetime.find(u => u.name === "RaceKeep").snips, 7);
});

test("worker caps last24h at MAX_PER_DAY across UTC midnight and excludes < yesterday", async () => {
  const { request, stats, advance } = await makeHarness();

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

test("worker enforces 500/hr and 500/day caps atomically under parallel bursts and keeps totalUsers transactional", async () => {
  const { request, stats, DB } = await makeHarness();

  const [b1, b2, b3] = await Promise.all([
    request("POST", "/event", { id: ID1, name: "BurstUser", days: { "2026-11-24": { snips: 400, looper: 0 } } }),
    request("POST", "/event", { id: ID1, days: { "2026-11-24": { snips: 400, looper: 0 } } }),
    request("POST", "/event", { id: ID1, days: { "2026-11-23": { snips: 300, looper: 0 } } })
  ]);
  assert.deepEqual([b1.status, b2.status, b3.status], [204, 204, 204]);

  const s = await stats();
  assert.equal(s.totalUsers, 1);
  assert.equal(s.totalRequests, 500);
  assert.equal(s.leaderboard.lifetime[0].snips, 500);
  const row = DB.sqlite.prepare("SELECT SUM(ingested) AS s FROM user_hours WHERE user_id = ?").get(ID1);
  assert.equal(row.s, 500);

  // Batch failure rolls back new-user row cleanly so totalUsers never drifts
  const origBatch = DB.batch;
  DB.batch = async () => { throw new Error("simulated D1 transient failure"); };
  const failRes = await request("POST", "/event", { id: ID2, name: "FailedBatch", snipCount: 2 });
  assert.equal(failRes.status, 500);
  DB.batch = origBatch;

  const afterFail = await stats();
  assert.equal(afterFail.totalUsers, 1);
  assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS c FROM users WHERE id = ?").get(ID2).c, 0);

  // Retry succeeds cleanly and sets totalUsers = 2
  assert.equal((await request("POST", "/event", { id: ID2, name: "FailedBatch", snipCount: 2 })).status, 204);
  const recovered = await stats();
  assert.equal(recovered.totalUsers, 2);
  assert.equal(recovered.newUsersToday, 2);
  assert.equal(recovered.totalRequests, 502);
});

test("worker caches GET /leaderboard snapshot briefly without full COUNT(*) scans on POST /event", async () => {
  const { request, DB, advance } = await makeHarness();
  const seenSql = [];
  const origPrepare = DB.prepare.bind(DB);
  DB.prepare = (sql) => {
    seenSql.push(sql);
    return origPrepare(sql);
  };

  assert.equal((await request("POST", "/event", { id: ID1, name: "Alice", snipCount: 3 })).status, 204);
  assert.equal(seenSql.some(s => /COUNT\(\*\)\s+FROM\s+users/i.test(s)), false, "POST /event must not scan full users table");

  seenSql.length = 0;
  const firstLb = await (await request("GET", "/leaderboard")).json();
  const firstQueries = seenSql.length;
  assert.ok(firstQueries >= 4);

  seenSql.length = 0;
  advance(5000);
  const cachedLb = await (await request("GET", "/leaderboard")).json();
  assert.equal(cachedLb.totalRequests, firstLb.totalRequests);
  assert.equal(seenSql.length, 0, "repeat GET /leaderboard within TTL should reuse snapshot cache");

  // Mutation immediately invalidates snapshot cache
  assert.equal((await request("POST", "/event", { id: ID1, snipCount: 2 })).status, 204);
  const freshLb = await (await request("GET", "/leaderboard")).json();
  assert.equal(freshLb.totalRequests, 5);
});

test("worker exposes serverTime headers, uses idx_users_public_lifetime index, and resolves tied ranks from cached snapshot without full scans", async () => {
  const initialNow = Date.UTC(2026, 10, 24, 12, 0, 0);
  const { request, DB, advance } = await makeHarness(initialNow);

  const plan = DB.sqlite.prepare(
    "EXPLAIN QUERY PLAN SELECT id, name, last_seen, lifetime AS snips, manual_snips, looper_snips FROM users WHERE TRIM(name) != '' AND lifetime > 0 ORDER BY lifetime DESC, last_seen DESC, name ASC"
  ).all();
  assert.match(plan.map(r => r.detail).join(" "), /USING INDEX idx_users_public_lifetime/);

  const postRes = await request("POST", "/event", { id: ID1, name: "Beta", snipCount: 10 });
  assert.equal(postRes.status, 204);
  assert.equal(postRes.headers.get("x-server-time"), String(initialNow));
  assert.match(postRes.headers.get("access-control-expose-headers") || "", /X-Server-Time/);

  // Same score & same timestamp -> alphabetical tie-breaker (Alpha < Beta)
  assert.equal((await request("POST", "/event", { id: ID2, name: "Alpha", snipCount: 10 })).status, 204);

  // Newer timestamp beats older timestamp on identical score
  advance(5000);
  assert.equal((await request("POST", "/event", { id: ID3, name: "Zeta", snipCount: 10 })).status, 204);

  const lbRes = await request("GET", `/leaderboard?id=${ID1}`);
  const lb = await lbRes.json();
  assert.equal(lb.serverTime, initialNow + 5000);
  assert.equal(lbRes.headers.get("x-server-time"), String(initialNow + 5000));
  assert.deepEqual(lb.leaderboard.lifetime.map(u => u.name), ["Zeta", "Alpha", "Beta"]);
  assert.equal(lb.me.lifetime.rank, 3);

  // Warm cache: GET /leaderboard?id=ID2 should not scan full tables for rank queries
  const seenSql = [];
  const origPrepare = DB.prepare.bind(DB);
  DB.prepare = (sql) => {
    seenSql.push(sql);
    return origPrepare(sql);
  };
  const cachedAlpha = await (await request("GET", `/leaderboard?id=${ID2}`)).json();
  assert.equal(cachedAlpha.me.lifetime.rank, 2);
  assert.equal(seenSql.some(s => /COUNT\(\*\)/i.test(s)), false, "warm caller rank must resolve from cached rankings");
});
