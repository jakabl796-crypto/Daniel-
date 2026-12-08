"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createCommandSafety } = require("../command-safety");

function event(overrides = {}) {
  return { type: "message", senderID: "123456", threadID: "room-1", messageID: "msg-1", body: "/فحص", ...overrides };
}

test("command safety rejects own, malformed, empty and overlong events", () => {
  const safety = createCommandSafety({ maxBodyLength: 10 });
  assert.equal(safety.acceptEvent(event(), "123456"), false);
  assert.equal(safety.acceptEvent(event({ messageID: "" }), "bot"), false);
  assert.equal(safety.acceptEvent(event({ body: "  " }), "bot"), false);
  assert.equal(safety.acceptEvent(event({ body: "/".repeat(11) }), "bot"), false);
  assert.equal(safety.acceptEvent(event({ type: "presence" }), "bot"), false);
});

test("duplicate events are accepted once", () => {
  const safety = createCommandSafety();
  const message = event();
  assert.equal(safety.acceptEvent(message, "bot"), true);
  assert.equal(safety.acceptEvent(message, "bot"), false);
  assert.equal(safety.snapshot().seenEvents, 1);
});

test("commands in one thread are serialized and sender cooldown is enforced", async () => {
  const safety = createCommandSafety({ cooldownMs: 25 });
  const first = safety.acquireCommand(event());
  assert.equal(typeof first, "function");
  assert.equal(safety.acquireCommand(event({ messageID: "msg-2" })), null, "a second command cannot overlap in the same thread");
  first();
  assert.equal(safety.acquireCommand(event({ messageID: "msg-3" })), null, "cooldown still applies after unlock");
  await new Promise(resolve => setTimeout(resolve, 35));
  const next = safety.acquireCommand(event({ messageID: "msg-4" }));
  assert.equal(typeof next, "function");
  next();
});
