const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

function setupStreamApi(fetchImpl) {
  let onConnectListener = null;
  const source = fs.readFileSync("background.js", "utf8");
  const start = source.indexOf("chrome.runtime.onConnect.addListener");
  assert.notEqual(start, -1, "Missing stream_api listener in background.js");

  const context = vm.createContext({
    chrome: {
      runtime: {
        onConnect: { addListener: (fn) => { onConnectListener = fn; } }
      }
    },
    fetch: fetchImpl,
    AbortController,
    TextDecoder,
    performance,
    setTimeout,
    clearTimeout
  });
  vm.runInContext(source.slice(start), context);
  assert.equal(typeof onConnectListener, "function");

  return function connect(name = "stream_api") {
    const msgListeners = [];
    const disconnectListeners = [];
    const posted = [];
    let resolveDone;
    const donePromise = new Promise((resolve) => { resolveDone = resolve; });
    const port = {
      name,
      onMessage: { addListener: (fn) => msgListeners.push(fn) },
      onDisconnect: { addListener: (fn) => disconnectListeners.push(fn) },
      postMessage: (msg) => {
        posted.push(msg);
        if (msg && (msg.type === "done" || msg.type === "error")) resolveDone(msg);
      }
    };
    onConnectListener(port);
    return {
      posted,
      donePromise,
      send: (msg) => msgListeners.forEach((fn) => fn(msg)),
      disconnect: () => disconnectListeners.forEach((fn) => fn())
    };
  };
}

function makeReader(chunks) {
  let idx = 0;
  return {
    getReader() {
      return {
        async read() {
          if (idx >= chunks.length) return { done: true, value: undefined };
          return { done: false, value: chunks[idx++] };
        }
      };
    }
  };
}

test("stream_api parses SSE deltas split across chunks and emits done", async () => {
  const enc = new TextEncoder();
  const connect = setupStreamApi(async () => ({
    ok: true,
    body: makeReader([
      enc.encode('data: {"choices":[{"delta":{"con'),
      enc.encode('tent":"Hel"}}]}\n\n'),
      enc.encode('data: {"choices":[{"delta":{"content":"lo"},"finish_reason":"stop"}]}\ndata: [DO'),
      enc.encode("NE]\n\n")
    ])
  }));

  const port = connect();
  port.send({ type: "start", url: "https://api.example.test/v1/chat", headers: {}, body: { model: "m" }, deadlineMs: 5000 });
  const terminal = await port.donePromise;

  assert.equal(terminal.type, "done");
  assert.equal(terminal.ok, true);
  assert.equal(terminal.text, "Hello");
  assert.equal(terminal.truncated, false);
  assert.deepEqual(
    port.posted.filter((m) => m.type === "delta").map((m) => m.text),
    ["Hel", "Hello"]
  );
});

test("stream_api parses HTTP 429 retry-after header and body durations", async () => {
  const cases = [
    { retryHeader: "12", bodyMsg: "Too many requests", expectedMs: 12000 },
    { retryHeader: null, bodyMsg: "Rate limit reached. Please try again in 1m 5.5s.", expectedMs: 65500 },
    { retryHeader: null, bodyMsg: "Please try again in 250ms.", expectedMs: 250 }
  ];

  for (const c of cases) {
    const connect = setupStreamApi(async () => ({
      ok: false,
      status: 429,
      headers: { get: (k) => (k.toLowerCase() === "retry-after" ? c.retryHeader : null) },
      json: async () => ({ error: { message: c.bodyMsg } })
    }));
    const port = connect();
    port.send({ type: "start", url: "https://api.example.test/v1/chat", headers: {}, body: {}, deadlineMs: 5000 });
    const err = await port.donePromise;
    assert.equal(err.type, "error");
    assert.equal(err.status, 429);
    assert.equal(err.retryAfterMs, c.expectedMs);
    assert.match(err.error, /^HTTP 429/);
  }
});

test("stream_api reports error on empty SSE stream", async () => {
  const enc = new TextEncoder();
  const connect = setupStreamApi(async () => ({
    ok: true,
    body: makeReader([enc.encode("data: [DONE]\n\n")])
  }));

  const port = connect();
  port.send({ type: "start", url: "https://api.example.test/v1/chat", headers: {}, body: {}, deadlineMs: 5000 });
  const err = await port.donePromise;

  assert.equal(err.type, "error");
  assert.match(err.error, /empty response/i);
  assert.equal(port.posted.some((m) => m.type === "done"), false);
});

test("stream_api aborts AbortController and suppresses posts on port disconnect", async () => {
  let capturedSignal = null;
  const connect = setupStreamApi((_url, opts) => {
    capturedSignal = opts.signal;
    return new Promise((_resolve, reject) => {
      opts.signal.addEventListener("abort", () => {
        const e = new Error("Aborted");
        e.name = "AbortError";
        reject(e);
      });
    });
  });

  const port = connect();
  port.send({ type: "start", url: "https://api.example.test/v1/chat", headers: {}, body: {}, deadlineMs: 5000 });
  assert.ok(capturedSignal);
  assert.equal(capturedSignal.aborted, false);

  port.disconnect();
  assert.equal(capturedSignal.aborted, true);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(port.posted.length, 0);
});
