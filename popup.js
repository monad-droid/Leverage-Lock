// Leverage Lock — popup.
// Reads/writes the max-leverage setting in chrome.storage.sync.

const slider = document.getElementById("max");
const output = document.getElementById("maxOut");
const lockmark = document.getElementById("lockmark");
const dot = document.getElementById("dot");
const statusText = document.getElementById("statusText");
const hint = document.getElementById("hint");

function render(val) {
  slider.value = String(val);
  output.textContent = `${val}x`;
}

async function load() {
  const { maxLeverage } = await chrome.storage.sync.get({ maxLeverage: 1 });
  const n = Number(maxLeverage);
  // Clamp into [1, 3] for display in case storage holds a stale higher value.
  const clamped = Number.isFinite(n) && n >= 1 ? Math.min(n, 3) : 1;
  if (clamped !== n) {
    await chrome.storage.sync.set({ maxLeverage: clamped });
  }
  render(clamped);
}

async function save(val) {
  // Hard ceiling: 3x. Clamp regardless of what the input emits.
  const n = Math.max(1, Math.min(3, Number(val) || 1));
  await chrome.storage.sync.set({ maxLeverage: n });
  render(n);
}

slider.addEventListener("input", (e) => save(e.target.value));

// Show whether the active tab is Hyperliquid.
async function refreshStatus() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab && tab.url && tab.url.startsWith("https://app.hyperliquid.xyz")) {
      statusText.textContent = "Active on this tab";
      hint.textContent = "Slider drag is blocked; values are clamped.";
      lockmark.classList.remove("alert");
      dot.classList.remove("alert");
    } else {
      statusText.textContent = "Idle";
      hint.textContent = "Open app.hyperliquid.xyz to engage.";
    }
  } catch (_) {}
}

load();
refreshStatus();
