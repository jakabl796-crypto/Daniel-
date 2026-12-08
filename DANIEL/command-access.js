"use strict";

const DEVELOPER_COMMANDS = new Set(["commands", "devil", "nik", "nm", "prefix", "uptime", "unsend", "addlok", "chat"]);
const ALLOWED_COMMANDS = new Set(DEVELOPER_COMMANDS);
const COMMAND_ALIASES = new Map([
  ["commands", "commands"], ["help", "commands"], ["اوامر", "commands"], ["الأوامر", "commands"], ["الاوامر", "commands"], ["مساعدة", "commands"],
  ["devil", "devil"], ["ديفل", "devil"],
  ["nik", "nik"], ["كنيات", "nik"],
  ["nm", "nm"],
  ["prefix", "prefix"], ["بادئة", "prefix"], ["بادئه", "prefix"],
  ["uptime", "uptime"], ["ابتايم", "uptime"], ["تشغيل", "uptime"],
  ["unsend", "unsend"], ["delete", "unsend"],
  ["addlok", "addlok"],
  ["chat", "chat"], ["شات", "chat"]
]);

function canonicalCommand(value) {
  const name = String(value || "").trim().toLocaleLowerCase("ar");
  return COMMAND_ALIASES.get(name) || name;
}

function canExecuteCommand({ cmd, isDeveloper }) {
  const name = canonicalCommand(cmd);
  return ALLOWED_COMMANDS.has(name) && isDeveloper === true;
}

module.exports = { canExecuteCommand, canonicalCommand, DEVELOPER_COMMANDS, ALLOWED_COMMANDS, COMMAND_ALIASES };
