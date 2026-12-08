"use strict";

const MAX_LEN = 5;
function sendMsg(api, text, threadID, replyTo) {
  return new Promise(resolve => {
    let finished = false;
    const finish = info => { if (finished) return; finished = true; clearTimeout(guard); resolve(info || null); };
    const guard = setTimeout(() => finish(null), 15000);
    try {
      const result = api.sendMessage(text, String(threadID), (err, info) => finish(err ? null : info), replyTo);
      if (result && typeof result.then === "function") result.then(finish, () => finish(null));
    } catch { finish(null); }
  });
}

module.exports = async (api, event, args, startTime, loadData, saveData, automicTimers, config, hostingInfo, botSentMessages, BOT_ID, builtInCommandNames, customCommandNames, commands, access = {}) => {
  const threadID = String(event?.threadID || "");
  if (!threadID) return;
  const reply = text => sendMsg(api, text, threadID, event?.messageID);
  const data = (await loadData()) || {};
  const oldPrefix = String(data.prefix || "/");
  const devIDs = [...(Array.isArray(config?.DEV_IDS) ? config.DEV_IDS : []), config?.DEV_ID]
    .map(value => String(value || "")).filter(Boolean);
  const isDev = access.isDeveloper === true || access.isDev === true || devIDs.includes(String(event?.senderID || ""));
  if (!isDev) return reply("⛔ هذا الأمر للمطورين فقط.");

  const rest = Array.isArray(args) ? args.slice(1) : [];
  if (!rest.length) return reply(`⚙️ البادئة الحالية: [${oldPrefix}]\n\nلتغييرها: ${oldPrefix}prefix <البادئة الجديدة>\nمثال: ${oldPrefix}prefix #`);
  const newPrefix = String(rest[0] || "");
  if (!newPrefix || /\s/.test(newPrefix)) return reply("⚠️ البادئة يجب ألا تكون فارغة أو تحتوي على مسافة.");
  if (newPrefix.length > MAX_LEN) return reply(`⚠️ البادئة طويلة جداً (أقصى ${MAX_LEN} أحرف).`);
  if (/[\u0000-\u001f]/.test(newPrefix)) return reply("⚠️ البادئة تحتوي على محارف غير مسموحة.");
  if (newPrefix === oldPrefix) return reply(`ℹ️ البادئة أصلاً هي [${newPrefix}].`);
  data.prefix = newPrefix;
  await saveData(data);
  return reply(`✅ تم تغيير البادئة.\nالقديمة: [${oldPrefix}] → الجديدة: [${newPrefix}]\n\nمثال: ${newPrefix}uptime`);
};
module.exports.aliases = ["prefix", "بادئة", "بادئه"];
