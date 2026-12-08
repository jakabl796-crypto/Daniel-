"use strict";

const DEFAULTS = Object.freeze({
  cooldownMs: 1800,
  dedupeTtlMs: 5 * 60 * 1000,
  maxBodyLength: 1500,
  maxSeenEvents: 5000
});

function createCommandSafety(options = {}) {
  const opts = { ...DEFAULTS, ...options };
  const seen = new Map();
  const lastCommandAt = new Map();
  const activeThreads = new Set();

  function prune(now = Date.now()) {
    for (const [key, expiresAt] of seen) {
      if (expiresAt <= now) seen.delete(key);
      else break;
    }
    while (seen.size > opts.maxSeenEvents) {
      const oldest = seen.keys().next().value;
      if (oldest === undefined) break;
      seen.delete(oldest);
    }
    for (const [key, timestamp] of lastCommandAt) {
      if (now - timestamp > opts.cooldownMs * 4) lastCommandAt.delete(key);
    }
  }

  function acceptEvent(event, botId) {
    if (!event || !["message", "message_reply"].includes(event.type)) return false;
    const senderId = String(event.senderID || "");
    const threadId = String(event.threadID || "");
    const messageId = String(event.messageID || "");
    const body = typeof event.body === "string" ? event.body : "";
    if (!senderId || !threadId || !messageId) return false;
    if (senderId === String(botId || "")) return false;
    if (!body.trim() || body.length > opts.maxBodyLength) return false;

    const now = Date.now();
    prune(now);
    const key = `${threadId}:${messageId}`;
    if (seen.has(key)) return false;
    seen.set(key, now + opts.dedupeTtlMs);
    return true;
  }

  function acquireCommand(event) {
    const threadId = String(event?.threadID || "");
    const senderId = String(event?.senderID || "");
    if (!threadId || !senderId || activeThreads.has(threadId)) return null;
    const now = Date.now();
    prune(now);
    const key = `${threadId}:${senderId}`;
    const previous = lastCommandAt.get(key) || 0;
    if (now - previous < opts.cooldownMs) return null;
    activeThreads.add(threadId);
    lastCommandAt.set(key, now);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      activeThreads.delete(threadId);
    };
  }

  return {
    acceptEvent,
    acquireCommand,
    snapshot: () => ({
      seenEvents: seen.size,
      activeThreads: activeThreads.size,
      cooldownEntries: lastCommandAt.size,
      maxBodyLength: opts.maxBodyLength,
      cooldownMs: opts.cooldownMs
    })
  };
}

module.exports = { createCommandSafety, DEFAULTS };
