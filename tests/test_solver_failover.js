const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const themesSrc = fs.readFileSync("themes.js", "utf8");
const contentSrc = fs.readFileSync("content.js", "utf8");
const looperSrc = fs.readFileSync("looper.js", "utf8");

function makeContentHarness({ storedData, onStreamStart }) {
  const storageSetCalls = [];
  const storageRemoveCalls = [];
  const overlayHistory = [];
  const sentMessages = [];
  let reserveCalls = 0;
  let activeOverlay = null;

  const makeBox = () => ({
    id: "",
    dataset: {},
    style: {},
    innerHTML: "",
    classList: { add() {}, remove() {} },
    getBoundingClientRect: () => ({ left: 10, top: 10, right: 360, bottom: 250, width: 350, height: 240 }),
    addEventListener() {},
    remove() {
      if (activeOverlay === this) activeOverlay = null;
    },
    querySelector: () => null,
    querySelectorAll: () => []
  });

  const ctx = {
    window: {
      innerWidth: 1280,
      innerHeight: 800,
      location: { hostname: "example.com", pathname: "/" },
      addEventListener() {}
    },
    document: {
      readyState: "complete",
      addEventListener() {},
      removeEventListener() {},
      createElement: () => makeBox(),
      getElementById: (id) => (id === "hs-answer-overlay" ? activeOverlay : null),
      querySelectorAll: () => [],
      body: {
        style: {},
        appendChild(el) {
          if (el.id === "hs-answer-overlay") {
            activeOverlay = el;
            overlayHistory.push(el.innerHTML);
          }
          return el;
        }
      }
    },
    chrome: {
      runtime: {
        id: "test-ext",
        lastError: null,
        onMessage: { addListener() {} },
        sendMessage: async (msg) => {
          sentMessages.push(msg);
          if (msg.action === "reserveGroqKeyIndex") {
            const index = reserveCalls % msg.total;
            reserveCalls++;
            return { index };
          }
          return {};
        },
        connect: ({ name }) => {
          assert.equal(name, "stream_api");
          let msgHandler = null;
          return {
            onMessage: { addListener(fn) { msgHandler = fn; } },
            onDisconnect: { addListener() {} },
            disconnect() {},
            postMessage(payload) {
              queueMicrotask(() => onStreamStart(payload, (msg) => msgHandler && msgHandler(msg)));
            }
          };
        }
      },
      storage: {
        local: {
          get: async (keys) => {
            if (typeof keys === "function") return;
            const out = {};
            for (const k of keys) {
              if (k in storedData) out[k] = storedData[k];
            }
            return out;
          },
          set: async (obj) => {
            storageSetCalls.push(obj);
            Object.assign(storedData, obj);
          },
          remove: async (keys) => {
            storageRemoveCalls.push(keys);
            for (const k of keys) delete storedData[k];
          }
        },
        onChanged: { addListener() {} }
      }
    },
    sessionStorage: { getItem: () => null, setItem() {} },
    requestAnimationFrame: (cb) => { cb(); return 1; },
    cancelAnimationFrame() {},
    setTimeout,
    clearTimeout,
    console
  };

  vm.runInNewContext(themesSrc, ctx);
  vm.runInNewContext(contentSrc, ctx);

  return { ctx, overlayHistory, storageSetCalls, storageRemoveCalls, sentMessages };
}

test("content.js callAPI fails over on HTTP 429, cools down key 1, skips redundant rotation writes, and avoids cooling keys", async () => {
  const attempted = [];
  const storedData = {
    keys: { Groq: "gsk_key_one\ngsk_key_two" },
    style: "mcq",
    subject: "auto",
    globalApproach: "normal",
    lastGood: {}
  };

  const { ctx, overlayHistory, storageSetCalls } = makeContentHarness({
    storedData,
    onStreamStart: (payload, emit) => {
      const key = payload.headers.Authorization.replace("Bearer ", "");
      attempted.push({ key, model: payload.body.model });
      if (key === "gsk_key_one") {
        emit({ type: "error", error: "HTTP 429 Too Many Requests" });
      } else {
        emit({ type: "done", ok: true, text: "Why: Math.\nCorrect Option(s): Option B — 42" });
      }
    }
  });

  await ctx.callAPI("ZmFrZS1iNjQ=");
  assert.deepStrictEqual(attempted, [
    { key: "gsk_key_one", model: "qwen/qwen3.8-27b" },
    { key: "gsk_key_two", model: "qwen/qwen3.8-27b" }
  ]);
  const finalHtml = overlayHistory[overlayHistory.length - 1] || "";
  assert.match(finalHtml, /Option B/);
  assert.match(finalHtml, /• fallback/);
  assert.equal(
    storageSetCalls.some(entry => "providerKeyIndices" in entry),
    false,
    "content.js must not write providerKeyIndices non-atomically"
  );

  // Second request while gsk_key_one is on 60s cooldown should route directly to gsk_key_two
  attempted.length = 0;
  await ctx.callAPI("ZmFrZS1iNjQ=");
  assert.deepStrictEqual(attempted, [
    { key: "gsk_key_two", model: "qwen/qwen3.8-27b" }
  ]);
});

