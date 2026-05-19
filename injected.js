// Leverage Lock — page-world script.
// Runs in the page's JS context (not the content-script isolated world) so it
// can override window.fetch / XMLHttpRequest before the app's React code calls
// them. Communicates with the content script via window.postMessage.

(function () {
  const LOG = "[LeverageLock]";
  let MAX = 1;

  function log(...args) {
    console.log(LOG, ...args);
  }

  function notifyBlocked(detail) {
    try {
      window.postMessage({ __leverageLock: true, type: "LL_FETCH_BLOCKED", detail }, "*");
    } catch (_) {}
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || !data.__leverageLock) return;
    if (data.type === "LL_SET_MAX") {
      const n = Number(data.max);
      if (Number.isFinite(n) && n >= 1) {
        MAX = n;
        log("[page] max updated to", MAX);
      }
    }
  });

  // Tell the content script we're alive — it'll respond with the current max.
  window.postMessage({ __leverageLock: true, type: "LL_PAGE_READY" }, "*");

  // -------------------------------------------------------------------------
  // Heuristics for detecting/clamping leverage in a request payload.
  // Hyperliquid's API is a JSON POST to /exchange with an "action" object.
  // The leverage-update action looks like:
  //   { "type": "updateLeverage", "asset": <n>, "isCross": <bool>, "leverage": <n> }
  // We clamp the numeric "leverage" field anywhere it appears in the body
  // alongside leverage-update markers, and as a fallback scan generically for
  // any { leverage: number } that exceeds MAX.
  // -------------------------------------------------------------------------

  function clampLeverageInObject(obj, ctx) {
    if (!obj || typeof obj !== "object") return { mutated: false };
    let mutated = false;
    const visit = (node) => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) {
        for (const item of node) visit(item);
        return;
      }
      for (const k of Object.keys(node)) {
        const v = node[k];
        if (k === "leverage" && typeof v === "number" && v > MAX) {
          ctx.from = v;
          ctx.to = MAX;
          node[k] = MAX;
          mutated = true;
          log("rewriting payload leverage from", v, "to", MAX);
        } else if (v && typeof v === "object") {
          visit(v);
        }
      }
    };
    visit(obj);
    return { mutated };
  }

  function looksLikeHyperliquidApi(urlStr) {
    try {
      const u = new URL(urlStr, location.href);
      if (u.hostname.endsWith("hyperliquid.xyz")) return true;
    } catch (_) {}
    return false;
  }

  // -------------------------------------------------------------------------
  // fetch override.
  // -------------------------------------------------------------------------

  const origFetch = window.fetch;
  if (typeof origFetch === "function") {
    window.fetch = async function leverageLockFetch(input, init) {
      try {
        const url = typeof input === "string" ? input : (input && input.url) || "";
        if (looksLikeHyperliquidApi(url)) {
          let bodyText = null;
          let bodySource = null; // "init" | "request"

          if (init && typeof init.body === "string") {
            bodyText = init.body;
            bodySource = "init";
          } else if (input instanceof Request) {
            try {
              const clone = input.clone();
              bodyText = await clone.text();
              bodySource = "request";
            } catch (_) {}
          }

          if (bodyText && bodyText.includes("leverage")) {
            let parsed = null;
            try { parsed = JSON.parse(bodyText); } catch (_) {}
            if (parsed) {
              const ctx = {};
              const { mutated } = clampLeverageInObject(parsed, ctx);
              if (mutated) {
                const rewritten = JSON.stringify(parsed);
                notifyBlocked({ url, from: ctx.from, to: ctx.to, mode: "rewrite" });
                if (bodySource === "init") {
                  init = Object.assign({}, init, { body: rewritten });
                } else {
                  // Rebuild Request with the rewritten body.
                  const req = input;
                  const newInit = {
                    method: req.method,
                    headers: req.headers,
                    mode: req.mode,
                    credentials: req.credentials,
                    cache: req.cache,
                    redirect: req.redirect,
                    referrer: req.referrer,
                    integrity: req.integrity,
                    body: rewritten,
                  };
                  input = new Request(req.url, newInit);
                }
              }
            }
          }
        }
      } catch (e) {
        log("fetch override error (passing through):", e);
      }
      return origFetch.apply(this, arguments.length >= 2 ? [input, init] : [input]);
    };
    log("fetch override installed");
  }

  // -------------------------------------------------------------------------
  // XMLHttpRequest override — belt and suspenders in case any request path
  // doesn't go through fetch.
  // -------------------------------------------------------------------------

  const XHR = window.XMLHttpRequest;
  if (XHR && XHR.prototype) {
    const origOpen = XHR.prototype.open;
    const origSend = XHR.prototype.send;

    XHR.prototype.open = function (method, url) {
      this.__leverageLockUrl = url;
      this.__leverageLockMethod = method;
      return origOpen.apply(this, arguments);
    };

    XHR.prototype.send = function (body) {
      try {
        if (this.__leverageLockUrl && looksLikeHyperliquidApi(this.__leverageLockUrl) &&
            typeof body === "string" && body.includes("leverage")) {
          let parsed = null;
          try { parsed = JSON.parse(body); } catch (_) {}
          if (parsed) {
            const ctx = {};
            const { mutated } = clampLeverageInObject(parsed, ctx);
            if (mutated) {
              body = JSON.stringify(parsed);
              notifyBlocked({ url: this.__leverageLockUrl, from: ctx.from, to: ctx.to, mode: "rewrite-xhr" });
              return origSend.call(this, body);
            }
          }
        }
      } catch (e) {
        log("xhr override error (passing through):", e);
      }
      return origSend.apply(this, arguments);
    };
    log("XHR override installed");
  }
})();
