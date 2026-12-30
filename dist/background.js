const s = /* @__PURE__ */ new Set([
  "https://web.telegram.org",
  "https://webk.telegram.org",
  "https://weba.telegram.org"
]);
function f(t) {
  if (t.startsWith("blob:"))
    try {
      const e = new URL(t.slice(5));
      return s.has(e.origin);
    } catch {
      return !1;
    }
  try {
    const e = new URL(t);
    return e.protocol === "https:" && s.has(e.origin);
  } catch {
    return !1;
  }
}
const l = 240;
function u(t) {
  const e = t.replace(/[\u0000-\u001f\u007f]/g, "").replace(/[<>:"/\\|?*]/g, "_").replace(/[. ]+$/g, "");
  if (!e || /^\.+$/.test(e) || !e.trim())
    return `telegram-video-${Date.now()}.mp4`;
  if (e.length <= l)
    return e;
  const r = e.lastIndexOf(".");
  if (r > 0 && e.length - r <= 12) {
    const n = e.slice(r);
    return `${e.slice(0, l - n.length).replace(/[. ]+$/g, "")}${n}`;
  }
  return e.slice(0, l).replace(/[. ]+$/g, "");
}
chrome.runtime.onMessage.addListener(
  (t, e, r) => {
    if (!t || typeof t != "object" || t.type !== "TGVD_DOWNLOAD_URL")
      return !1;
    if (e.id !== chrome.runtime.id || !e.tab)
      return r({ ok: !1, error: "Unauthorized sender" }), !1;
    const { url: n, filename: o } = t;
    if (typeof n != "string" || !f(n))
      return r({ ok: !1, error: "Unsupported download URL" }), !1;
    const c = u(typeof o == "string" ? o : "");
    return chrome.downloads.download(
      {
        url: n,
        filename: c,
        saveAs: !1,
        conflictAction: "uniquify"
      },
      (a) => {
        const i = chrome.runtime.lastError;
        if (i || typeof a != "number") {
          r({
            ok: !1,
            error: i?.message ?? "Browser download failed to start"
          });
          return;
        }
        r({ ok: !0, downloadId: a });
      }
    ), !0;
  }
);
