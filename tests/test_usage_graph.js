const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const {
  niceAxisMax,
  normalizeStats,
  renderSvg,
  renderMarkdownStats,
  updateReadmeContent,
  escapeXml,
  escapeMarkdown
} = require("../scripts/render-usage-graph.js");

test("normalizeStats zero-fills missing days to exactly 30 consecutive UTC days", () => {
  const nowMs = Date.UTC(2026, 11, 2, 12, 0, 0); // 2026-12-02
  const stats = normalizeStats({
    totalRequests: 15,
    daily: [
      { date: "2026-11-30", requests: 10, snipRequests: 7, looperRequests: 3, newUsers: 2, activeUsers: 4 },
      { date: "2026-12-02", requests: 5, snipRequests: 5, looperRequests: 0, newUsers: 1, activeUsers: 2 }
    ]
  }, nowMs);

  assert.equal(stats.daily.length, 30);
  assert.equal(stats.daily[0].date, "2026-11-03");
  assert.equal(stats.daily[29].date, "2026-12-02");
  assert.deepEqual(stats.daily[27], {
    date: "2026-11-30",
    requests: 10,
    snipRequests: 7,
    looperRequests: 3,
    newUsers: 2,
    activeUsers: 4
  });
  assert.deepEqual(stats.daily[28], {
    date: "2026-12-01",
    requests: 0,
    snipRequests: 0,
    looperRequests: 0,
    newUsers: 0,
    activeUsers: 0
  });
});

