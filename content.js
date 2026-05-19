// Leverage Lock — content script (isolated world).
// Responsibilities:
//   1. Load the user's max-leverage setting and keep it fresh.
//   2. Inject injected.js into the page world so it can patch window.fetch / XHR.
//   3. Watch the DOM with a MutationObserver for leverage controls and clamp them.
//   4. Drop an invisible overlay on the slider so drag interactions are blocked.
//   5. Relay block events to the background service worker for the badge flash.

const LOG = "[LeverageLock]";

let MAX_LEVERAGE = 1;
let observer = null;
const overlayed = new WeakSet();
// Map<HTMLElement, () => void> — clamp callback per watched input so we can
// re-clamp on settings changes / late React updates.
const watched = new Map();

function log(...args) {
  console.log(LOG, ...args);
}

function warn(...args) {
  console.warn(LOG, ...args);
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

async function loadMax() {
  try {
    const { maxLeverage } = await chrome.storage.sync.get({ maxLeverage: 1 });
    const n = Number(maxLeverage);
    // Hard ceiling: never honor anything above 3x, even if storage was tampered with.
    const clamped = Number.isFinite(n) && n >= 1 ? Math.min(n, 3) : 1;
    MAX_LEVERAGE = clamped;
  } catch (e) {
    MAX_LEVERAGE = 1;
  }
  log("max leverage:", MAX_LEVERAGE);
  postToPage({ type: "LL_SET_MAX", max: MAX_LEVERAGE });
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "sync" && changes.maxLeverage) {
    const next = Number(changes.maxLeverage.newValue);
    // Hard ceiling of 3 — refuse to honor anything higher.
    MAX_LEVERAGE = Number.isFinite(next) && next >= 1 ? Math.min(next, 3) : 1;
    log("max leverage updated:", MAX_LEVERAGE);
    postToPage({ type: "LL_SET_MAX", max: MAX_LEVERAGE });
    // Re-scan and re-clamp every watched input under the new max.
    scanAndClamp(document);
    for (const [el, clamp] of watched) {
      if (document.contains(el)) clamp("settings change");
      else watched.delete(el);
    }
  }
});

// ---------------------------------------------------------------------------
// Page-world script injection.
// Content scripts can't override the page's fetch, so we inject a <script>
// tag that runs in the page's JS context.
// ---------------------------------------------------------------------------

function injectPageScript() {
  try {
    const s = document.createElement("script");
    s.src = chrome.runtime.getURL("injected.js");
    s.async = false;
    s.dataset.leverageLock = "true";
    s.onload = () => s.remove();
    (document.head || document.documentElement).appendChild(s);
  } catch (e) {
    warn("failed to inject page script:", e);
  }
}

function postToPage(msg) {
  window.postMessage({ __leverageLock: true, ...msg }, "*");
}

// Receive messages from the injected page-world script.
window.addEventListener("message", (event) => {
  if (event.source !== window) return;
  const data = event.data;
  if (!data || !data.__leverageLock) return;

  if (data.type === "LL_FETCH_BLOCKED") {
    log("API request blocked/rewritten:", data.detail);
    chrome.runtime.sendMessage({ type: "LL_BLOCKED", source: "fetch", detail: data.detail }).catch(() => {});
  } else if (data.type === "LL_PAGE_READY") {
    postToPage({ type: "LL_SET_MAX", max: MAX_LEVERAGE });
  }
});

// ---------------------------------------------------------------------------
// React-compatible value setter.
// React tracks input values via an internal "value tracker"; setting
// element.value directly is short-circuited. The standard workaround is to
// invoke the native setter from the prototype and fire a real input event.
// ---------------------------------------------------------------------------

