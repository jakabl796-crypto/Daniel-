"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeData } = require("../data-store");

test("data store preserves and sanitizes Nm protection settings", () => {
  const saved = normalizeData({
    prefix: "!",
    nmGuard: {
      "123456789": { title: "  DANIEL GROUP  ", intervalMs: 500 },
      "987654321": { title: "", intervalMs: 1000 },
      "bad-id": { title: "invalid", intervalMs: 1000 },
      "123456788": { title: "A".repeat(150), intervalMs: 999999999 }
    }
  });
  assert.equal(saved.prefix, "!");
  assert.deepEqual(Object.keys(saved.nmGuard).sort(), ["123456788", "123456789"]);
  assert.deepEqual(saved.nmGuard["123456789"], { title: "DANIEL GROUP", intervalMs: 1000 });
  assert.equal(saved.nmGuard["123456788"].title.length, 100);
  assert.equal(saved.nmGuard["123456788"].intervalMs, 86400000);
});

test("data store keeps independent Devil, Devilpv, Nik and Nm records", () => {
  const saved = normalizeData({
    devil: { "123456789": { enabled: true } },
    devilpv: { "987654321": { enabled: true } },
    nikOriginal: { "111111111": { name: "A" } },
    nikActive: { "111111111": true },
    nmGuard: { "222222222": { title: "Group", intervalMs: 5000 } }
  });
  assert.equal(saved.devil["123456789"].enabled, true);
  assert.equal(saved.devilpv["987654321"].enabled, true);
  assert.equal(saved.nikOriginal["111111111"].name, "A");
  assert.equal(saved.nikActive["111111111"], true);
  assert.equal(saved.nmGuard["222222222"].title, "Group");
});
