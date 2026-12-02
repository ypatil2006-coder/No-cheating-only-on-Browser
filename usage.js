const USAGE_RESET_HOUR = 4;
const USAGE_ALARM_NAME = "hs-usage-daily-sync";
const USAGE_CLOUD_OFFSET_KEY = "usageCloudTimeOffsetMs";
let usageInFlight = null;
let usageQueue = Promise.resolve();
let usageSyncQueue = Promise.resolve();

function enqueueUsageOp(task) {
  const result = usageQueue.then(task);
  usageQueue = result.catch(() => {});
  return result;
}

function enqueueUsageSync(task) {
  const result = usageSyncQueue.then(task);
  usageSyncQueue = result.catch(() => {});
  return result;
}

function normalizeCloudOffset(raw) {
  return typeof raw === "number" && Number.isFinite(raw) ? Math.round(raw) : 0;
}

function getCloudNow(localTs = Date.now(), offsetMs = 0) {
  return localTs + normalizeCloudOffset(offsetMs);
}

function getLogicalDayKey(cloudTs = Date.now()) {
  const shifted = new Date(cloudTs - USAGE_RESET_HOUR * 60 * 60 * 1000);
  return shifted.toISOString().slice(0, 10);
}

function getNextResetTimestamp(localTs = Date.now(), offsetMs = 0) {
  const offset = normalizeCloudOffset(offsetMs);
  const cloudNow = getCloudNow(localTs, offset);
  const nextCloud = new Date(cloudNow);
  nextCloud.setUTCHours(USAGE_RESET_HOUR, 0, 0, 0);
  if (nextCloud.getTime() <= cloudNow) {
    nextCloud.setUTCDate(nextCloud.getUTCDate() + 1);
  }
  return nextCloud.getTime() - offset;
}

function getLatestResetBoundary(cloudTs = Date.now()) {
  const boundary = new Date(cloudTs);
  boundary.setUTCHours(USAGE_RESET_HOUR, 0, 0, 0);
  if (boundary.getTime() > cloudTs) {
    boundary.setUTCDate(boundary.getUTCDate() - 1);
  }
  return boundary.getTime();
}

function sanitizeUsageDisplayName(name) {
  return String(name ?? "")
    .trim()
    .replace(/[^a-zA-Z0-9 _.-]/g, "")
    .slice(0, 24)
    .trim();
}

async function scheduleDailyUsageAlarm(explicitOffsetMs) {
  if (typeof chrome === "undefined" || !chrome.alarms || !chrome.alarms.create) return;
  let offsetMs = normalizeCloudOffset(explicitOffsetMs);
  if (explicitOffsetMs === undefined && chrome.storage?.local?.get) {
    try {
      const data = await chrome.storage.local.get([USAGE_CLOUD_OFFSET_KEY]);
      offsetMs = normalizeCloudOffset(data?.[USAGE_CLOUD_OFFSET_KEY]);
    } catch (e) {}
  }
  chrome.alarms.create(USAGE_ALARM_NAME, {
    when: getNextResetTimestamp(Date.now(), offsetMs),
    periodInMinutes: 1440
  });
}

function makeUsageError(message, extra = {}) {
  const err = new Error(message);
  return Object.assign(err, extra);
}

function extractServerTimestamp(response, payload) {
  if (Number.isFinite(payload?.serverTime) && payload.serverTime > 0) {
    return Math.round(payload.serverTime);
  }
  const headerVal = response?.headers?.get?.("x-server-time");
  if (headerVal !== null && headerVal !== undefined && /^\d+$/.test(String(headerVal).trim())) {
    const num = Number(headerVal);
    if (Number.isFinite(num) && num > 0) return num;
  }
  const dateHeader = response?.headers?.get?.("date");
  if (dateHeader) {
    const parsed = Date.parse(dateHeader);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return null;
}

async function syncCloudClockFromResponse(response, payload, reqStartedAt, reqFinishedAt) {
  const cloudMs = extractServerTimestamp(response, payload);
  if (!cloudMs) return null;
  const localMid = Math.round((reqStartedAt + reqFinishedAt) / 2);
  const rawOffset = Math.round(cloudMs - localMid);
  const offset = Math.abs(rawOffset) < 1000 ? 0 : rawOffset;
  const resync = await enqueueUsageOp(async () => {
    const data = await chrome.storage.local.get([USAGE_CLOUD_OFFSET_KEY]);
    const hasPrev = typeof data?.[USAGE_CLOUD_OFFSET_KEY] === "number" && Number.isFinite(data[USAGE_CLOUD_OFFSET_KEY]);
    const prev = normalizeCloudOffset(data?.[USAGE_CLOUD_OFFSET_KEY]);
    if (!hasPrev || Math.abs(offset - prev) >= 1000) {
      await chrome.storage.local.set({ [USAGE_CLOUD_OFFSET_KEY]: offset });
      return { changedAlarm: !hasPrev || Math.abs(offset - prev) >= 60000, offset };
    }
    return { changedAlarm: false, offset: prev };
  });
  if (resync.changedAlarm) {
    await scheduleDailyUsageAlarm(resync.offset);
  }
  return cloudMs;
}

async function syncUsageDisplayNameWithServer(id, sanitized) {
  const reqStartedAt = Date.now();
  const response = await fetch(`${USAGE_ENDPOINT.replace(/\/$/, "")}/event`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(5000),
    body: JSON.stringify({ id, name: sanitized, days: {} })
  });
  const reqFinishedAt = Date.now();
  if (response.status === 409) {
    throw makeUsageError("This username has already been taken. Please choose another.", { taken: true });
  }
  if (response.ok) {
    await syncCloudClockFromResponse(response, null, reqStartedAt, reqFinishedAt);
  }
  return { synced: response.ok };
}

