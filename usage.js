const USAGE_REFRESH_MS = 60 * 1000;
let usageInFlight = null;

async function retryUsageDeletion() {
  if (!USAGE_ENDPOINT) return;
  const { usagePendingDeleteId } = await chrome.storage.local.get(["usagePendingDeleteId"]);
  if (!usagePendingDeleteId) return;
  try {
    const response = await fetch(`${USAGE_ENDPOINT.replace(/\/$/, "")}/event`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(5000),
      body: JSON.stringify({ id: usagePendingDeleteId })
    });
    if (response.ok) await chrome.storage.local.remove(["usagePendingDeleteId"]);
  } catch (error) {
    // Keep the ID locally so deletion can be retried after the network returns.
  }
}

async function setUsageConsent(enabled) {
  if (enabled) {
    await retryUsageDeletion();
    const { usagePendingDeleteId } = await chrome.storage.local.get(["usagePendingDeleteId"]);
    await chrome.storage.local.set({ usageConsent: true, ...(usagePendingDeleteId ? { usageId: usagePendingDeleteId } : {}) });
    if (usagePendingDeleteId) await chrome.storage.local.remove(["usagePendingDeleteId"]);
    return;
  }
  await chrome.storage.local.set({ usageConsent: false });
  if (usageInFlight) await usageInFlight.catch(() => {});
  const { usageId } = await chrome.storage.local.get(["usageId"]);
  if (usageId) await chrome.storage.local.set({ usagePendingDeleteId: usageId });
  await chrome.storage.local.remove(["usageId", "usageLastSentAt"]);
  await retryUsageDeletion();
}

function recordUsage() {
  if (usageInFlight) return usageInFlight;
  usageInFlight = sendUsageEvent().finally(() => { usageInFlight = null; });
  return usageInFlight;
}

async function sendUsageEvent() {
  if (!USAGE_ENDPOINT) return;
  const data = await chrome.storage.local.get(["usageConsent", "usageId", "usageLastSentAt"]);
  if (data.usageConsent !== true || Date.now() - (data.usageLastSentAt || 0) < USAGE_REFRESH_MS) return;
  const id = data.usageId || crypto.randomUUID();
  if (!data.usageId) await chrome.storage.local.set({ usageId: id });
  try {
    const response = await fetch(`${USAGE_ENDPOINT.replace(/\/$/, "")}/event`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(5000),
      body: JSON.stringify({ id })
    });
    if (response.ok) await chrome.storage.local.set({ usageLastSentAt: Date.now() });
  } catch (error) {
    // Usage tracking must never interrupt snipping; retry on the next snip.
  }
}
