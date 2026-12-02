#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const START_MARKER = "<!-- USAGE_STATS_START -->";
const END_MARKER = "<!-- USAGE_STATS_END -->";
const DAY_MS = 24 * 60 * 60 * 1000;

function stripControlChars(str) {
  return String(str ?? "").replace(/[\x00-\x1f\x7f]/g, " ");
}

function escapeXml(str) {
  return stripControlChars(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeMarkdown(str) {
  return stripControlChars(str)
    .trim()
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/([\\|*_\[\]()#+\-!`])/g, "\\$1");
}

function utcDateKey(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

function toNum(val) {
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

function formatNum(val) {
  return Math.round(toNum(val)).toLocaleString("en-US");
}

function normalizeLeaderboardList(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((item) => item && typeof item === "object" && String(item.name ?? item.displayName ?? "").trim() !== "")
    .slice(0, 10)
    .map((item) => {
      const manualSnips = toNum(item.manualSnips);
      const looperSnips = toNum(item.looperSnips);
      const snips = item.snips !== undefined ? toNum(item.snips) : manualSnips + looperSnips;
      return {
        name: String(item.name ?? item.displayName).trim(),
        snips,
        manualSnips: item.manualSnips !== undefined ? manualSnips : null,
        looperSnips: item.looperSnips !== undefined ? looperSnips : null
      };
    });
}

function normalizeStats(raw = {}, nowMs = Date.now()) {
  const src = raw && typeof raw === "object" ? raw : {};
  const byDate = new Map();
  if (Array.isArray(src.daily)) {
    for (const d of src.daily) {
      if (!d || typeof d.date !== "string") continue;
      byDate.set(d.date, {
        date: d.date,
        requests: toNum(d.requests),
        snipRequests: toNum(d.snipRequests),
        looperRequests: toNum(d.looperRequests),
        newUsers: toNum(d.newUsers),
        activeUsers: toNum(d.activeUsers)
      });
    }
  }

  const endDayMs = Date.UTC(
    new Date(nowMs).getUTCFullYear(),
    new Date(nowMs).getUTCMonth(),
    new Date(nowMs).getUTCDate()
  );
  const daily = [];
  for (let i = 29; i >= 0; i--) {
    const key = utcDateKey(endDayMs - i * DAY_MS);
    daily.push(byDate.get(key) || {
      date: key,
      requests: 0,
      snipRequests: 0,
      looperRequests: 0,
      newUsers: 0,
      activeUsers: 0
    });
  }

  const lb = src.leaderboard && typeof src.leaderboard === "object" ? src.leaderboard : {};
  const peakDay = src.peakDay && typeof src.peakDay === "object" && src.peakDay.date
    ? { date: String(src.peakDay.date), requests: toNum(src.peakDay.requests) }
    : null;

  return {
    last5Minutes: toNum(src.last5Minutes),
    last24Hours: toNum(src.last24Hours),
    last7Days: toNum(src.last7Days),
    last30Days: toNum(src.last30Days),
    totalUsers: toNum(src.totalUsers),
    newUsersToday: toNum(src.newUsersToday),
    newUsersLast7d: toNum(src.newUsersLast7d),
    newUsersLast30d: toNum(src.newUsersLast30d),
    totalRequests: toNum(src.totalRequests),
    totalSnipRequests: toNum(src.totalSnipRequests),
    totalLooperRequests: toNum(src.totalLooperRequests),
    requestsToday: toNum(src.requestsToday),
    requestsLast7d: toNum(src.requestsLast7d),
    requestsLast30d: toNum(src.requestsLast30d),
    avgRequestsPerUser: Number.isFinite(Number(src.avgRequestsPerUser)) ? Number(src.avgRequestsPerUser) : 0,
    peakDay,
    daily,
    leaderboard: {
      last24h: normalizeLeaderboardList(lb.last24h),
      last7d: normalizeLeaderboardList(lb.last7d),
      last30d: normalizeLeaderboardList(lb.last30d),
      lifetime: normalizeLeaderboardList(lb.lifetime)
    }
  };
}

function niceAxisMax(rawMax, intervals = 4) {
  const safeMax = Number.isFinite(rawMax) && rawMax > 0 ? rawMax : 0;
  const neededStep = Math.max(1, safeMax / intervals);
  const exp = Math.floor(Math.log10(neededStep));
  const mag = 10 ** exp;
  const norm = neededStep / mag;
  const candidates = exp === 0 ? [1, 2, 3, 5, 10] : [1, 2, 2.5, 5, 10];
  const mult = candidates.find((c) => norm <= c) || 10;
  return Math.round(mult * mag) * intervals;
}

function renderSvg(statsInput, nowMs = Date.now()) {
  const s = statsInput && Array.isArray(statsInput.daily) && statsInput.daily.length === 30
    ? statsInput
    : normalizeStats(statsInput, nowMs);

  const W = 900;
  const H = 440;
  const updatedStr = `${utcDateKey(nowMs)} UTC`;
  const peakText = s.peakDay && s.peakDay.requests > 0
    ? `Peak: ${formatNum(s.peakDay.requests)} (${s.peakDay.date})`
    : "Peak: —";

  // KPI Cards (5 cards across 860px: x=20..880, gap=12 -> width=162.4)
  const cardY = 58;
  const cardH = 82;
  const cardW = 162;
  const cardGap = 12.5;
  const totalSplit = s.totalSnipRequests + s.totalLooperRequests;
  const snipPct = totalSplit > 0 ? Math.round((s.totalSnipRequests / totalSplit) * 100) : 50;
  const looperPct = totalSplit > 0 ? 100 - snipPct : 50;

  const kpis = [
    {
      label: "Total Requests",
      value: formatNum(s.totalRequests),
      sub: `Today: ${formatNum(s.requestsToday)} · 7d: ${formatNum(s.requestsLast7d)}`
    },
    {
      label: "Total Users",
      value: formatNum(s.totalUsers),
      sub: `Avg: ${s.avgRequestsPerUser.toFixed(1)} req/user`
    },
    {
      label: "New Users (7d/Today)",
      value: `+${formatNum(s.newUsersLast7d)}`,
      sub: `Today: +${formatNum(s.newUsersToday)} · 30d: +${formatNum(s.newUsersLast30d)}`
    },
    {
      label: "Active Users (24h/30d)",
      value: `${formatNum(s.last24Hours)} / ${formatNum(s.last30Days)}`,
      sub: `7d: ${formatNum(s.last7Days)} · 5m: ${formatNum(s.last5Minutes)}`
    },
    {
      label: "Manual Snips vs Looper",
      value: `${formatNum(s.totalSnipRequests)} / ${formatNum(s.totalLooperRequests)}`,
      sub: totalSplit > 0 ? `${snipPct}% Manual · ${looperPct}% Looper` : "No snips recorded yet",
      splitBar: true
    }
  ];

  const cardsSvg = kpis.map((k, idx) => {
    const x = 20 + idx * (cardW + cardGap);
    const barSvg = k.splitBar
      ? `<rect x="${x + 12}" y="${cardY + 67}" width="${cardW - 24}" height="5" rx="2.5" class="bar-looper"/>` +
        `<rect x="${x + 12}" y="${cardY + 67}" width="${((cardW - 24) * snipPct / 100).toFixed(1)}" height="5" rx="2.5" class="bar-manual"/>`
      : "";
    return [
      `<g>`,
      `  <rect x="${x.toFixed(1)}" y="${cardY}" width="${cardW}" height="${cardH}" rx="10" class="card"/>`,
      `  <text x="${(x + 12).toFixed(1)}" y="${cardY + 21}" class="kpi-label">${escapeXml(k.label)}</text>`,
      `  <text x="${(x + 12).toFixed(1)}" y="${cardY + 46}" class="kpi-value">${escapeXml(k.value)}</text>`,
      `  <text x="${(x + 12).toFixed(1)}" y="${cardY + 63}" class="kpi-sub">${escapeXml(k.sub)}</text>`,
      barSvg ? `  ${barSvg}` : "",
      `</g>`
    ].filter(Boolean).join("\n");
  }).join("\n");

  // Chart area
  const chartX = 62;
  const chartY = 198;
  const chartW = 776;
  const chartH = 190;
  const rawMaxReq = Math.max(0, ...s.daily.map((d) => Math.max(d.requests, d.snipRequests + d.looperRequests)));
  const rawMaxNew = Math.max(0, ...s.daily.map((d) => d.newUsers));
  const maxReq = niceAxisMax(rawMaxReq, 4);
  const maxNew = niceAxisMax(rawMaxNew, 4);
  const hasAnyData = s.daily.some((d) => d.requests > 0 || d.newUsers > 0);

  // Horizontal grid lines (4 uniform integer intervals; dual left/right Y-axes)
  const gridLines = [0, 0.25, 0.5, 0.75, 1].map((ratio) => {
    const y = chartY + chartH - ratio * chartH;
    const reqVal = Math.round(maxReq * ratio);
    const newVal = Math.round(maxNew * ratio);
    return [
      `<line x1="${chartX}" y1="${y.toFixed(1)}" x2="${chartX + chartW}" y2="${y.toFixed(1)}" class="grid-line"/>`,
      `<text x="${chartX - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" class="axis-label">${escapeXml(formatNum(reqVal))}</text>`,
      `<text x="${chartX + chartW + 8}" y="${(y + 4).toFixed(1)}" text-anchor="start" class="axis-label-new">${escapeXml(formatNum(newVal))}</text>`
    ].join("\n");
  }).join("\n");

  const slotW = chartW / 30;
  const barW = Math.max(8, slotW * 0.62);
  const newUserPoints = [];

  const barsSvg = s.daily.map((d, i) => {
    const cx = chartX + i * slotW + slotW / 2;
    const bx = cx - barW / 2;
    const totalReq = Math.max(d.requests, d.snipRequests + d.looperRequests);
    const manual = d.snipRequests > 0 || d.looperRequests > 0 ? d.snipRequests : d.requests;
    const looper = d.looperRequests;

    const totalH = (totalReq / maxReq) * chartH;
    const manualH = (manual / maxReq) * chartH;
    const looperH = (looper / maxReq) * chartH;

    const yManual = chartY + chartH - manualH;
    const yLooper = yManual - looperH;

    const ny = chartY + chartH - (d.newUsers / maxNew) * chartH;
    newUserPoints.push(`${cx.toFixed(1)},${ny.toFixed(1)}`);

    const parts = [];
    if (manualH > 0) {
      parts.push(`<rect x="${bx.toFixed(1)}" y="${yManual.toFixed(1)}" width="${barW.toFixed(1)}" height="${manualH.toFixed(1)}" rx="2" class="bar-manual"><title>${escapeXml(`${d.date}: ${totalReq} requests (${manual} manual, ${looper} looper), +${d.newUsers} new users`)}</title></rect>`);
    }
    if (looperH > 0) {
      parts.push(`<rect x="${bx.toFixed(1)}" y="${yLooper.toFixed(1)}" width="${barW.toFixed(1)}" height="${looperH.toFixed(1)}" rx="2" class="bar-looper"><title>${escapeXml(`${d.date}: ${looper} looper requests`)}</title></rect>`);
    }
    if (manualH === 0 && looperH === 0 && totalH > 0) {
      parts.push(`<rect x="${bx.toFixed(1)}" y="${(chartY + chartH - totalH).toFixed(1)}" width="${barW.toFixed(1)}" height="${totalH.toFixed(1)}" rx="2" class="bar-manual"/>`);
    }

    if (i === 0 || i === 29 || i % 5 === 0) {
      parts.push(`<text x="${cx.toFixed(1)}" y="${chartY + chartH + 18}" text-anchor="middle" class="axis-label">${escapeXml(d.date.slice(5))}</text>`);
    }
    return parts.join("\n");
  }).join("\n");

  const trendLineSvg = `<polyline fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" class="trend-new" points="${newUserPoints.join(" ")}"/>` +
    newUserPoints.map((pt, idx) => {
      const [px, py] = pt.split(",");
      return `<circle cx="${px}" cy="${py}" r="2.8" class="dot-new"><title>${escapeXml(`${s.daily[idx].date}: +${s.daily[idx].newUsers} new users`)}</title></circle>`;
    }).join("");

  const emptyOverlay = hasAnyData
    ? ""
    : `<text x="${chartX + chartW / 2}" y="${chartY + chartH / 2}" text-anchor="middle" class="empty-note">Waiting for first 4:00 AM UTC daily sync — zero-state preview</text>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-labelledby="hs-graph-title hs-graph-desc">
  <title id="hs-graph-title">Homework Solver 30-Day Usage &amp; Activity</title>
  <desc id="hs-graph-desc">KPI summary and 30-day daily requests and new users chart.</desc>
  <style>
    :root {
      --bg: #ffffff;
      --card: #f6f8fa;
      --border: #d0d7de;
      --text: #1f2328;
      --muted: #656d76;
      --grid: #eaeef2;
      --manual: #c2591b;
      --looper: #0969da;
      --new-users: #1a7f37;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #0d1117;
        --card: #161b22;
        --border: #30363d;
        --text: #e6edf3;
        --muted: #8b949e;
        --grid: #21262d;
        --manual: #f59e0b;
        --looper: #58a6ff;
        --new-users: #3fb950;
      }
    }
    .bg { fill: var(--bg); stroke: var(--border); stroke-width: 1; }
    .card { fill: var(--card); stroke: var(--border); stroke-width: 1; }
    .title { font: 700 17px -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif; fill: var(--text); }
    .subtitle { font: 500 11.5px -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif; fill: var(--muted); }
    .kpi-label { font: 600 10.5px -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif; fill: var(--muted); }
    .kpi-value { font: 700 18px -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif; fill: var(--text); }
    .kpi-sub { font: 500 10px -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif; fill: var(--muted); }
    .section-title { font: 600 12.5px -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif; fill: var(--text); }
    .axis-label { font: 500 10.5px -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif; fill: var(--muted); }
    .axis-label-new { font: 600 10.5px -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif; fill: var(--new-users); }
    .axis-caption { font: 600 9.5px -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif; fill: var(--muted); }
    .axis-caption-new { font: 600 9.5px -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif; fill: var(--new-users); }
    .grid-line { stroke: var(--grid); stroke-width: 1; }
    .bar-manual { fill: var(--manual); }
    .bar-looper { fill: var(--looper); }
    .trend-new { stroke: var(--new-users); }
    .dot-new { fill: var(--new-users); }
    .empty-note { font: 600 12.5px -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif; fill: var(--muted); }
  </style>
  <rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="12" class="bg"/>
  <text x="20" y="32" class="title">Homework Solver — 30-Day Usage &amp; Activity</text>
  <text x="${W - 20}" y="32" text-anchor="end" class="subtitle">${escapeXml(peakText)} · Updated ${escapeXml(updatedStr)}</text>
  ${cardsSvg}
  <text x="20" y="166" class="section-title">Daily Requests &amp; New Users (Last 30 UTC Days)</text>
  <g transform="translate(556, 156)">
    <rect x="0" y="0" width="10" height="10" rx="2" class="bar-manual"/>
    <text x="15" y="9" class="axis-label">Manual Snips</text>
    <rect x="102" y="0" width="10" height="10" rx="2" class="bar-looper"/>
    <text x="117" y="9" class="axis-label">Looper</text>
    <line x1="174" y1="5" x2="190" y2="5" stroke-width="2.2" class="trend-new"/>
    <circle cx="182" cy="5" r="2.8" class="dot-new"/>
    <text x="195" y="9" class="axis-label">New Users</text>
  </g>
  <text x="${chartX - 8}" y="${chartY - 14}" text-anchor="end" class="axis-caption">Requests</text>
  <text x="${W - 20}" y="${chartY - 14}" text-anchor="end" class="axis-caption-new">New Users</text>
  ${gridLines}
  ${barsSvg}
  ${trendLineSvg}
  ${emptyOverlay}
</svg>
`;
}

function renderLeaderboardTable(title, entries) {
  const lines = [`#### ${title}`, ""];
  if (!entries || entries.length === 0) {
    lines.push("_No players with a display name in this window yet._", "");
    return lines.join("\n");
  }
  lines.push("| Rank | Display Name | Total Snips | Manual | Looper |");
  lines.push("| :---: | :--- | ---: | ---: | ---: |");
  entries.slice(0, 10).forEach((entry, idx) => {
    const rank = idx === 0 ? "🥇 1" : idx === 1 ? "🥈 2" : idx === 2 ? "🥉 3" : String(idx + 1);
    const safeName = escapeMarkdown(entry.name);
    const manual = entry.manualSnips !== null ? formatNum(entry.manualSnips) : "—";
    const looper = entry.looperSnips !== null ? formatNum(entry.looperSnips) : "—";
    lines.push(`| ${rank} | ${safeName} | ${formatNum(entry.snips)} | ${manual} | ${looper} |`);
  });
  lines.push("");
  return lines.join("\n");
}

function renderMarkdownStats(statsInput, nowMs = Date.now()) {
  const s = statsInput && Array.isArray(statsInput.daily) && statsInput.daily.length === 30
    ? statsInput
    : normalizeStats(statsInput, nowMs);

  const peakStr = s.peakDay && s.peakDay.requests > 0
    ? `${formatNum(s.peakDay.requests)} (${escapeMarkdown(s.peakDay.date)})`
    : "—";

  const summary = [
    `**Live Summary** *(Updated ${utcDateKey(nowMs)} UTC)*`,
    "",
    "| Total Requests | Manual Snips | Looper Solves | Total Users | Active (24h / 7d / 30d) | Avg / User | Peak Day |",
    "| ---: | ---: | ---: | ---: | :---: | ---: | :---: |",
    `| ${formatNum(s.totalRequests)} | ${formatNum(s.totalSnipRequests)} | ${formatNum(s.totalLooperRequests)} | ${formatNum(s.totalUsers)} | ${formatNum(s.last24Hours)} / ${formatNum(s.last7Days)} / ${formatNum(s.last30Days)} | ${s.avgRequestsPerUser.toFixed(1)} | ${peakStr} |`,
    "",
    "### 🏆 Top-10 Snip Leaderboard",
    "",
    "> All installations contribute anonymous aggregate counts automatically; only users who set a Display Name in **Settings → 🏆 Leaderboard** appear below. Clearing your Display Name (**Stay Anonymous**) hides you from all tables.",
    ""
  ].join("\n");

  const tables = [
    renderLeaderboardTable("⚡ Last 24 Hours", s.leaderboard.last24h),
    renderLeaderboardTable("📅 Last 7 Days (1 Week)", s.leaderboard.last7d),
    renderLeaderboardTable("🗓️ Last 30 Days", s.leaderboard.last30d),
    renderLeaderboardTable("🏆 Lifetime", s.leaderboard.lifetime)
  ].join("\n");

  return `${summary}\n${tables}`.trim();
}

function updateReadmeContent(readmeText, statsMarkdown) {
  const startIdx = readmeText.indexOf(START_MARKER);
  const endIdx = readmeText.indexOf(END_MARKER);
  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) {
    throw new Error(`README.md must contain ${START_MARKER} and ${END_MARKER} markers`);
  }
  const before = readmeText.slice(0, startIdx + START_MARKER.length);
  const after = readmeText.slice(endIdx);
  return `${before}\n${statsMarkdown}\n${after}`;
}

function parseArgs(argv) {
  const args = {
    input: null,
    svg: path.join(process.cwd(), "assets", "usage-graph.svg"),
    readme: path.join(process.cwd(), "README.md"),
    now: Date.now()
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--input" && argv[i + 1]) args.input = argv[++i];
    else if (arg === "--svg" && argv[i + 1]) args.svg = argv[++i];
    else if (arg === "--readme" && argv[i + 1]) args.readme = argv[++i];
    else if (arg === "--now" && argv[i + 1]) {
      const rawNow = argv[++i];
      const parsed = /^\d+$/.test(rawNow) ? Number(rawNow) : Date.parse(rawNow);
      if (Number.isFinite(parsed)) args.now = parsed;
    }
  }
  return args;
}

async function fetchStatsFromEndpoint(endpoint, token) {
  if (!endpoint || !token) {
    throw new Error("USAGE_ENDPOINT and USAGE_ADMIN_TOKEN are required when --input is not provided");
  }
  const url = `${endpoint.replace(/\/+$/, "")}/stats`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }
  });
  if (!res.ok) {
    throw new Error(`GET ${url} failed with HTTP ${res.status}`);
  }
  return res.json();
}

async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const rawStats = args.input
    ? JSON.parse(fs.readFileSync(args.input, "utf8"))
    : await fetchStatsFromEndpoint(process.env.USAGE_ENDPOINT, process.env.USAGE_ADMIN_TOKEN);

  const normalized = normalizeStats(rawStats, args.now);
  const svg = renderSvg(normalized, args.now);
  const md = renderMarkdownStats(normalized, args.now);

  fs.mkdirSync(path.dirname(args.svg), { recursive: true });
  fs.writeFileSync(args.svg, svg, "utf8");

  if (fs.existsSync(args.readme)) {
    const readmeText = fs.readFileSync(args.readme, "utf8");
    const updated = updateReadmeContent(readmeText, md);
    fs.writeFileSync(args.readme, updated, "utf8");
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err.message || err);
    process.exit(1);
  });
}

module.exports = {
  niceAxisMax,
  normalizeStats,
  renderSvg,
  renderMarkdownStats,
  updateReadmeContent,
  escapeXml,
  escapeMarkdown,
  main
};
