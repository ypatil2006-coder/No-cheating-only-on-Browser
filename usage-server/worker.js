const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const ALLOWED_EVENT_KEYS = new Set(["id", "name", "snipCount", "looperCount", "days"]);
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const MAX_PER_DAY = 500;
const MAX_PER_HOUR = 500;

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Access-Control-Expose-Headers": "Date, X-Server-Time",
  "Access-Control-Max-Age": "86400"
};

const utcDay = ts => new Date(ts).toISOString().slice(0, 10);
const utcHour = ts => new Date(ts).toISOString().slice(0, 13);
const parseDayTs = day => Date.parse(`${day}T00:00:00.000Z`);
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

function serverTimeHeaders(serverTime) {
  return Number.isFinite(serverTime) ? { "X-Server-Time": String(serverTime) } : {};
}

function jsonResponse(status, body, serverTime) {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: {
      ...CORS_HEADERS,
      ...serverTimeHeaders(serverTime),
      "Content-Type": "application/json",
      "Cache-Control": "no-store"
    }
  });
}

function emptyResponse(status, serverTime) {
  return new Response(null, {
    status,
    headers: {
      ...CORS_HEADERS,
      ...serverTimeHeaders(serverTime)
    }
  });
}

async function pruneD1(db, time) {
  const hourCutoff = utcHour(time - 48 * HOUR);
  const todayStart = parseDayTs(utcDay(time));
  const userDayCutoff = utcDay(todayStart - 31 * DAY);
  const dailyCutoff = utcDay(todayStart - 90 * DAY);

  await db.batch([
    db.prepare("DELETE FROM user_hours WHERE hour < ?").bind(hourCutoff),
    db.prepare("DELETE FROM user_days WHERE day < ?").bind(userDayCutoff),
    db.prepare("DELETE FROM daily_stats WHERE day < ?").bind(dailyCutoff),
    db.prepare("DELETE FROM daily_active WHERE day < ?").bind(dailyCutoff)
  ]);
}

function buildWindowRanking(rows) {
  const ranked = (rows || []).map((r, idx) => ({
    id: r.id,
    name: r.name,
    lastSeen: Number(r.last_seen || 0),
    snips: Number(r.snips),
    manualSnips: Number(r.manual_snips),
    looperSnips: Number(r.looper_snips),
    rank: idx + 1
  }));
  const byId = new Map(ranked.map(entry => [entry.id, entry]));
  const top10 = ranked.slice(0, 10).map(({ rank, name, snips, manualSnips, looperSnips }) => ({
    rank,
    name,
    snips,
    manualSnips,
    looperSnips
  }));
  return { top10, ranked, byId };
}

function compareRankKeys(aSnips, aSeen, aName, bSnips, bSeen, bName) {
  if (aSnips !== bSnips) return bSnips - aSnips;
  if (aSeen !== bSeen) return bSeen - aSeen;
  return aName < bName ? -1 : aName > bName ? 1 : 0;
}

function resolveWindowRank(ranking, userId, snips, lastSeen, name) {
  if (snips <= 0) return null;
  const cached = ranking?.byId?.get(userId);
  if (cached && cached.snips === snips && cached.lastSeen === lastSeen && cached.name === name) {
    return cached.rank;
  }
  const list = ranking?.ranked || [];
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const entry = list[mid];
    if (compareRankKeys(entry.snips, entry.lastSeen, entry.name, snips, lastSeen, name) < 0) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  const skippedSelf = cached && (cached.rank - 1) < lo ? 1 : 0;
  return lo - skippedSelf + 1;
}

const DAY_LEADERBOARD_SQL = `SELECT u.id, u.name, u.last_seen, SUM(d.snips + d.looper) AS snips,
        SUM(d.snips) AS manual_snips, SUM(d.looper) AS looper_snips
 FROM user_days d
 JOIN users u ON u.id = d.user_id
 WHERE d.day >= ? AND TRIM(u.name) != ''
 GROUP BY u.id
 HAVING snips > 0
 ORDER BY snips DESC, u.last_seen DESC, u.name ASC`;

