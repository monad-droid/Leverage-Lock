// Leverage Lock — background service worker.
// Maintains the action badge: green "Nx" while locked, briefly red on a block event.

const DEFAULT_MAX = 1;
const BLOCK_FLASH_MS = 2500;

const GREEN = "#1f9d55";
const RED = "#c0392b";

const flashTimers = new Map();

async function getMax() {
  const { maxLeverage } = await chrome.storage.sync.get({ maxLeverage: DEFAULT_MAX });
  const n = Number(maxLeverage);
  return Number.isFinite(n) && n >= 1 ? n : DEFAULT_MAX;
}

async function paintBadge(tabId) {
  const max = await getMax();
  const text = `${max}x`;
  if (tabId == null) {
    await chrome.action.setBadgeBackgroundColor({ color: GREEN });
    await chrome.action.setBadgeText({ text });
  } else {
    await chrome.action.setBadgeBackgroundColor({ tabId, color: GREEN });
    await chrome.action.setBadgeText({ tabId, text });
  }
}

async function flashBlocked(tabId) {
  const max = await getMax();
  const text = `${max}x`;
  await chrome.action.setBadgeBackgroundColor({ tabId, color: RED });
  await chrome.action.setBadgeText({ tabId, text: "!" });

  if (flashTimers.has(tabId)) {
    clearTimeout(flashTimers.get(tabId));
  }
  const timer = setTimeout(async () => {
    flashTimers.delete(tabId);
    try {
      await chrome.action.setBadgeBackgroundColor({ tabId, color: GREEN });
      await chrome.action.setBadgeText({ tabId, text });
    } catch (_) {
      // Tab may have closed.
    }
  }, BLOCK_FLASH_MS);
  flashTimers.set(tabId, timer);
}

chrome.runtime.onInstalled.addListener(async () => {
  const { maxLeverage } = await chrome.storage.sync.get({ maxLeverage: DEFAULT_MAX });
  if (maxLeverage == null) {
    await chrome.storage.sync.set({ maxLeverage: DEFAULT_MAX });
  }
  await paintBadge(null);
});

chrome.runtime.onStartup.addListener(() => {
  paintBadge(null).catch(() => {});
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "sync" && changes.maxLeverage) {
    paintBadge(null).catch(() => {});
  }
});

chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.status === "complete" && tab.url && tab.url.startsWith("https://app.hyperliquid.xyz")) {
    paintBadge(tabId).catch(() => {});
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== "object") return;
  const tabId = sender.tab && sender.tab.id;

  if (msg.type === "LL_BLOCKED" && tabId != null) {
    flashBlocked(tabId).catch(() => {});
    sendResponse({ ok: true });
    return true;
  }

  if (msg.type === "LL_GET_MAX") {
    getMax().then((max) => sendResponse({ max }));
    return true; // async response
  }
});
