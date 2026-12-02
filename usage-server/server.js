const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const ALLOWED_EVENT_KEYS = new Set(["id", "name", "snipCount", "looperCount", "days"]);
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const MAX_PER_DAY = 500;
const MAX_PER_HOUR = 500;

const utcDay = ts => new Date(ts).toISOString().slice(0, 10);
const utcHour = ts => new Date(ts).toISOString().slice(0, 13);
const parseDayTs = day => Date.parse(`${day}T00:00:00.000Z`);
const parseHourTs = hour => Date.parse(`${hour}:00:00.000Z`);
const isPlainObject = v => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const isNonNegInt = v => Number.isSafeInteger(v) && v >= 0;

function sanitizeName(raw) {
  return String(raw)
    .replace(/[\x00-\x1f\x7f]/g, "")
    .replace(/<[^>]*>/g, "")
    .replace(/[^a-zA-Z0-9 _.-]/g, "")
    .trim()
    .slice(0, 24)
    .trim();
}

function emptyStore() {
  return {
    users: {},
    daily: {},
    totals: { totalUsers: 0, totalRequests: 0, totalSnipRequests: 0, totalLooperRequests: 0 }
  };
}

function ensureDaily(data, day) {
  if (!data.daily[day]) {
    data.daily[day] = { requests: 0, snipRequests: 0, looperRequests: 0, newUsers: 0, activeIds: [] };
  }
  return data.daily[day];
}

function loadOrMigrate(dataFile) {
  if (!fs.existsSync(dataFile)) return { data: emptyStore(), migrated: false };
  const parsed = JSON.parse(fs.readFileSync(dataFile, "utf8"));
  if (isPlainObject(parsed) && isPlainObject(parsed.users) && isPlainObject(parsed.daily) && isPlainObject(parsed.totals)) {
    return { data: parsed, migrated: false };
  }
  const data = emptyStore();
  if (isPlainObject(parsed)) {
    for (const [id, seen] of Object.entries(parsed)) {
      if (!ID_PATTERN.test(id) || !Number.isFinite(seen)) continue;
      const day = utcDay(seen);
      data.users[id] = {
        name: "",
        firstSeen: seen,
        lastSeen: seen,
        lifetime: 1,
        manualSnips: 1,
        looperSnips: 0,
        hourly: {},
        days: { [day]: { snips: 1, looper: 0 } }
      };
      const d = ensureDaily(data, day);
      d.requests += 1;
      d.snipRequests += 1;
      d.newUsers += 1;
      d.activeIds.push(id);
      data.totals.totalUsers += 1;
      data.totals.totalRequests += 1;
      data.totals.totalSnipRequests += 1;
    }
  }
  return { data, migrated: true };
}

function parsePostEvent(body, today) {
  if (!isPlainObject(body) || !ID_PATTERN.test(body.id || "")) return null;
  const keys = Object.keys(body);
  if (keys.some(k => !ALLOWED_EVENT_KEYS.has(k))) return null;
  if (body.name !== undefined && typeof body.name !== "string") return null;

  const hasName = Object.prototype.hasOwnProperty.call(body, "name");
  const name = hasName ? sanitizeName(body.name) : undefined;
  const dayCounts = {};

  if (body.days !== undefined) {
    if (body.snipCount !== undefined || body.looperCount !== undefined || !isPlainObject(body.days)) return null;
    for (const [day, entry] of Object.entries(body.days)) {
      if (!DAY_PATTERN.test(day) || !Number.isFinite(parseDayTs(day)) || !isPlainObject(entry)) return null;
      const entryKeys = Object.keys(entry);
      if (entryKeys.some(k => k !== "snips" && k !== "looper")) return null;
      const snips = entry.snips === undefined ? 0 : entry.snips;
      const looper = entry.looper === undefined ? 0 : entry.looper;
      if (!isNonNegInt(snips) || !isNonNegInt(looper)) return null;
      dayCounts[day] = { snips, looper };
    }
  } else if (body.snipCount !== undefined || body.looperCount !== undefined) {
    const snips = body.snipCount === undefined ? 0 : body.snipCount;
    const looper = body.looperCount === undefined ? 0 : body.looperCount;
    if (!isNonNegInt(snips) || !isNonNegInt(looper)) return null;
    dayCounts[today] = { snips, looper };
  } else if (keys.length === 1) {
    dayCounts[today] = { snips: 1, looper: 0 };
  }

  return { id: body.id, hasName, name, dayCounts };
}

