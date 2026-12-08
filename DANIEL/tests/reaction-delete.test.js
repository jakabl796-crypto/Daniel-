"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createBotMessageTracker, captureBotMessages, handleReaction } = require("../reaction-delete");

test("only tracked bot messages in the same thread can be deleted by an authorized horse reaction", async () => {
  const tracker = createBotMessageTracker();
  tracker.add("bot-msg-1", "thread-1");
  const deleted = [];
  const api = { unsendMessage: async id => { deleted.push(id); } };
  const base = { type: "message_reaction", reaction: "🐴", messageID: "bot-msg-1", threadID: "thread-1", senderID: "admin-1" };
  assert.equal(await handleReaction({ api, event: { ...base, threadID: "thread-2" }, tracker, allowedUserIds: new Set(["admin-1"]) }), false);
  assert.equal(await handleReaction({ api, event: base, tracker, allowedUserIds: new Set(["member-1"]) }), false);
  assert.equal(await handleReaction({ api, event: { ...base, reaction: "❤️" }, tracker, allowedUserIds: new Set(["admin-1"]) }), false);
  assert.equal(await handleReaction({ api, event: base, tracker, allowedUserIds: new Set(["admin-1"]) }), true);
  assert.deepEqual(deleted, ["bot-msg-1"]);
  assert.equal(tracker.size, 0);
});

test("sendMessage tracking captures callback and promise message IDs", async () => {
  const tracker = createBotMessageTracker();
  const api = {
    sendMessage(text, threadID, callback) {
      callback(null, { messageID: `id-${text}` });
    }
  };
  assert.equal(captureBotMessages(api, tracker), true);
  await new Promise(resolve => api.sendMessage("hello", "thread-a", () => resolve()));
  assert.equal(tracker.has("id-hello", "thread-a"), true);
});

test("message tracker is bounded and does not expose untracked IDs", () => {
  const tracker = createBotMessageTracker(2);
  tracker.add("one", "room");
  tracker.add("two", "room");
  tracker.add("three", "room");
  assert.equal(tracker.size, 2);
  assert.equal(tracker.has("one", "room"), false);
  assert.equal(tracker.has("three", "room"), true);
  assert.equal(tracker.has("three", "other-room"), false);
});


test("reaction normalization accepts nested emoji payloads and alternate target message IDs", async () => {
  const tracker = createBotMessageTracker();
  tracker.add("bot-msg-2", "thread-2");
  const deleted = [];
  const api = { unsendMessage: async id => { deleted.push(id); } };
  const old = process.env.DANIEL_DELETE_REACTION;
  process.env.DANIEL_DELETE_REACTION = "🐴";
  try {
    const ok = await handleReaction({
      api, tracker, allowedUserIds: new Set(["dev-2"]),
      event: { type: "message_reaction", reaction: { emoji: "🐴" }, targetMessageID: "bot-msg-2", threadID: "thread-2", senderID: "dev-2" }
    });
    assert.equal(ok, true);
    assert.deepEqual(deleted, ["bot-msg-2"]);
  } finally {
    if (old === undefined) delete process.env.DANIEL_DELETE_REACTION;
    else process.env.DANIEL_DELETE_REACTION = old;
  }
});
