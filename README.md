# Leverage Lock

A Chrome extension that prevents leverage above a configurable max on
Hyperliquid (`app.hyperliquid.xyz`). Default cap is **1x**.

Three independent layers of defense:

1. **DOM overlay blocker.** A `MutationObserver` watches for the leverage UI
   and places an invisible, click-swallowing `<div>` over the slider so it
   can't be dragged at all.
2. **Event interception.** Any input/change event on a leverage input is
   clamped back down using React's native-setter workaround
   (`Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set`)
   plus a bubbling `input` event so React's value tracker sees the change.
3. **API-level interception.** A page-world script overrides `window.fetch`
   (and `XMLHttpRequest.send` as a backup) and inspects JSON bodies bound for
   `*.hyperliquid.xyz`. Any `"leverage": N` field with `N > max` is rewritten
   in-place to `max` before the request goes out.

## Install (unpacked)

1. Open `chrome://extensions`.
2. Toggle **Developer mode** on (top-right).
3. Click **Load unpacked** and select this directory.
4. Open `https://app.hyperliquid.xyz`.
5. Click the toolbar icon to set your max (1x–3x; hard ceiling). The
   badge is normally empty and briefly turns red `!` when a block fires.

## File layout

| File              | Role                                              |
|-------------------|---------------------------------------------------|
| `manifest.json`   | MV3 manifest                                      |
| `background.js`   | Service worker — badge text/color management      |
| `content.js`      | Content script — DOM watching, overlay, clamping  |
| `injected.js`     | Page-world script — `fetch`/`XHR` override        |
| `popup.html/.js/.css` | Settings UI                                   |
| `icons/`          | Toolbar icons                                     |

## Debugging

Every interception logs to the page console (or the service-worker console)
with the `[LeverageLock]` prefix. Look for:

- `content script active` — content script booted.
- `fetch override installed` / `XHR override installed` — page-world script
  ran successfully.
- `clamping input from X to Y` — clamp fired on a DOM input.
- `rewriting payload leverage from X to Y` — API payload rewritten.
- `overlay swallowed mousedown` — drag attempt blocked at the overlay.

## Selectors that may need tuning

Hyperliquid is a React app and its DOM isn't stable across releases. The
content script uses **broad heuristics** rather than brittle CSS selectors:

- Any `<input type="range">`, `<input type="number">`, or numeric inputmode
  input that either (a) has `leverage` in its `aria-label`, `name`, `id`,
  `data-testid`, or `placeholder`, or (b) has an ancestor (up to 6 levels)
  whose visible text contains the word "leverage".
- Any `[role="slider"]` element with the same ancestor-text rule.

After loading the extension live, watch the console. If the slider isn't
detected, inspect it in DevTools and adjust:

- `looksLikeLeverage(...)` in `content.js` — add additional attribute names
  or text patterns.
- `findLeverageInputs(...)` in `content.js` — add additional candidate
  selectors (e.g. a custom slider container class).

Similarly, the API interceptor in `injected.js` assumes leverage is sent as
a numeric JSON field literally named `leverage`. If Hyperliquid uses a
different field name (e.g. `lev`, `value`, or nests it in an action enum),
update `clampLeverageInObject(...)`.

## Notes

- The popup slider has a **hard ceiling of 3x** — both the UI input
  (`popup.html` `max="3"`, `popup.js` clamps to `[1,3]`) and the content
  script (`content.js` re-clamps anything read from storage to `Math.min(n, 3)`).
  This is intentional: the extension is for keeping you off high leverage,
  not for letting you opt back into 50x via the popup. Raising the ceiling
  requires editing both files deliberately.
- The overlay blocks drag and click on the slider only; the underlying input
  is still clamped, so if a different input (e.g. number field) is changed
  via keyboard, the event interceptor catches it.
- Settings sync across Chrome profiles via `chrome.storage.sync`.