test("renderSvg produces theme-adaptive SVG with KPIs and zero-state safety", () => {
  const nowMs = Date.UTC(2026, 11, 2, 12, 0, 0);
  const zeroSvg = renderSvg(normalizeStats({}, nowMs), nowMs);

  assert.match(zeroSvg, /<svg[^>]+viewBox="/);
  assert.match(zeroSvg, /@media\s*\(\s*prefers-color-scheme:\s*dark\s*\)/);
  assert.match(zeroSvg, /Total Requests/);
  assert.match(zeroSvg, /Total Users/);
  assert.match(zeroSvg, /New Users/);
  assert.match(zeroSvg, /Active Users/);
  assert.match(zeroSvg, /Manual Snips vs Looper/);
  assert.doesNotMatch(zeroSvg, /\bNaN\b/);
  assert.doesNotMatch(zeroSvg, /\bundefined\b/);

  const populatedSvg = renderSvg(normalizeStats({
    totalRequests: 420,
    totalSnipRequests: 300,
    totalLooperRequests: 120,
    totalUsers: 55,
    newUsersToday: 4,
    newUsersLast7d: 18,
    last24Hours: 22,
    last30Days: 48,
    requestsToday: 35,
    requestsLast7d: 190,
    peakDay: { date: "2026-12-01<script>alert(1)</script>", requests: 88 },
    daily: [
      { date: "2026-12-01", requests: 88, snipRequests: 60, looperRequests: 28, newUsers: 5, activeUsers: 19 }
    ]
  }, nowMs), nowMs);

  assert.match(populatedSvg, /420/);
  assert.match(populatedSvg, /55/);
  assert.doesNotMatch(populatedSvg, /<script>alert\(1\)<\/script>/);
  assert.match(populatedSvg, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
});

test("renderMarkdownStats renders all 4 leaderboard windows and escapes XSS/Markdown injection", () => {
  const nowMs = Date.UTC(2026, 11, 2, 12, 0, 0);
  const makeEntries = (prefix) => Array.from({ length: 12 }, (_, i) => ({
    name: i === 0 ? `<img src=x onerror=alert(1)>|*[bad](http://evil)\n#1` : `${prefix}_user_${i + 1}`,
    snips: 100 - i,
    manualSnips: 70 - i,
    looperSnips: 30
  }));

  const md = renderMarkdownStats(normalizeStats({
    totalRequests: 1234,
    totalSnipRequests: 900,
    totalLooperRequests: 334,
    totalUsers: 80,
    last24Hours: 25,
    last7Days: 50,
    last30Days: 75,
    avgRequestsPerUser: 15.4,
    peakDay: { date: "2026-12-01", requests: 210 },
    leaderboard: {
      last24h: makeEntries("24h"),
      last7d: makeEntries("7d"),
      last30d: makeEntries("30d"),
      lifetime: makeEntries("life")
    }
  }, nowMs), nowMs);

  assert.match(md, /Last 24 Hours/);
  assert.match(md, /Last 7 Days \(1 Week\)/);
  assert.match(md, /Last 30 Days/);
  assert.match(md, /Lifetime/);

  // Top 10 cap: user_11 and user_12 must not appear
  assert.match(md, /24h\\_user\\_10/);
  assert.doesNotMatch(md, /24h\\_user\\_11/);
  assert.doesNotMatch(md, /life\\_user\\_12/);

  // XSS and Markdown injection must be escaped
  assert.doesNotMatch(md, /<img src=x/);
  assert.doesNotMatch(md, /\[bad\]\(http:\/\/evil\)/);
  assert.match(md, /&lt;img src=x onerror=alert\\\(1\\\)&gt;/);
  assert.match(md, /\\\|/);
});

test("escapeXml and escapeMarkdown handle control chars and special tokens", () => {
  assert.equal(escapeXml(`a & "b" <c> 'd'`), "a &amp; &quot;b&quot; &lt;c&gt; &#39;d&#39;");
  const safeMd = escapeMarkdown("A|B *C* [link](url) <tag>\r\nnext");
  assert.doesNotMatch(safeMd, /<tag>/);
  assert.doesNotMatch(safeMd, /[\r\n]/);
  assert.match(safeMd, /\\\|/);
  assert.match(safeMd, /\\\[link\\\]/);
});

test("updateReadmeContent replaces only marker region and preserves Disclaimer", () => {
  const readme = [
    "## ⚠️ Disclaimer",
    "",
    "Keep me exact.",
    "",
    "<!-- USAGE_STATS_START -->",
    "old stats",
    "<!-- USAGE_STATS_END -->",
    "",
    "Footer."
  ].join("\n");

  const updated = updateReadmeContent(readme, "new stats block");
  assert.match(updated, /^## ⚠️ Disclaimer\n\nKeep me exact\./);
  assert.match(updated, /<!-- USAGE_STATS_START -->\nnew stats block\n<!-- USAGE_STATS_END -->/);
  assert.doesNotMatch(updated, /old stats/);
  assert.match(updated, /Footer\.$/);
});

test("CLI --input generates SVG and updates README markers end-to-end", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-graph-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const inputPath = path.join(dir, "stats.json");
  const svgPath = path.join(dir, "usage-graph.svg");
  const readmePath = path.join(dir, "README.md");

  fs.writeFileSync(inputPath, JSON.stringify({
    totalRequests: 42,
    totalSnipRequests: 30,
    totalLooperRequests: 12,
    totalUsers: 5,
    newUsersToday: 1,
    newUsersLast7d: 3,
    last24Hours: 4,
    last7Days: 5,
    last30Days: 5,
    requestsToday: 8,
    requestsLast7d: 25,
    requestsLast30d: 42,
    avgRequestsPerUser: 8.4,
    peakDay: { date: "2026-12-02", requests: 14 },
    daily: [{ date: "2026-12-02", requests: 14, snipRequests: 10, looperRequests: 4, newUsers: 1, activeUsers: 4 }],
    leaderboard: {
      last24h: [{ name: "Alice", snips: 14, manualSnips: 10, looperSnips: 4 }],
      last7d: [{ name: "Alice", snips: 25 }],
      last30d: [{ name: "Alice", snips: 42 }],
      lifetime: [{ name: "Alice", snips: 42 }]
    }
  }));

  fs.writeFileSync(readmePath, "## ⚠️ Disclaimer\n\n<!-- USAGE_STATS_START -->\nplaceholder\n<!-- USAGE_STATS_END -->\n");

  execFileSync(process.execPath, [
    path.join(__dirname, "..", "scripts", "render-usage-graph.js"),
    "--input", inputPath,
    "--svg", svgPath,
    "--readme", readmePath
  ], { stdio: "pipe" });

  const svg = fs.readFileSync(svgPath, "utf8");
  const readme = fs.readFileSync(readmePath, "utf8");
  assert.match(svg, /^<svg /);
  assert.match(svg, /42/);
  assert.match(readme, /\| 🥇 1 \| Alice \|/);
  assert.match(readme, /^## ⚠️ Disclaimer/);
});

test("niceAxisMax and dual Y-axes start at 0-4, scale dynamically, and align dots to gridlines", () => {
  assert.equal(niceAxisMax(0), 4);
  assert.equal(niceAxisMax(1), 4);
  assert.equal(niceAxisMax(4), 4);
  assert.equal(niceAxisMax(5), 8);
  assert.equal(niceAxisMax(10), 12);
  assert.equal(niceAxisMax(14), 20);
  assert.equal(niceAxisMax(35), 40);
  assert.equal(niceAxisMax(88), 100);
  assert.equal(niceAxisMax(250), 400);

  // Low-volume case matching +1 New User with 0 Requests
  const nowMs = Date.UTC(2026, 11, 2, 12, 0, 0);
  const lowSvg = renderSvg(normalizeStats({
    totalUsers: 1,
    newUsersToday: 1,
    newUsersLast7d: 1,
    newUsersLast30d: 1,
    daily: [{ date: "2026-12-02", requests: 0, snipRequests: 0, looperRequests: 0, newUsers: 1, activeUsers: 1 }]
  }, nowMs), nowMs);

  // Left & right Y-axes should both show uniform 0, 1, 2, 3, 4 (never 0, 3, 5, 8, 10)
  const leftTicks = [...lowSvg.matchAll(/text-anchor="end" class="axis-label">([^<]+)</g)].map((m) => m[1]);
  const rightTicks = [...lowSvg.matchAll(/class="axis-label-new">([^<]+)</g)].map((m) => m[1]);
  assert.deepEqual(leftTicks, ["0", "1", "2", "3", "4"]);
  assert.deepEqual(rightTicks, ["0", "1", "2", "3", "4"]);

  // New User +1 dot must land on exact y coordinate of the "1" gridline (388 - 190 * 0.25 = 340.5)
  const dotMatch = lowSvg.match(/<circle[^>]*cy="([^"]+)"[^>]*class="dot-new"><title>2026-12-02: \+1 new users<\/title>/);
  assert.ok(dotMatch, "2026-12-02 dot must exist");
  assert.equal(Number(dotMatch[1]), 340.5);

  // High-volume case scales Requests and New Users axes independently
  const highSvg = renderSvg(normalizeStats({
    totalRequests: 88,
    daily: [{ date: "2026-12-02", requests: 88, snipRequests: 88, looperRequests: 0, newUsers: 6, activeUsers: 10 }]
  }, nowMs), nowMs);
  const highLeftTicks = [...highSvg.matchAll(/text-anchor="end" class="axis-label">([^<]+)</g)].map((m) => m[1]);
  const highRightTicks = [...highSvg.matchAll(/class="axis-label-new">([^<]+)</g)].map((m) => m[1]);
  assert.deepEqual(highLeftTicks, ["0", "25", "50", "75", "100"]);
  assert.deepEqual(highRightTicks, ["0", "2", "4", "6", "8"]);
});
