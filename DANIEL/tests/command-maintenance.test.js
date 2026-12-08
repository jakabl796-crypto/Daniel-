"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const access = require("../command-access");
const root = path.resolve(__dirname, "../..");

test("every loaded command and alias is developer-only", () => {
  for (const cmd of ["commands", "help", "اوامر", "devil", "ديفل", "nik", "كنيات", "nm", "prefix", "بادئة", "uptime", "ابتايم", "تشغيل", "unsend", "delete", "addlok"]) {
    assert.equal(access.canExecuteCommand({ cmd, isDeveloper: false, isOwner: true, isAdmin: true }), false, cmd);
    assert.equal(access.canExecuteCommand({ cmd, isDeveloper: true, isOwner: false, isAdmin: false }), true, cmd);
  }
  assert.equal(access.canExecuteCommand({ cmd: "help", isDeveloper: true }), true);
  assert.equal(access.canExecuteCommand({ cmd: "help", isDeveloper: false }), false);
  assert.equal(access.canExecuteCommand({ cmd: "mu", isDeveloper: true }), false);
});

test("the command dispatcher only loads allow-listed files and requires a prefix", () => {
  const source = fs.readFileSync(path.join(root, "DANIEL", "index.js"), "utf8");
  assert.match(source, /if \(!ALLOWED_COMMANDS\.has\(name\)\) continue/);
  assert.match(source, /if \(!body\.startsWith\(prefix\)\) return/);
  assert.match(source, /data\.prefix/);
  assert.match(source, /safety\.acceptEvent\(event, currentBotId\)/);
  assert.match(source, /safety\.acquireCommand\(event\)/);
});

test("dangerous legacy automation and dynamic execution are absent from active runtime files", () => {
  const runtimeFiles = [
    path.join(root, "DANIEL", "index.js"),
    ...fs.readdirSync(path.join(root, "commands")).filter(name => name.endsWith(".js")).map(name => path.join(root, "commands", name)),
  ];
  const combined = runtimeFiles.map(file => fs.readFileSync(file, "utf8")).join("\n");
  for (const pattern of [/new\s+Function\s*\(/, /\beval\s*\(/, /setInterval\s*\([^\n]*(?:autoReply|angel|nickname|group)/i, /sendTypingIndicator/, /cookies\.txt/, /--cookies(?:\s|,|\])/]) {
    assert.equal(pattern.test(combined), false, `unexpected unsafe behavior: ${pattern}`);
  }
});

test("the full DANIEL panel and independent session runtime are included", () => {
  assert.equal(fs.existsSync(path.join(root, "panel.js")), true);
  assert.equal(fs.existsSync(path.join(root, "public", "index.html")), true);
  assert.equal(fs.existsSync(path.join(root, "DANIEL", "index.js")), true);
  assert.equal(fs.existsSync(path.join(root, "DANIEL")), true);
});


test("Devil group targets restore without restoring retired Devilpv", () => {
  const source = fs.readFileSync(path.join(root, "DANIEL", "index.js"), "utf8");
  assert.match(source, /commands\.devil\?\.restoreRooms === "function"/);
  assert.match(source, /commands\.devil\.restoreRooms\(api, loadData, saveData, config, currentBotId, \[\]\)/);
  assert.doesNotMatch(source, /commands\.devilpv/);
  assert.match(source, /commands\.nik\?\.resumeAll === "function"/);
  assert.match(source, /const automicTimers = Object\.create\(null\)/);
  assert.match(source, /normalizeData\(readJson\(DATA_FILE, \{\}\)\)/);

  const devil = fs.readFileSync(path.join(root, "commands", "devil.js"), "utf8");
  assert.match(devil, /d\.devil\.rooms/);
  assert.equal(fs.existsSync(path.join(root, "commands", "devilpv.js")), false);
});

test("Nm is an independent developer-only command and restores saved group-name guards", () => {
  assert.equal(access.canExecuteCommand({ cmd: "nm", isDeveloper: false, isOwner: true, isAdmin: true }), false);
  assert.equal(access.canExecuteCommand({ cmd: "nm", isDeveloper: true, isOwner: false, isAdmin: false }), true);
  const source = fs.readFileSync(path.join(root, "DANIEL", "index.js"), "utf8");
  assert.match(source, /commands\.nm\?\.resumeAll === "function"/);
  assert.match(source, /commands\.nm\.resumeAll\(/);
  const command = fs.readFileSync(path.join(root, "commands", "nm.js"), "utf8");
  assert.match(command, /data\.nmGuard/);
  assert.match(command, /module\.exports\.resumeAll = resumeAll/);
  assert.match(command, /setInterval\(/);
  assert.match(command, /access\.isDeveloper === true/);
});


test("Prefix and Uptime are included in the developer allow-list", () => {
  assert.equal(access.ALLOWED_COMMANDS.has("prefix"), true);
  assert.equal(access.ALLOWED_COMMANDS.has("uptime"), true);
  assert.equal(access.DEVELOPER_COMMANDS.size, access.ALLOWED_COMMANDS.size);
  const source = fs.readFileSync(path.join(root, "DANIEL", "data-store.js"), "utf8");
  assert.match(source, /data\.prefix.length <= 5/);
});


test("Addlok is loaded only through the developer allow-list and is silent for non-developers", () => {
  assert.equal(access.ALLOWED_COMMANDS.has("addlok"), true);
  assert.equal(access.canExecuteCommand({ cmd: "addlok", isDeveloper: true }), true);
  assert.equal(access.canExecuteCommand({ cmd: "addlok", isDeveloper: false }), false);
  const command = fs.readFileSync(path.join(root, "commands", "addlok.js"), "utf8");
  assert.match(command, /if \(access\.isDeveloper !== true\) return/);
  assert.doesNotMatch(command, /devIDs\.length === 0/);
  const help = fs.readFileSync(path.join(root, "commands", "commands.js"), "utf8");
  assert.match(help, /\["addlok", "addlok"/);
});
