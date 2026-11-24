const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Readable } = require("node:stream");
const { createUsageServer } = require("../usage-server/server.js");

test("usage server counts distinct recent installations and protects stats", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-usage-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let now = Date.UTC(2026, 10, 24, 12);
  const server = createUsageServer({ dataFile: path.join(dir, "usage.json"), adminToken: "test-secret", now: () => now });
  const id1 = "11111111-1111-4111-8111-111111111111";
  const id2 = "22222222-2222-4222-8222-222222222222";
  const request = (method, route, body, token) => new Promise(resolve => {
    const req = Readable.from(body ? [JSON.stringify(body)] : []);
    req.method = method;
    req.url = route;
    req.headers = token ? { authorization: `Bearer ${token}` } : {};
    const res = {
      status: 0,
      writeHead(status) { this.status = status; },
      end(raw) { resolve({ status: this.status, json: async () => JSON.parse(raw) }); }
    };
    server.emit("request", req, res);
  });
  const stats = async () => (await request("GET", "/stats", null, "test-secret")).json();

  assert.equal((await request("GET", "/stats")).status, 401);
  assert.equal((await request("POST", "/event", { id: "bad" })).status, 400);
  assert.equal((await request("POST", "/event", { id: id1, pageUrl: "secret" })).status, 400);
  assert.equal((await request("POST", "/event", { id: id1 })).status, 204);
  assert.equal((await request("POST", "/event", { id: id1 })).status, 204);
  assert.deepEqual(await stats(), { last5Minutes: 1, last24Hours: 1, last30Days: 1 });

  now += 6 * 60 * 1000;
  assert.equal((await request("POST", "/event", { id: id2 })).status, 204);
  assert.deepEqual(await stats(), { last5Minutes: 1, last24Hours: 2, last30Days: 2 });
  assert.equal((await request("DELETE", "/event", { id: id2 })).status, 204);
  assert.deepEqual(await stats(), { last5Minutes: 0, last24Hours: 1, last30Days: 1 });

  now += 31 * 24 * 60 * 60 * 1000;
  assert.deepEqual(await stats(), { last5Minutes: 0, last24Hours: 0, last30Days: 0 });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "usage.json"), "utf8")), {});
});
