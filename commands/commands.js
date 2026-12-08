"use strict";

const DETAILS = [
  ["commands", "اوامر", "عرض قائمة الأوامر"],
  ["devil", "ديفل", "إعداد وإدارة الإرسال في المجموعة الحالية"],

["nik", "كنيات", "إدارة كنيات أعضاء المجموعة"],
  ["nm", "nm", "حماية اسم المجموعة"],
  ["prefix", "prefix", "تغيير بادئة الأوامر"],
  ["uptime", "ابتايم", "عرض مدة التشغيل والموارد"],
  ["unsend", "delete", "حذف رسالة البوت بالرد عليها"],
  ["addlok", "addlok", "حفظ حسابات وإضافتها إلى القروب بطلب المطور"],
  ["chat", "شات", "إنشاء صورة لآخر رسائل المحادثة"]
];

module.exports = async (api, event, args, startTime, loadData, saveData, timers, config, host, sent, botID, builtins, customs, commands, access = {}) => {
  if (access.isDeveloper !== true) return;
  const threadID = String(event?.threadID || "");
  if (!threadID) return;
  const data = await loadData();
  const prefix = String(data?.prefix || "/");
  const lines = ["╭━━〔 📚 أوامر DANIEL 〕━━╮", ""];
  for (const [name, alias, description] of DETAILS) {
    if (name !== "commands" && typeof commands?.[name] !== "function") continue;
    lines.push(`• ${prefix}${name}  (${prefix}${alias})`, `  ${description}`);
  }
  lines.push("", `ℹ️ البادئة الحالية: ${prefix}`, "🔒 جميع الأوامر للمطور المسجل فقط.");
  return api.sendMessage(lines.join("\n"), threadID, (err) => { if (err) console.error("[DANIEL COMMANDS]", err.message || err); }, event?.messageID);
};
module.exports.aliases = ["help", "اوامر", "الأوامر", "الاوامر", "مساعدة"];
