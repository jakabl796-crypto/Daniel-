"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const nm = require("../../commands/nm");

test("Nm parses supported intervals and enforces a one-second minimum", () => {
  const parse = nm._internals.parseInterval;
  assert.equal(parse("30s"), 30000);
  assert.equal(parse("1d"), 60000);
  assert.equal(parse("2m"), 120000);
  assert.equal(parse("0.5s"), 1000);
  assert.equal(parse("bad"), null);
  assert.equal(parse("0s"), null);
});

test("Nm uses a namespaced timer key", () => {
  assert.equal(nm._internals.timerKey("123"), "nm_123");
});


test("Nm starts the saved guard even when the immediate title update fails", async () => {
  let saved = {};
  const timers = Object.create(null);
  let sent = "";
  const api = {
    getThreadInfo(id, callback) { callback(null, { threadName: "Old title" }); },
    setTitle(title, id, callback) { callback(new Error("temporary failure")); },
    sendMessage(message, threadID, callback) { sent = message; callback(null, { messageID: "reply" }); }
  };
  await nm(api, { threadID: "123456789", senderID: "555555555", messageID: "source" }, ["nm", "New title"], Date.now(),
    async () => saved,
    async value => { saved = structuredClone(value); },
    timers,
    { DEV_IDS: ["555555555"] }, null, null, "999999999", [], [], {},
    { isDeveloper: true }
  );
  assert.equal(saved.nmGuard["123456789"].title, "New title");
  assert.ok(timers.nm_123456789);
  assert.match(sent, /ستعيد المحاولة/);
  nm._internals.stopProtection(timers, "123456789");
});
