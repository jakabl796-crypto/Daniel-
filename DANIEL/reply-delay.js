"use strict";

// تأخير كل رسالة يرسلها البوت (ردود الأوامر وغيرها) مع مؤشر "يكتب..." لمحاكاة الكتابة البشرية.
// DANIEL_REPLY_DELAY_MS=0 يعطّله.
const REPLY_DELAY_MS = (() => {
  const raw = Number(process.env.DANIEL_REPLY_DELAY_MS);
  return Number.isFinite(raw) && raw >= 0 ? Math.min(raw, 30000) : 3000;
})();

function installTypingDelay(api, delayMs = REPLY_DELAY_MS) {
  if (!delayMs || typeof api?.sendMessage !== "function" || api.__danielTypingDelay) return false;
  const originalSend = api.sendMessage;
  const typing = (threadID, on) => {
    try {
      if (typeof api.sendTypingIndicator !== "function") return;
      if (typeof threadID !== "string" && typeof threadID !== "number") return;
      const result = api.sendTypingIndicator(String(threadID), on, { duration: delayMs + 2000 }, () => {});
      if (result && typeof result.catch === "function") result.catch(() => {});
    } catch {}
  };
  const delayed = function (...args) {
    const threadID = args[1];
    return new Promise((resolve, reject) => {
      typing(threadID, true);
      setTimeout(() => {
        typing(threadID, false);
        try {
          const result = originalSend.apply(this, args);
          if (result && typeof result.then === "function") result.then(resolve, reject);
          else resolve(result);
        } catch (error) { reject(error); }
      }, delayMs);
    });
  };
  Object.defineProperty(api, "sendMessage", { configurable: true, writable: true, value: delayed });
  Object.defineProperty(api, "__danielTypingDelay", { value: true, configurable: false });
  return true;
}

module.exports = { installTypingDelay, REPLY_DELAY_MS };
