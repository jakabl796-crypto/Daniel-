"use strict";

const MAX_TRACKED_MESSAGES = 1500;

function createBotMessageTracker(limit = MAX_TRACKED_MESSAGES) {
  const ids = new Map();

  return {
    add(messageID, threadID) {
      const id = String(messageID || "").trim();
      if (!id) return false;
      ids.set(id, { threadID: String(threadID || "") });
      while (ids.size > limit) ids.delete(ids.keys().next().value);
      return true;
    },

    has(messageID, threadID) {
      const record = ids.get(String(messageID || ""));
      return Boolean(record &&
        (!threadID || !record.threadID || record.threadID === String(threadID)));
    },

    delete(messageID) {
      return ids.delete(String(messageID || ""));
    },

    get size() {
      return ids.size;
    }
  };
}

function captureBotMessages(api, tracker) {
  if (!api || typeof api.sendMessage !== "function" || api.__danielSendTracking) {
    return false;
  }

  const original = api.sendMessage;

  const wrapped = function (...args) {
    const threadID = args[1];
    const callbackIndex = 2;
    const originalCallback =
      typeof args[callbackIndex] === "function" ? args[callbackIndex] : null;

    let captured = false;

    const capture = info => {
      if (captured) return;

      const messageID = typeof info === "string" ? info : info && (
        info.messageID || info.messageId || info.id ||
        info.message?.messageID || info.message?.messageId || info.message?.id
      );

      if (messageID) {
        captured = true;
        tracker.add(messageID, threadID);
        console.log("[DANIEL TRACK] captured", {
          messageID: String(messageID).slice(0, 18),
          threadID: String(threadID || "").slice(0, 18),
          tracked: tracker.size
        });
      }
    };

    args[callbackIndex] = function (error, info) {
      if (!error) capture(info);
      if (originalCallback) return originalCallback.apply(this, arguments);
    };

    const result = original.apply(this, args);

    if (result && typeof result.then === "function") {
      result.then(capture, () => {});
    }

    return result;
  };

  try {
    Object.defineProperty(api, "sendMessage", {
      configurable: true,
      writable: true,
      value: wrapped
    });

    Object.defineProperty(api, "__danielSendTracking", {
      value: true,
      configurable: false
    });

    return true;
  } catch {
    return false;
  }
}

function normalizeReaction(event) {
  const value = event?.reaction ?? event?.reactionEmoji ?? event?.emoji ?? "";

  if (typeof value === "string") return value.trim();

  if (value && typeof value === "object") {
    return String(value.emoji || value.name || value.text || "").trim();
  }

  return "";
}

async function unsend(api, messageID, threadID) {
  if (typeof api?.unsendMessage !== "function") {
    throw new Error("unsendMessage غير متاحة");
  }

  if (!messageID || !threadID) {
    throw new Error("messageID و threadID مطلوبان للحذف");
  }

  // نفس طريقة FELIX تماماً: وسيطان فقط.
  return await api.unsendMessage(
    String(messageID),
    String(threadID)
  );
}

async function handleReaction({ api, event, tracker, allowedUserIds }) {
  if (!event || event.type !== "message_reaction") return false;

  const trigger = String(process.env.DANIEL_DELETE_REACTION || "🐴").trim();
  if (!trigger || normalizeReaction(event) !== trigger) return false;

  const messageID = String(
    event.messageID || event.messageId ||
    event.targetMessageID || event.targetMessageId || ""
  );

  const threadID = String(event.threadID || "");
  const senderID = String(event.senderID || event.userID || "");

  if (!messageID || !threadID || !senderID) return false;
  if (!allowedUserIds?.has(senderID)) return false;
  if (!tracker?.has(messageID, threadID)) return false;

  await unsend(api, messageID, threadID);
  tracker.delete(messageID);
  return true;
}

module.exports = {
  createBotMessageTracker,
  captureBotMessages,
  normalizeReaction,
  handleReaction
};