function setNativeValue(el, value) {
  const proto = Object.getPrototypeOf(el);
  const protoSetter = Object.getOwnPropertyDescriptor(proto, "value") &&
    Object.getOwnPropertyDescriptor(proto, "value").set;
  const ownSetter = Object.getOwnPropertyDescriptor(el, "value") &&
    Object.getOwnPropertyDescriptor(el, "value").set;

  if (protoSetter && ownSetter !== protoSetter) {
    protoSetter.call(el, String(value));
  } else if (ownSetter) {
    ownSetter.call(el, String(value));
  } else {
    el.value = String(value);
  }
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

// ---------------------------------------------------------------------------
// Leverage UI detection.
// Hyperliquid's exact selectors aren't stable across releases, so we use
// several heuristics. These will likely need tuning after live inspection.
// ---------------------------------------------------------------------------

// Returns true if the element is plausibly a leverage control based on
// surrounding text / attributes.
function looksLikeLeverage(el) {
  if (!el) return false;

  // 1. aria-label / name / id / data-* attributes.
  const attrBlob = [
    el.getAttribute && el.getAttribute("aria-label"),
    el.getAttribute && el.getAttribute("name"),
    el.id,
    el.getAttribute && el.getAttribute("data-testid"),
    el.getAttribute && el.getAttribute("placeholder"),
  ].filter(Boolean).join(" ").toLowerCase();
  if (attrBlob.includes("leverage")) return true;

  // 2. Ancestor text. Walk up to 6 parents and look for the word "leverage".
  let cur = el.parentElement;
  for (let i = 0; cur && i < 6; i++, cur = cur.parentElement) {
    const txt = (cur.innerText || "").toLowerCase();
    if (txt.includes("leverage")) return true;
  }

  return false;
}

// Find leverage-related inputs in the given root.
function findLeverageInputs(root) {
  const out = [];
  // Range sliders and number inputs are the most common.
  const candidates = root.querySelectorAll(
    'input[type="range"], input[type="number"], input[inputmode="numeric"], input[inputmode="decimal"]'
  );
  for (const el of candidates) {
    if (looksLikeLeverage(el)) out.push(el);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Overlay blocker — invisible div positioned over the slider so the user
// can't drag it. Layered on the slider's bounding box.
// ---------------------------------------------------------------------------

function ensureOverlayContainer() {
  let c = document.getElementById("__leverage_lock_overlays");
  if (!c) {
    c = document.createElement("div");
    c.id = "__leverage_lock_overlays";
    c.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483646;";
    document.documentElement.appendChild(c);
  }
  return c;
}

function placeOverlay(el) {
  if (overlayed.has(el)) return;
  const overlay = document.createElement("div");
  overlay.className = "__leverage_lock_overlay";
  overlay.title = "Leverage Lock: slider is locked. Open the extension to change the max.";
  overlay.style.cssText = [
    "position:fixed",
    "pointer-events:auto",
    "cursor:not-allowed",
    "background:transparent",
    "z-index:2147483647",
  ].join(";");

  // Swallow every interaction.
  const swallow = (e) => {
    e.stopPropagation();
    e.preventDefault();
    log("overlay swallowed", e.type);
    chrome.runtime.sendMessage({ type: "LL_BLOCKED", source: "overlay", detail: e.type }).catch(() => {});
  };
  ["mousedown", "mouseup", "click", "touchstart", "touchend", "pointerdown", "pointerup", "dragstart"]
    .forEach((t) => overlay.addEventListener(t, swallow, true));

  ensureOverlayContainer().appendChild(overlay);
  overlayed.add(el);

  const sync = () => {
    if (!document.contains(el)) {
      overlay.remove();
      return;
    }
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) {
      overlay.style.display = "none";
      return;
    }
    overlay.style.display = "block";
    overlay.style.left = `${r.left}px`;
    overlay.style.top = `${r.top}px`;
    overlay.style.width = `${r.width}px`;
    overlay.style.height = `${r.height}px`;
  };
  sync();
  // Keep overlay in sync with layout changes / scrolling.
  const ro = new ResizeObserver(sync);
  ro.observe(el);
  window.addEventListener("scroll", sync, true);
  window.addEventListener("resize", sync);
  // Periodic resync — Hyperliquid layout sometimes shifts without resize events.
  const interval = setInterval(() => {
    if (!document.contains(el)) {
      clearInterval(interval);
      overlay.remove();
      return;
    }
    sync();
  }, 500);
}

// ---------------------------------------------------------------------------
// Value clamping — clamp any leverage input that's gone above MAX_LEVERAGE.
// Listens to input/change events on the element and forces values back down.
// ---------------------------------------------------------------------------

function watchInput(el) {
  if (watched.has(el)) return;

  const clamp = (reason) => {
    const v = Number(el.value);
    if (Number.isFinite(v) && v > MAX_LEVERAGE) {
      log(`clamping input (${reason}) from ${v} to ${MAX_LEVERAGE}`);
      setNativeValue(el, MAX_LEVERAGE);
      chrome.runtime.sendMessage({ type: "LL_BLOCKED", source: "input", detail: { from: v, to: MAX_LEVERAGE, reason } }).catch(() => {});
    }
  };

  watched.set(el, clamp);

  el.addEventListener("input", () => clamp("input event"), true);
  el.addEventListener("change", () => clamp("change event"), true);
  el.addEventListener("blur", () => clamp("blur event"), true);

  // Attribute mutations (some React libs set value as an attribute).
  try {
    const attrObs = new MutationObserver(() => clamp("attribute mutation"));
    attrObs.observe(el, { attributes: true, attributeFilter: ["value", "aria-valuenow", "max"] });
  } catch (_) {}

  // Initial clamp + scheduled re-clamps. React often populates the slider
  // asynchronously after the modal opens (e.g. fetches the current setting
  // server-side), so a one-shot initial clamp can miss it. We re-check at
  // several intervals over ~3s to catch the late update.
  clamp("initial");
  [50, 150, 400, 800, 1500, 3000].forEach((ms) =>
    setTimeout(() => {
      if (document.contains(el)) clamp(`+${ms}ms`);
      else watched.delete(el);
    }, ms)
  );
}

function scanAndClamp(root) {
  let inputs;
  try {
    inputs = findLeverageInputs(root === document ? document : (root.querySelectorAll ? root : document));
  } catch (_) {
    inputs = findLeverageInputs(document);
  }
  for (const el of inputs) {
    watchInput(el);
    if (el.type === "range") placeOverlay(el);
  }

  // Also look for slider-shaped non-input controls (e.g. div role="slider").
  const roleSliders = (root.querySelectorAll ? root : document).querySelectorAll('[role="slider"]');
  for (const el of roleSliders) {
    if (looksLikeLeverage(el)) placeOverlay(el);
  }
}

// ---------------------------------------------------------------------------
// Boot.
// ---------------------------------------------------------------------------

function start() {
  injectPageScript();
  scanAndClamp(document);

  observer = new MutationObserver((muts) => {
    for (const m of muts) {
      for (const n of m.addedNodes) {
        if (n.nodeType === 1) {
          scanAndClamp(n);
        }
      }
      if (m.type === "attributes" && m.target && m.target.nodeType === 1) {
        // An attribute change on an existing node — re-evaluate just that subtree.
        scanAndClamp(m.target.parentElement || document);
      }
    }
  });
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["aria-label", "data-testid", "role", "value", "name"],
  });

  log("content script active");
}

loadMax().then(start);