function createUsageServer({ dataFile, adminToken, now = Date.now }) {
  if (!dataFile || !adminToken) throw new Error("dataFile and adminToken are required");
  const loaded = loadOrMigrate(dataFile);
  const data = loaded.data;

  // shortcut: single-node JSON store up to ~2k users; use worker.js + D1 above that
  let writeQueue = Promise.resolve();
  function save() {
    const payload = JSON.stringify(data);
    const write = writeQueue.then(async () => {
      await fs.promises.mkdir(path.dirname(dataFile), { recursive: true });
      const temp = `${dataFile}.tmp`;
      await fs.promises.writeFile(temp, payload, { mode: 0o600 });
      await fs.promises.rename(temp, dataFile);
    });
    writeQueue = write.catch(() => {});
    return write;
  }

  const activeSets = new Map();
  function getActiveSet(day, d) {
    let set = activeSets.get(day);
    if (!set) {
      set = new Set(d.activeIds);
      activeSets.set(day, set);
    }
    return set;
  }

  if (loaded.migrated) {
    save().catch(err => console.error("Usage server migration save failed:", err));
  }

  async function prune(time) {
    let changed = false;
    const hourCutoff = time - 48 * HOUR;
    const todayStart = parseDayTs(utcDay(time));
    const userDayCutoff = todayStart - 31 * DAY;
    const dailyCutoff = todayStart - 90 * DAY;

    for (const user of Object.values(data.users)) {
      for (const h of Object.keys(user.hourly)) {
        if (parseHourTs(h) < hourCutoff) { delete user.hourly[h]; changed = true; }
      }
      for (const d of Object.keys(user.days)) {
        if (parseDayTs(d) < userDayCutoff) { delete user.days[d]; changed = true; }
      }
    }
    for (const d of Object.keys(data.daily)) {
      if (parseDayTs(d) < dailyCutoff) { delete data.daily[d]; activeSets.delete(d); changed = true; }
    }
    if (changed) await save();
  }

  function buildWindowScores(time) {
    const todayStart = parseDayTs(utcDay(time));
    const hourCutoff24 = time - DAY;
    const dayCutoff7 = todayStart - 6 * DAY;
    const dayCutoff30 = todayStart - 29 * DAY;

    const sumDays = (u, cutoff) => {
      let manualSnips = 0, looperSnips = 0;
      for (const [d, val] of Object.entries(u.days)) {
        if (parseDayTs(d) >= cutoff) {
          manualSnips += val.snips;
          looperSnips += val.looper;
        }
      }
      return { snips: manualSnips + looperSnips, manualSnips, looperSnips };
    };

    const sumHours = u => {
      let manualSnips = 0, looperSnips = 0;
      for (const [h, val] of Object.entries(u.hourly)) {
        if (parseHourTs(h) >= hourCutoff24) {
          manualSnips += val.recentManual;
          looperSnips += val.recentLooper;
        }
      }
      return { snips: manualSnips + looperSnips, manualSnips, looperSnips };
    };

    return {
      last24h: sumHours,
      last7d: u => sumDays(u, dayCutoff7),
      last30d: u => sumDays(u, dayCutoff30),
      lifetime: u => ({ snips: u.lifetime, manualSnips: u.manualSnips, looperSnips: u.looperSnips })
    };
  }

  function rankUsers(userEntries, scoreFn, targetId = null) {
    const sorted = userEntries
      .filter(([, u]) => u.name.trim().length > 0)
      .map(([uid, u]) => {
        const s = scoreFn(u);
        return { uid, name: u.name, snips: s.snips, manualSnips: s.manualSnips, looperSnips: s.looperSnips, lastSeen: u.lastSeen };
      })
      .filter(entry => entry.snips > 0)
      .sort((a, b) => b.snips - a.snips || b.lastSeen - a.lastSeen || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

    const top10 = sorted
      .slice(0, 10)
      .map(({ name, snips, manualSnips, looperSnips }, idx) => ({ rank: idx + 1, name, snips, manualSnips, looperSnips }));

    const foundIdx = targetId ? sorted.findIndex(e => e.uid === targetId) : -1;
    return { top10, myRank: foundIdx === -1 ? null : foundIdx + 1 };
  }

  function buildLeaderboardPayload(time, targetId = "") {
    const userEntries = Object.entries(data.users);
    const fns = buildWindowScores(time);
    const validTarget = ID_PATTERN.test(targetId) && data.users[targetId] ? targetId : null;
    const w24 = rankUsers(userEntries, fns.last24h, validTarget);
    const w7 = rankUsers(userEntries, fns.last7d, validTarget);
    const w30 = rankUsers(userEntries, fns.last30d, validTarget);
    const wLife = rankUsers(userEntries, fns.lifetime, validTarget);

    let me = null;
    if (validTarget) {
      const u = data.users[validTarget];
      const trimmedName = u.name.trim();
      me = {
        name: trimmedName,
        hidden: trimmedName.length === 0,
        last24h: { rank: w24.myRank, ...fns.last24h(u) },
        last7d: { rank: w7.myRank, ...fns.last7d(u) },
        last30d: { rank: w30.myRank, ...fns.last30d(u) },
        lifetime: { rank: wLife.myRank, ...fns.lifetime(u) }
      };
    }

    return {
      serverTime: time,
      totalUsers: data.totals.totalUsers,
      totalRequests: data.totals.totalRequests,
      leaderboard: {
        last24h: w24.top10,
        last7d: w7.top10,
        last30d: w30.top10,
        lifetime: wLife.top10
      },
      me
    };
  }

  function buildStats(time) {
    const today = utcDay(time);
    const todayStart = parseDayTs(today);
    const users = Object.values(data.users);

    let last5Minutes = 0, last24Hours = 0, last7Days = 0, last30Days = 0;
    for (const u of users) {
      if (u.lastSeen >= time - 5 * 60 * 1000) last5Minutes++;
      if (u.lastSeen >= time - DAY) last24Hours++;
      if (u.lastSeen >= time - 7 * DAY) last7Days++;
      if (u.lastSeen >= time - 30 * DAY) last30Days++;
    }

    const daily = [];
    let requestsLast7d = 0, requestsLast30d = 0, newUsersLast7d = 0, newUsersLast30d = 0;
    for (let i = 29; i >= 0; i--) {
      const date = utcDay(todayStart - i * DAY);
      const d = data.daily[date];
      const row = {
        date,
        requests: d ? d.requests : 0,
        snipRequests: d ? d.snipRequests : 0,
        looperRequests: d ? d.looperRequests : 0,
        newUsers: d ? d.newUsers : 0,
        activeUsers: d ? d.activeIds.length : 0
      };
      daily.push(row);
      requestsLast30d += row.requests;
      newUsersLast30d += row.newUsers;
      if (i < 7) {
        requestsLast7d += row.requests;
        newUsersLast7d += row.newUsers;
      }
    }

    let peakDay = null;
    for (const [date, d] of Object.entries(data.daily)) {
      if (d.requests > 0 && (!peakDay || d.requests > peakDay.requests)) {
        peakDay = { date, requests: d.requests };
      }
    }

    const todayStats = data.daily[today];
    const { totalUsers, totalRequests, totalSnipRequests, totalLooperRequests } = data.totals;
    const { leaderboard } = buildLeaderboardPayload(time);

    return {
      last5Minutes,
      last24Hours,
      last7Days,
      last30Days,
      totalUsers,
      newUsersToday: todayStats ? todayStats.newUsers : 0,
      newUsersLast7d,
      newUsersLast30d,
      totalRequests,
      totalSnipRequests,
      totalLooperRequests,
      requestsToday: todayStats ? todayStats.requests : 0,
      requestsLast7d,
      requestsLast30d,
      avgRequestsPerUser: totalUsers > 0 ? Number((totalRequests / totalUsers).toFixed(2)) : 0,
      peakDay,
      daily,
      leaderboard
    };
  }

  function reply(res, status, body, serverTime = now()) {
    res.writeHead(status, {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "Access-Control-Expose-Headers": "Date, X-Server-Time",
      "X-Server-Time": String(serverTime)
    });
    res.end(body === undefined ? "" : JSON.stringify(body));
  }

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://localhost");
      const route = url.pathname;
      if (req.method === "GET" && route === "/leaderboard") {
        const time = now();
        return reply(res, 200, buildLeaderboardPayload(time, url.searchParams.get("id") || ""), time);
      }
      if (req.method === "GET" && route === "/stats") {
        if (req.headers.authorization !== `Bearer ${adminToken}`) return reply(res, 401, { error: "Unauthorized" });
        const time = now();
        await prune(time);
        await writeQueue;
        return reply(res, 200, buildStats(time), time);
      }
      if (route !== "/event" || req.method !== "POST") return reply(res, 404, { error: "Not found" });

      let raw = "";
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 16384) return reply(res, 413, { error: "Too large" });
      }
      let body;
      try { body = JSON.parse(raw); } catch { return reply(res, 400, { error: "Invalid event" }); }

      const time = now();
      const today = utcDay(time);
      const parsed = parsePostEvent(body, today);
      if (!parsed) return reply(res, 400, { error: "Invalid event" });

      await prune(time);
      const { id, hasName, name, dayCounts } = parsed;
      if (hasName && name.length > 0) {
        const lower = name.toLowerCase();
        const taken = Object.entries(data.users).some(
          ([uid, existing]) => uid !== id && existing.name.trim().toLowerCase() === lower
        );
        if (taken) {
          return reply(res, 409, { error: "Username already taken" });
        }
      }
      let user = data.users[id];
      if (!user) {
        user = { name: "", firstSeen: time, lastSeen: time, lifetime: 0, manualSnips: 0, looperSnips: 0, hourly: {}, days: {} };
        data.users[id] = user;
        data.totals.totalUsers += 1;
        ensureDaily(data, today).newUsers += 1;
      }
      user.lastSeen = time;
      if (hasName) user.name = name;

      const todayStart = parseDayTs(today);
      const yesterday = utcDay(todayStart - DAY);
      const hourKey = utcHour(time);
      const hourCutoff24 = time - DAY;
      let existing24h = 0;
      for (const [h, val] of Object.entries(user.hourly)) {
        if (parseHourTs(h) >= hourCutoff24) existing24h += val.recentManual + val.recentLooper;
      }
      if (!user.hourly[hourKey]) {
        user.hourly[hourKey] = { ingested: 0, recentManual: 0, recentLooper: 0 };
      }
      const hourEntry = user.hourly[hourKey];
      let hourlyRemaining = Math.max(0, MAX_PER_HOUR - hourEntry.ingested);
      let recentRemaining = Math.max(0, MAX_PER_DAY - existing24h);

      for (const [dayKey, counts] of Object.entries(dayCounts)) {
        const dayTs = parseDayTs(dayKey);
        if (dayTs < todayStart - 31 * DAY || dayTs > todayStart + DAY) continue;
        if (!user.days[dayKey]) user.days[dayKey] = { snips: 0, looper: 0 };
        const userDay = user.days[dayKey];
        const dayRemaining = Math.max(0, MAX_PER_DAY - (userDay.snips + userDay.looper));
        const allowed = Math.min(counts.snips + counts.looper, dayRemaining, hourlyRemaining);
        const addSnips = Math.min(counts.snips, allowed);
        const addLooper = Math.min(counts.looper, allowed - addSnips);
        const added = addSnips + addLooper;

        if (added > 0) {
          userDay.snips += addSnips;
          userDay.looper += addLooper;
          user.lifetime += added;
          user.manualSnips += addSnips;
          user.looperSnips += addLooper;
          hourEntry.ingested += added;
          hourlyRemaining -= added;
          if (dayKey >= yesterday) {
            const recentAllowed = Math.min(added, recentRemaining);
            const recSnips = Math.min(addSnips, recentAllowed);
            const recLooper = Math.min(addLooper, recentAllowed - recSnips);
            hourEntry.recentManual += recSnips;
            hourEntry.recentLooper += recLooper;
            recentRemaining -= recSnips + recLooper;
          }
          const d = ensureDaily(data, dayKey);
          d.requests += added;
          d.snipRequests += addSnips;
          d.looperRequests += addLooper;
          const activeSet = getActiveSet(dayKey, d);
          if (!activeSet.has(id)) {
            activeSet.add(id);
            d.activeIds.push(id);
          }
          data.totals.totalRequests += added;
          data.totals.totalSnipRequests += addSnips;
          data.totals.totalLooperRequests += addLooper;
        }
      }

      await save();
      return reply(res, 204);
    } catch (error) {
      console.error("Usage server request failed:", error);
      return reply(res, 500, { error: "Server error" });
    }
  });
}

if (require.main === module) {
  const server = createUsageServer({
    dataFile: process.env.USAGE_DATA_FILE || path.join(__dirname, "usage-data.json"),
    adminToken: process.env.USAGE_ADMIN_TOKEN
  });
  const host = process.env.HOST || "127.0.0.1";
  const port = Number(process.env.PORT || 8787);
  server.listen(port, host, () => console.log(`Usage server listening on ${host}:${port}`));
}

module.exports = { createUsageServer };
