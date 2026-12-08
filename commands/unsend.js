"use strict";

module.exports = async (
  api,
  event,
  args,
  startTime,
  loadData,
  saveData,
  automicTimers,
  config,
  hostingInfo,
  botSentMessages,
  BOT_ID,
  builtInCommandNames,
  customCommandNames,
  commands,
  access = {}
) => {
  const threadID = event && event.threadID;
  const reply = event && event.messageReply;

  const botID =
    BOT_ID ||
    (typeof api.getCurrentUserID === "function"
      ? api.getCurrentUserID()
      : null);

  if (access.isDeveloper !== true) return false;

  if (!threadID || !reply || !reply.messageID) {
    console.log("[UNSEND] Reply to a bot message first.");
    return false;
  }

  if (
    !botID ||
    !reply.senderID ||
    String(reply.senderID) !== String(botID)
  ) {
    console.log("[UNSEND] The replied message was not sent by this bot.");
    return false;
  }

  const replyThreadID = reply.threadID || reply.thread_id;

  if (
    replyThreadID &&
    String(replyThreadID) !== String(threadID)
  ) {
    console.log("[UNSEND] The replied message does not belong to this chat.");
    return false;
  }

  try {
    await api.unsendMessage(
      String(reply.messageID),
      String(threadID)
    );

    if (Array.isArray(botSentMessages?.[threadID])) {
      botSentMessages[threadID] = botSentMessages[threadID].filter(
        id => String(id) !== String(reply.messageID)
      );
    }

    console.log("[UNSEND] Deleted target message:", reply.messageID);
    return true;
  } catch (error) {
    console.error("[UNSEND] Message deletion failed:", error);
    return false;
  }
};

module.exports.aliases = ["delete"];
