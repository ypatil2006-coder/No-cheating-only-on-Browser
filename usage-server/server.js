const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DAY = 24 * 60 * 60 * 1000;

function createUsageServer({ dataFile, adminToken, now = Date.now }) {
  if (!dataFile || !adminToken) throw new Error("dataFile and adminToken are required");
  const visits = fs.existsSync(dataFile) ? JSON.parse(fs.readFileSync(dataFile, "utf8")) : {};

  function save() {
    fs.mkdirSync(path.dirname(dataFile), { recursive: true });
    const temp = `${dataFile}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(visits), { mode: 0o600 });
    fs.renameSync(temp, dataFile);
  }

  function prune(time) {
    let changed = false;
    for (const [id, seen] of Object.entries(visits)) {
      if (!ID_PATTERN.test(id) || !Number.isFinite(seen) || seen < time - 30 * DAY || seen > time) {
        delete visits[id];
        changed = true;
      }
    }
    if (changed) save();
  }

  function reply(res, status, body) {
    res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(body === undefined ? "" : JSON.stringify(body));
  }

  return http.createServer(async (req, res) => {
    try {
      const route = new URL(req.url, "http://localhost").pathname;
      if (req.method === "GET" && route === "/stats") {
        if (req.headers.authorization !== `Bearer ${adminToken}`) return reply(res, 401, { error: "Unauthorized" });
        const time = now();
        prune(time);
        const seen = Object.values(visits);
        return reply(res, 200, {
          last5Minutes: seen.filter(value => value >= time - 5 * 60 * 1000).length,
          last24Hours: seen.filter(value => value >= time - DAY).length,
          last30Days: seen.length
        });
      }
      if (route !== "/event" || !["POST", "DELETE"].includes(req.method)) return reply(res, 404, { error: "Not found" });
      let raw = "";
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 1024) return reply(res, 413, { error: "Too large" });
      }
      let body;
      try { body = JSON.parse(raw); } catch { return reply(res, 400, { error: "Invalid event" }); }
      if (!body || Object.keys(body).length !== 1 || !ID_PATTERN.test(body.id || "")) {
        return reply(res, 400, { error: "Invalid event" });
      }
      if (req.method === "POST") {
        prune(now());
        visits[body.id] = now();
      } else {
        delete visits[body.id];
      }
      save();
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