function setUsageDisplayName(name) {
  return enqueueUsageSync(async () => {
    const sanitized = sanitizeUsageDisplayName(name);
    const id = await enqueueUsageOp(async () => {
      const data = await chrome.storage.local.get(["usageId"]);
      if (!USAGE_ENDPOINT) {
        await chrome.storage.local.set({
          usageDisplayName: sanitized,
          usageNameDirty: true
        });
        await chrome.storage.local.remove(["usageNameConflict"]);
        return null;
      }
      const nextId = data.usageId || crypto.randomUUID();
      if (!data.usageId) await chrome.storage.local.set({ usageId: nextId });
      return nextId;
    });
    if (!id) return { displayName: sanitized, synced: false };

    let synced = false;
    try {
      ({ synced } = await syncUsageDisplayNameWithServer(id, sanitized));
    } catch (error) {
      if (error.taken) throw error;
    }

    await enqueueUsageOp(async () => {
      await chrome.storage.local.set({
        usageDisplayName: sanitized,
        ...(synced ? {} : { usageNameDirty: true })
      });
      await chrome.storage.local.remove(synced ? ["usageNameDirty", "usageNameConflict"] : ["usageNameConflict"]);
    });
    return { displayName: sanitized, synced };
  });
}

async function recordUsage(source = "snip", delta = 1) {
  const needsCatchUp = await enqueueUsageOp(async () => {
    const data = await chrome.storage.local.get([
      "usageTodayStats",
      "usagePendingByDay",
      "usageLastSyncAt",
      USAGE_CLOUD_OFFSET_KEY
    ]);
    const cloudNow = getCloudNow(Date.now(), data[USAGE_CLOUD_OFFSET_KEY]);
    const dayKey = getLogicalDayKey(cloudNow);
    const count = Number.isFinite(delta) && delta > 0 ? Math.floor(delta) : 1;
    const kind = source === "looper" ? "looper" : "snips";

    const prevToday = data.usageTodayStats;
    const todayStats = (prevToday && prevToday.day === dayKey)
      ? { day: dayKey, snips: prevToday.snips || 0, looper: prevToday.looper || 0 }
      : { day: dayKey, snips: 0, looper: 0 };
    todayStats[kind] += count;

    const pending = { ...(data.usagePendingByDay || {}) };
    const dayEntry = pending[dayKey]
      ? { snips: pending[dayKey].snips || 0, looper: pending[dayKey].looper || 0 }
      : { snips: 0, looper: 0 };
    dayEntry[kind] += count;
    pending[dayKey] = dayEntry;

    await chrome.storage.local.set({
      usageTodayStats: todayStats,
      usagePendingByDay: pending
    });

    const hasOlderPending = Object.keys(pending).some(day => day < dayKey);
    const missedReset = typeof data.usageLastSyncAt === "number" && data.usageLastSyncAt < getLatestResetBoundary(cloudNow);
    return hasOlderPending || missedReset;
  });

  if (needsCatchUp) {
    await flushUsageEvents();
  }
}

function flushUsageEvents(options = {}) {
  if (usageInFlight && !options.force) return usageInFlight;
  const run = enqueueUsageSync(() => performFlushUsageEvents(options)).finally(() => {
    if (usageInFlight === run) usageInFlight = null;
  });
  usageInFlight = run;
  return run;
}