test("content.js callAPI skips decommissioned model across remaining keys and falls back to production model", async () => {
  const attempted = [];
  const storedData = {
    keys: { Groq: "gsk_a\ngsk_b" },
    models: { Groq: "qwen/old-decommissioned-model" },
    style: "short",
    subject: "auto",
    globalApproach: "normal",
    lastGood: { GroqModel: "qwen/old-decommissioned-model" }
  };

  const { ctx, overlayHistory, storageRemoveCalls } = makeContentHarness({
    storedData,
    onStreamStart: (payload, emit) => {
      const key = payload.headers.Authorization.replace("Bearer ", "");
      const model = payload.body.model;
      attempted.push({ key, model });
      if (model === "qwen/old-decommissioned-model") {
        emit({ type: "error", error: "The model `qwen/old-decommissioned-model` has been decommissioned" });
      } else {
        emit({ type: "done", ok: true, text: "Why: Done.\nFinal Answer: 7" });
      }
    }
  });

  await ctx.callAPI("ZmFrZS1iNjQ=");
  assert.deepStrictEqual(attempted, [
    { key: "gsk_a", model: "qwen/old-decommissioned-model" },
    { key: "gsk_a", model: "qwen/qwen3.8-27b" }
  ]);
  assert(storageRemoveCalls.some(keys => keys.includes("lastGood")), "must clear stale lastGood on decommissioned error");
  assert.match(overlayHistory[overlayHistory.length - 1] || "", /Final Answer[\s\S]*?\b7\b/);
});

test("looper.js solveQuestionWithAutoWait persists 429 cooldowns and fails over across keys", async () => {
  const looperStorage = {};
  const attemptedKeys = [];
  const hashFn = looperSrc.slice(
    looperSrc.indexOf("function hashString"),
    looperSrc.indexOf("async function getTabIdSafe")
  );
  const cooldownFns = looperSrc.slice(
    looperSrc.indexOf("function keyId"),
    looperSrc.indexOf("// ── Floating Looper Pill UI")
  );
  const solverFns = looperSrc.slice(
    looperSrc.indexOf("function looperCallStream"),
    looperSrc.indexOf("// ── Looper-only Option Selector")
  );

  let rotateIdx = 0;
  const ctx = {
    RATE_LIMIT_STORAGE_KEY: "hs_rate_limited_keys",
    state: { active: true, paused: false },
    isRateLimitError: (err) => /429|rate\s*limit/i.test(err || ""),
    is429: (err, status) => status === 429 || /429|rate\s*limit/i.test(err || ""),
    markKeyRateLimited: () => {},
    getSubjectPersona: () => "Tutor",
    getGroqVisionModels: () => ["qwen/qwen3.8-27b"],
    updatePill: () => {},
    sleep: async () => {},
    chrome: {
      runtime: {
        lastError: null,
        sendMessage: async (msg) => {
          if (msg.action === "reserveGroqKeyIndex") {
            const index = rotateIdx % msg.total;
            rotateIdx++;
            return { index };
          }
          return {};
        },
        connect: () => {
          let msgHandler = null;
          return {
            onMessage: { addListener(fn) { msgHandler = fn; } },
            onDisconnect: { addListener() {} },
            disconnect() {},
            postMessage(payload) {
              const key = payload.headers.Authorization.replace("Bearer ", "");
              attemptedKeys.push(key);
              queueMicrotask(() => {
                if (key === "gsk_looper_1") {
                  msgHandler({ type: "error", error: "HTTP 429 rate limit", status: 429, retryAfterMs: 30000 });
                } else {
                  msgHandler({ type: "done", text: "Why: Solved.\nCorrect Option(s): Option A — Yes" });
                }
              });
            }
          };
        }
      },
      storage: {
        local: {
          get: async (keys) => {
            const out = {};
            for (const k of keys) if (k in looperStorage) out[k] = looperStorage[k];
            return out;
          },
          set: async (obj) => Object.assign(looperStorage, obj)
        }
      }
    },
    Date, Math, console
  };

  vm.runInNewContext(hashFn + "\n" + cooldownFns + "\n" + solverFns, ctx);

  const res = await ctx.solveQuestionWithAutoWait(
    { keys: { Groq: "gsk_looper_1\ngsk_looper_2" }, looperAutoWait429: false },
    { base64: "ZmFrZQ==", domResult: null }
  );
  assert.equal(res.ok, true);
  assert.deepStrictEqual(Array.from(attemptedKeys), ["gsk_looper_1", "gsk_looper_2"]);
  const cooldownMap = looperStorage.hs_rate_limited_keys || {};
  assert.equal(Object.keys(cooldownMap).length, 1, "429 key must be persisted in hs_rate_limited_keys");

  // If all keys are on cooldown and looperAutoWait429 is false, returns error without calling stream_api
  attemptedKeys.length = 0;
  const blocked = await ctx.solveQuestionWithAutoWait(
    { keys: { Groq: "gsk_looper_1" }, looperAutoWait429: false },
    { base64: "ZmFrZQ==", domResult: null }
  );
  assert.equal(blocked.ok, false);
  assert.match(blocked.error, /rate-limited/i);
  assert.equal(attemptedKeys.length, 0);
});

