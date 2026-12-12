"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const addlok = require("../../commands/addlok.js");

function store(initial) {
  let data = JSON.parse(JSON.stringify(initial));
  return { load: async () => JSON.parse(JSON.stringify(data)), save: async value => { data = JSON.parse(JSON.stringify(value)); }, get: () => data };
}
const leaveEvent = { type: "event", logMessageType: "log:unsubscribe", threadID: "100000000001", logMessageData: { leftParticipantFbId: "200000000009" } };

test("addlok keeps the saved list after adding someone (rotates instead of deleting)", async () => {
  const db = store({ addlok: { list: [{ uid: "111111", name: "A" }, { uid: "222222", name: "B" }, { uid: "333333", name: "C" }], enabledThreads: ["100000000001"] } });
  const added = [];
  const api = { addUserToGroup: (uid, thread, cb) => { added.push(uid); cb(null); } };
  assert.equal(await addlok.handleGroupLeave(api, leaveEvent, db.load, db.save, "999"), true);
  assert.deepEqual(db.get().addlok.list.map(item => item.uid), ["222222", "333333", "111111"]);
  await addlok.handleGroupLeave(api, leaveEvent, db.load, db.save, "999");
  assert.deepEqual(added, ["111111", "222222"]);
  assert.equal(db.get().addlok.list.length, 3);
});

test("addlok does not change the list when adding fails or a single account is saved", async () => {
  const failing = store({ addlok: { list: [{ uid: "111111", name: "A" }, { uid: "222222", name: "B" }], enabledThreads: ["100000000001"] } });
  await addlok.handleGroupLeave({ addUserToGroup: (u, t, cb) => cb(new Error("no")) }, leaveEvent, failing.load, failing.save, "999");
  assert.deepEqual(failing.get().addlok.list.map(item => item.uid), ["111111", "222222"]);
  const single = store({ addlok: { list: [{ uid: "111111", name: "A" }], enabledThreads: ["100000000001"] } });
  await addlok.handleGroupLeave({ addUserToGroup: (u, t, cb) => cb(null) }, leaveEvent, single.load, single.save, "999");
  assert.deepEqual(single.get().addlok.list.map(item => item.uid), ["111111"]);
});