async function performFlushUsageEvents({ force = false, registerIfEmpty = false } = {}) {
  if (!USAGE_ENDPOINT) return { synced: false };
  const prep = await enqueueUsageOp(async () => {
    const data = await chrome.storage.local.get([
      "usageId",
      "usageDisplayName",
      "usagePendingByDay",
      "usageNameDirty",
      USAGE_CLOUD_OFFSET_KEY
    ]);
    const offsetMs = normalizeCloudOffset(data?.[USAGE_CLOUD_OFFSET_KEY]);

    const pending = data.usagePendingByDay || {};
    const days = {};
    for (const [dayKey, counts] of Object.entries(pending)) {
      const snips = counts?.snips || 0;
      const looper = counts?.looper || 0;
      if (snips > 0 || looper > 0) {
        days[dayKey] = { snips, looper };
      }
    }

    const dayKeys = Object.keys(days);
    if (dayKeys.length === 0 && !data.usageNameDirty && !registerIfEmpty) {
      if (force) await chrome.storage.local.set({ usageLastSyncAt: getCloudNow(Date.now(), offsetMs) });
      return { skipped: true };
    }

    const id = data.usageId || crypto.randomUUID();
    if (!data.usageId) await chrome.storage.local.set({ usageId: id });
    return {
      skipped: false,
      id,
      name: sanitizeUsageDisplayName(data.usageDisplayName || ""),
      days,
      dayKeys,
      offsetMs
    };
  });
  if (!prep || prep.skipped) return { synced: true, skipped: true };

  let { id, name, days, dayKeys, offsetMs } = prep;
  const endpointUrl = `${USAGE_ENDPOINT.replace(/\/$/, "")}/event`;
  let recordedConflict = false;

  try {
    let reqStartedAt = Date.now();
    let response = await fetch(endpointUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(5000),
      body: JSON.stringify({ id, name, days })
    });
    let reqFinishedAt = Date.now();
    if (response.status === 409 && name) {
      recordedConflict = true;
      await enqueueUsageOp(async () => {
        await chrome.storage.local.set({ usageDisplayName: "", usageNameConflict: name });
        await chrome.storage.local.remove(["usageNameDirty"]);
      });
      name = "";
      reqStartedAt = Date.now();
      response = await fetch(endpointUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(5000),
        body: JSON.stringify({ id, name: "", days })
      });
      reqFinishedAt = Date.now();
    }
    if (!response.ok) return { synced: false };

    const cloudMs = await syncCloudClockFromResponse(response, null, reqStartedAt, reqFinishedAt);
    const syncedAt = cloudMs ?? getCloudNow(reqFinishedAt, offsetMs);

    await enqueueUsageOp(async () => {
      const latest = await chrome.storage.local.get(["usagePendingByDay", "usageDisplayName"]);
      const remaining = { ...(latest.usagePendingByDay || {}) };
      for (const dayKey of dayKeys) {
        const cur = remaining[dayKey];
        if (!cur) continue;
        const snipsLeft = Math.max(0, (cur.snips || 0) - days[dayKey].snips);
        const looperLeft = Math.max(0, (cur.looper || 0) - days[dayKey].looper);
        if (snipsLeft === 0 && looperLeft === 0) {
          delete remaining[dayKey];
        } else {
          remaining[dayKey] = { snips: snipsLeft, looper: looperLeft };
        }
      }
      await chrome.storage.local.set({
        usagePendingByDay: remaining,
        usageLastSyncAt: syncedAt
      });
      if (sanitizeUsageDisplayName(latest.usageDisplayName || "") === name) {
        await chrome.storage.local.remove(recordedConflict ? ["usageNameDirty"] : ["usageNameDirty", "usageNameConflict"]);
      }
    });
    return { synced: true };
  } catch (error) {
    // Keep pending days locally so they flush on next alarm or catch-up.
    return { synced: false };
  }
}

async function syncUsageNow() {
  const flushResult = await flushUsageEvents({ force: true, registerIfEmpty: true });
  const summary = await getUsageSummary();
  return { ...summary, synced: Boolean(flushResult?.synced) };
}

async function fetchUsageLeaderboard() {
  if (!USAGE_ENDPOINT) return { ok: true, configured: false };
  const data = await chrome.storage.local.get(["usageId"]);
  const baseUrl = `${USAGE_ENDPOINT.replace(/\/$/, "")}/leaderboard`;
  const query = data.usageId
    ? `?id=${encodeURIComponent(data.usageId)}`
    : "";
  const reqStartedAt = Date.now();
  const response = await fetch(`${baseUrl}${query}`, {
    method: "GET",
    signal: AbortSignal.timeout(5000)
  });
  const reqFinishedAt = Date.now();
  if (!response.ok) {
    throw new Error(`Leaderboard fetch failed (HTTP ${response.status})`);
  }
  const payload = await response.json();
  await syncCloudClockFromResponse(response, payload, reqStartedAt, reqFinishedAt);
  return { ok: true, configured: true, ...payload };
}

async function getUsageSummary() {
  const data = await chrome.storage.local.get([
    "usageDisplayName",
    "usageTodayStats",
    "usagePendingByDay",
    "usageLastSyncAt",
    "usageNameDirty",
    "usageNameConflict",
    USAGE_CLOUD_OFFSET_KEY
  ]);
  const cloudOffsetMs = normalizeCloudOffset(data[USAGE_CLOUD_OFFSET_KEY]);
  const dayKey = getLogicalDayKey(getCloudNow(Date.now(), cloudOffsetMs));
  const prevToday = data.usageTodayStats;
  const todayStats = (prevToday && prevToday.day === dayKey)
    ? { day: dayKey, snips: prevToday.snips || 0, looper: prevToday.looper || 0 }
    : { day: dayKey, snips: 0, looper: 0 };
  return {
    usageDisplayName: data.usageDisplayName || "",
    todayStats,
    pendingByDay: data.usagePendingByDay || {},
    lastSyncAt: data.usageLastSyncAt || null,
    usageNameDirty: Boolean(data.usageNameDirty),
    usageNameConflict: data.usageNameConflict || "",
    cloudOffsetMs,
    configured: Boolean(USAGE_ENDPOINT)
  };
}