async function queryLeaderboardSnapshot(db, time) {
  const today = utcDay(time);
  const todayStart = parseDayTs(today);
  const hourCutoff24 = utcHour(time - DAY);
  const dayCutoff7 = utcDay(todayStart - 6 * DAY);
  const dayCutoff30 = utcDay(todayStart - 29 * DAY);

  const [totalsRow, lb24, lb7, lb30, lbLife] = await Promise.all([
    db.prepare("SELECT total_users, total_requests, total_snip_requests, total_looper_requests FROM totals WHERE id = 1").first(),
    db.prepare(
      `SELECT u.id, u.name, u.last_seen, SUM(h.recent_manual + h.recent_looper) AS snips,
              SUM(h.recent_manual) AS manual_snips, SUM(h.recent_looper) AS looper_snips
       FROM user_hours h
       JOIN users u ON u.id = h.user_id
       WHERE h.hour >= ? AND TRIM(u.name) != ''
       GROUP BY u.id
       HAVING snips > 0
       ORDER BY snips DESC, u.last_seen DESC, u.name ASC`
    ).bind(hourCutoff24).all(),
    db.prepare(DAY_LEADERBOARD_SQL).bind(dayCutoff7).all(),
    db.prepare(DAY_LEADERBOARD_SQL).bind(dayCutoff30).all(),
    db.prepare(
      `SELECT id, name, last_seen, lifetime AS snips, manual_snips, looper_snips
       FROM users
       WHERE TRIM(name) != '' AND lifetime > 0
       ORDER BY lifetime DESC, last_seen DESC, name ASC`
    ).all()
  ]);

  const rankings = {
    last24h: buildWindowRanking(lb24.results),
    last7d: buildWindowRanking(lb7.results),
    last30d: buildWindowRanking(lb30.results),
    lifetime: buildWindowRanking(lbLife.results)
  };

  return {
    totalsRow,
    rankings,
    leaderboard: {
      last24h: rankings.last24h.top10,
      last7d: rankings.last7d.top10,
      last30d: rankings.last30d.top10,
      lifetime: rankings.lifetime.top10
    }
  };
}

async function queryUserLeaderboardStatus(db, time, userId, rankings) {
  if (!ID_PATTERN.test(userId || "")) return null;
  const user = await db.prepare(
    "SELECT id, name, last_seen, lifetime, manual_snips, looper_snips FROM users WHERE id = ?"
  ).bind(userId).first();
  if (!user) return null;

  const todayStart = parseDayTs(utcDay(time));
  const hourCutoff24 = utcHour(time - DAY);
  const dayCutoff7 = utcDay(todayStart - 6 * DAY);
  const dayCutoff30 = utcDay(todayStart - 29 * DAY);

  const [my24, my7, my30] = await Promise.all([
    db.prepare(
      "SELECT COALESCE(SUM(recent_manual), 0) AS manual_snips, COALESCE(SUM(recent_looper), 0) AS looper_snips FROM user_hours WHERE user_id = ? AND hour >= ?"
    ).bind(userId, hourCutoff24).first(),
    db.prepare(
      "SELECT COALESCE(SUM(snips), 0) AS manual_snips, COALESCE(SUM(looper), 0) AS looper_snips FROM user_days WHERE user_id = ? AND day >= ?"
    ).bind(userId, dayCutoff7).first(),
    db.prepare(
      "SELECT COALESCE(SUM(snips), 0) AS manual_snips, COALESCE(SUM(looper), 0) AS looper_snips FROM user_days WHERE user_id = ? AND day >= ?"
    ).bind(userId, dayCutoff30).first()
  ]);

  const trimmedName = String(user.name || "").trim();
  const hidden = trimmedName.length === 0;
  const toScore = (m, l) => ({ snips: Number(m || 0) + Number(l || 0), manualSnips: Number(m || 0), looperSnips: Number(l || 0) });
  const scores = {
    last24h: toScore(my24?.manual_snips, my24?.looper_snips),
    last7d: toScore(my7?.manual_snips, my7?.looper_snips),
    last30d: toScore(my30?.manual_snips, my30?.looper_snips),
    lifetime: toScore(user.manual_snips, user.looper_snips)
  };

  if (hidden) {
    return {
      name: "",
      hidden: true,
      last24h: { rank: null, ...scores.last24h },
      last7d: { rank: null, ...scores.last7d },
      last30d: { rank: null, ...scores.last30d },
      lifetime: { rank: null, ...scores.lifetime }
    };
  }

  const lastSeen = Number(user.last_seen || 0);
  return {
    name: trimmedName,
    hidden: false,
    last24h: { rank: resolveWindowRank(rankings?.last24h, userId, scores.last24h.snips, lastSeen, user.name), ...scores.last24h },
    last7d: { rank: resolveWindowRank(rankings?.last7d, userId, scores.last7d.snips, lastSeen, user.name), ...scores.last7d },
    last30d: { rank: resolveWindowRank(rankings?.last30d, userId, scores.last30d.snips, lastSeen, user.name), ...scores.last30d },
    lifetime: { rank: resolveWindowRank(rankings?.lifetime, userId, scores.lifetime.snips, lastSeen, user.name), ...scores.lifetime }
  };
}