test("content.js callAPI falls back to key index 0 if reserveGroqKeyIndex rejects", async () => {
  const attempted = [];
  const { ctx, overlayHistory } = makeContentHarness({
    storedData: {
      keys: { Groq: "gsk_res_1\ngsk_res_2" },
      style: "short",
      subject: "auto",
      globalApproach: "normal",
      lastGood: {}
    },
    onStreamStart: (payload, emit) => {
      attempted.push(payload.headers.Authorization.replace("Bearer ", ""));
      emit({ type: "done", ok: true, text: "Why: Recovered.\nFinal Answer: 99" });
    }
  });
  ctx.chrome.runtime.sendMessage = async (msg) => {
    if (msg.action === "reserveGroqKeyIndex") throw new Error("Service worker sleeping");
    return {};
  };

  await ctx.callAPI("ZmFrZS1iNjQ=");
  assert.deepStrictEqual(attempted, ["gsk_res_1"]);
  assert.match(overlayHistory[overlayHistory.length - 1] || "", /Final Answer[\s\S]*99/);
});

test("content.js sequential-3stage updates streaming header key index on key failover", async () => {
  const overlayUpdates = [];
  const { ctx } = makeContentHarness({
    storedData: {
      keys: { Groq: "gsk_seq_1\ngsk_seq_2" },
      style: "detailed",
      subject: "aptitude-reasoning",
      globalApproach: "sequential-3stage",
      lastGood: {}
    },
    onStreamStart: (payload, emit) => {
      const key = payload.headers.Authorization.replace("Bearer ", "");
      if (key === "gsk_seq_1") {
        emit({ type: "error", error: "HTTP 429 Too Many Requests" });
        return;
      }
      emit({ type: "delta", text: "Derived Result: 12" });
      emit({ type: "done", ok: true, text: "Derived Result: 12\nWhy: Math." });
    }
  });
  const origCreateElement = ctx.document.createElement;
  ctx.document.createElement = (tag) => {
    const el = origCreateElement(tag);
    let html = el.innerHTML || "";
    Object.defineProperty(el, "innerHTML", {
      get: () => html,
      set: (val) => {
        html = String(val);
        overlayUpdates.push(html);
      },
      configurable: true
    });
    return el;
  };

  await ctx.callAPI("ZmFrZS1iNjQ=");

  assert.ok(
    overlayUpdates.some((html) => html.includes("Stage 1/3 (Key #2/2)")),
    `Expected Stage 1 streaming overlay to show Key #2/2 after failover, got: ${JSON.stringify(overlayUpdates.slice(0, 6))}`
  );
});

test("content.js records usage only on solved answers, not failed API requests", async () => {
  let failNext = true;
  const { ctx, sentMessages } = makeContentHarness({
    storedData: {
      keys: { Groq: "gsk_only_key" },
      style: "short",
      subject: "auto",
      globalApproach: "normal",
      lastGood: {}
    },
    onStreamStart: (_payload, emit) => {
      if (failNext) emit({ type: "error", error: "HTTP 401 Invalid API Key" });
      else emit({ type: "done", ok: true, text: "Why: Done.\nFinal Answer: 42" });
    }
  });

  await ctx.callAPI("ZmFrZS1iNjQ=");
  assert.equal(sentMessages.filter(m => m.action === "recordUsage").length, 0, "failed solve must not recordUsage");

  failNext = false;
  await ctx.callAPI("ZmFrZS1iNjQ=");
  assert.equal(sentMessages.filter(m => m.action === "recordUsage").length, 1, "successful solve must recordUsage once");
});