export function createWorkerHandler({ now = Date.now } = {}) {
  const LEADERBOARD_CACHE_TTL_MS = 15000;
  let leaderboardCache = null;

  return {
    async fetch(request, env) {
      try {
        if (request.method === "OPTIONS") {
          return new Response(null, { status: 204, headers: CORS_HEADERS });
        }

        const url = new URL(request.url);
        const route = url.pathname;
        const db = env.DB;

        if (request.method === "GET" && route === "/leaderboard") {
          const time = now();
          const targetId = url.searchParams.get("id") || "";
          const cacheBucket = `${utcDay(time)}|${utcHour(time)}`;
          const cacheHit = Boolean(
            leaderboardCache &&
            leaderboardCache.bucket === cacheBucket &&
            time >= leaderboardCache.cachedAt &&
            (time - leaderboardCache.cachedAt) < LEADERBOARD_CACHE_TTL_MS
          );
          const snapshotPromise = cacheHit
            ? Promise.resolve(leaderboardCache.snapshot)
            : queryLeaderboardSnapshot(db, time).then((snapshot) => {
                leaderboardCache = { bucket: cacheBucket, cachedAt: time, snapshot };
                return snapshot;
              });
          const snapshot = await snapshotPromise;
          const me = await queryUserLeaderboardStatus(db, time, targetId, snapshot.rankings);
          return jsonResponse(200, {
            serverTime: time,
            totalUsers: Number(snapshot.totalsRow?.total_users || 0),
            totalRequests: Number(snapshot.totalsRow?.total_requests || 0),
            leaderboard: snapshot.leaderboard,
            me
          }, time);
        }

        if (request.method === "GET" && route === "/stats") {
          if (!env.USAGE_ADMIN_TOKEN || request.headers.get("authorization") !== `Bearer ${env.USAGE_ADMIN_TOKEN}`) {
            return jsonResponse(401, { error: "Unauthorized" });
          }
          const time = now();
          await pruneD1(db, time);
          leaderboardCache = null;

          const today = utcDay(time);
          const todayStart = parseDayTs(today);
          const dayCutoff30 = utcDay(todayStart - 29 * DAY);

          const [counts, snapshot, dailyRows, activeRows, peakRow] = await Promise.all([
            db.prepare(
              `SELECT
                SUM(CASE WHEN last_seen >= ? THEN 1 ELSE 0 END) AS last5Minutes,
                SUM(CASE WHEN last_seen >= ? THEN 1 ELSE 0 END) AS last24Hours,
                SUM(CASE WHEN last_seen >= ? THEN 1 ELSE 0 END) AS last7Days,
                SUM(CASE WHEN last_seen >= ? THEN 1 ELSE 0 END) AS last30Days
               FROM users`
            ).bind(time - 5 * 60 * 1000, time - DAY, time - 7 * DAY, time - 30 * DAY).first(),
            queryLeaderboardSnapshot(db, time),
            db.prepare("SELECT day, requests, snip_requests, looper_requests, new_users FROM daily_stats WHERE day >= ? ORDER BY day ASC").bind(dayCutoff30).all(),
            db.prepare("SELECT day, COUNT(*) AS cnt FROM daily_active WHERE day >= ? GROUP BY day").bind(dayCutoff30).all(),
            db.prepare("SELECT day AS date, requests FROM daily_stats WHERE requests > 0 ORDER BY requests DESC, day DESC LIMIT 1").first()
          ]);
          const { totalsRow, leaderboard } = snapshot;

          const dailyMap = new Map((dailyRows.results || []).map(r => [r.day, r]));
          const activeMap = new Map((activeRows.results || []).map(r => [r.day, Number(r.cnt)]));
          const daily = [];
          let requestsLast7d = 0, requestsLast30d = 0, newUsersLast7d = 0, newUsersLast30d = 0;

          for (let i = 29; i >= 0; i--) {
            const date = utcDay(todayStart - i * DAY);
            const d = dailyMap.get(date);
            const row = {
              date,
              requests: d ? Number(d.requests) : 0,
              snipRequests: d ? Number(d.snip_requests) : 0,
              looperRequests: d ? Number(d.looper_requests) : 0,
              newUsers: d ? Number(d.new_users) : 0,
              activeUsers: activeMap.get(date) || 0
            };
            daily.push(row);
            requestsLast30d += row.requests;
            newUsersLast30d += row.newUsers;
            if (i < 7) {
              requestsLast7d += row.requests;
              newUsersLast7d += row.newUsers;
            }
          }

          const totalUsers = Number(totalsRow?.total_users || 0);
          const totalRequests = Number(totalsRow?.total_requests || 0);
          const todayRow = daily[29];

          return jsonResponse(200, {
            last5Minutes: Number(counts?.last5Minutes || 0),
            last24Hours: Number(counts?.last24Hours || 0),
            last7Days: Number(counts?.last7Days || 0),
            last30Days: Number(counts?.last30Days || 0),
            totalUsers,
            newUsersToday: todayRow.newUsers,
            newUsersLast7d,
            newUsersLast30d,
            totalRequests,
            totalSnipRequests: Number(totalsRow?.total_snip_requests || 0),
            totalLooperRequests: Number(totalsRow?.total_looper_requests || 0),
            requestsToday: todayRow.requests,
            requestsLast7d,
            requestsLast30d,
            avgRequestsPerUser: totalUsers > 0 ? Number((totalRequests / totalUsers).toFixed(2)) : 0,
            peakDay: peakRow ? { date: peakRow.date, requests: Number(peakRow.requests) } : null,
            daily,
            leaderboard
          });
        }

        if (route !== "/event" || request.method !== "POST") {
          return jsonResponse(404, { error: "Not found" });
        }

        const raw = await request.text();
        if (raw.length > 16384) return jsonResponse(413, { error: "Too large" });

        let body;
        try { body = JSON.parse(raw); } catch { return jsonResponse(400, { error: "Invalid event" }); }

        const time = now();
        const today = utcDay(time);
        const parsed = parsePostEvent(body, today);
        if (!parsed) return jsonResponse(400, { error: "Invalid event" });

        if (Math.random() < 0.02) await pruneD1(db, time);
        const { id, hasName, name, dayCounts } = parsed;
        if (hasName && name.length > 0) {
          const taken = await db.prepare(
            "SELECT id FROM users WHERE LOWER(name) = LOWER(?) AND TRIM(name) != '' AND id != ? LIMIT 1"
          ).bind(name, id).first();
          if (taken) {
            return jsonResponse(409, { error: "Username already taken" });
          }
        }
        const todayStart = parseDayTs(today);
        const yesterday = utcDay(todayStart - DAY);
        const hourKey = utcHour(time);
        const hourCutoff24 = utcHour(time - DAY);

        for (let attempt = 0; attempt < 5; attempt++) {
          const [hourStats, existingDays] = await Promise.all([
            db.prepare(
              `SELECT
                COALESCE(SUM(CASE WHEN hour = ? THEN ingested ELSE 0 END), 0) AS hour_ingested,
                COALESCE(SUM(CASE WHEN hour >= ? THEN recent_manual + recent_looper ELSE 0 END), 0) AS recent_24h
               FROM user_hours WHERE user_id = ? AND hour >= ?`
            ).bind(hourKey, hourCutoff24, id, hourCutoff24).first(),
            db.prepare("SELECT day, snips, looper FROM user_days WHERE user_id = ?").bind(id).all()
          ]);

          const dayMap = new Map((existingDays.results || []).map(r => [r.day, Number(r.snips) + Number(r.looper)]));
          let hourlyRemaining = Math.max(0, MAX_PER_HOUR - Number(hourStats?.hour_ingested || 0));
          let recentRemaining = Math.max(0, MAX_PER_DAY - Number(hourStats?.recent_24h || 0));

          const stmts = [
            db.prepare(
              `INSERT INTO daily_stats (day, requests, snip_requests, looper_requests, new_users)
               SELECT ?, 0, 0, 0, 1 WHERE NOT EXISTS(SELECT 1 FROM users WHERE id = ?)
               ON CONFLICT(day) DO UPDATE SET new_users = new_users + excluded.new_users`
            ).bind(today, id),
            db.prepare(
              `UPDATE totals SET total_users = total_users + CASE WHEN EXISTS(SELECT 1 FROM users WHERE id = ?) THEN 0 ELSE 1 END WHERE id = 1`
            ).bind(id),
            hasName
              ? db.prepare(
                  `INSERT INTO users (id, name, first_seen, last_seen, lifetime, manual_snips, looper_snips)
                   VALUES (?, ?, ?, ?, 0, 0, 0)
                   ON CONFLICT(id) DO UPDATE SET last_seen = MAX(users.last_seen, excluded.last_seen), name = excluded.name`
                ).bind(id, name, time, time)
              : db.prepare(
                  `INSERT INTO users (id, name, first_seen, last_seen, lifetime, manual_snips, looper_snips)
                   VALUES (?, '', ?, ?, 0, 0, 0)
                   ON CONFLICT(id) DO UPDATE SET last_seen = MAX(users.last_seen, excluded.last_seen)`
                ).bind(id, time, time)
          ];

          let totalAdded = 0, totalManual = 0, totalLooper = 0;
          let recentManual = 0, recentLooper = 0;

          for (const [dayKey, counts] of Object.entries(dayCounts)) {
            const dayTs = parseDayTs(dayKey);
            if (dayTs < todayStart - 31 * DAY || dayTs > todayStart + DAY) continue;
            const dayRemaining = Math.max(0, MAX_PER_DAY - (dayMap.get(dayKey) || 0));
            const allowed = Math.min(counts.snips + counts.looper, dayRemaining, hourlyRemaining);
            const addSnips = Math.min(counts.snips, allowed);
            const addLooper = Math.min(counts.looper, allowed - addSnips);
            const added = addSnips + addLooper;

            if (added > 0) {
              totalAdded += added;
              totalManual += addSnips;
              totalLooper += addLooper;
              hourlyRemaining -= added;
              if (dayKey >= yesterday) {
                const recentAllowed = Math.min(added, recentRemaining);
                const recSnips = Math.min(addSnips, recentAllowed);
                const recLooper = Math.min(addLooper, recentAllowed - recSnips);
                recentManual += recSnips;
                recentLooper += recLooper;
                recentRemaining -= recSnips + recLooper;
              }
              stmts.push(
                db.prepare(
                  "INSERT INTO user_days (user_id, day, snips, looper) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, day) DO UPDATE SET snips = snips + excluded.snips, looper = looper + excluded.looper"
                ).bind(id, dayKey, addSnips, addLooper),
                db.prepare(
                  "INSERT INTO daily_stats (day, requests, snip_requests, looper_requests, new_users) VALUES (?, ?, ?, ?, 0) ON CONFLICT(day) DO UPDATE SET requests = requests + excluded.requests, snip_requests = snip_requests + excluded.snip_requests, looper_requests = looper_requests + excluded.looper_requests"
                ).bind(dayKey, added, addSnips, addLooper),
                db.prepare("INSERT OR IGNORE INTO daily_active (day, user_id) VALUES (?, ?)").bind(dayKey, id)
              );
            }
          }

          if (totalAdded > 0) {
            stmts.push(
              db.prepare("UPDATE users SET lifetime = lifetime + ?, manual_snips = manual_snips + ?, looper_snips = looper_snips + ? WHERE id = ?")
                .bind(totalAdded, totalManual, totalLooper, id),
              db.prepare(
                "INSERT INTO user_hours (user_id, hour, ingested, recent_manual, recent_looper) VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id, hour) DO UPDATE SET ingested = ingested + excluded.ingested, recent_manual = recent_manual + excluded.recent_manual, recent_looper = recent_looper + excluded.recent_looper"
              ).bind(id, hourKey, totalAdded, recentManual, recentLooper),
              db.prepare(
                "UPDATE totals SET total_requests = total_requests + ?, total_snip_requests = total_snip_requests + ?, total_looper_requests = total_looper_requests + ? WHERE id = 1"
              ).bind(totalAdded, totalManual, totalLooper)
            );
          }

          try {
            await db.batch(stmts);
            leaderboardCache = null;
            return emptyResponse(204, time);
          } catch (batchErr) {
            if (attempt < 4 && /CHECK constraint failed/i.test(batchErr?.message || "")) {
              continue;
            }
            throw batchErr;
          }
        }
      } catch (error) {
        if (/UNIQUE constraint failed.*(?:idx_users_unique_name|users\.name)/i.test(error?.message || "")) {
          return jsonResponse(409, { error: "Username already taken" });
        }
        console.error("Usage worker request failed:", error);
        return jsonResponse(500, { error: "Server error" });
      }
    }
  };
}

export default createWorkerHandler();
