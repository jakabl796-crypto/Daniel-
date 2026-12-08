"use strict";

// Nm — حماية اسم المجموعة. مستقل عن Devil و Devilpv و Nik.
const DEFAULT_INTERVAL = 5000;
const MIN_INTERVAL = 1000;
const CALL_TIMEOUT = 30000;
const UNIT_MS = { s: 1000, d: 60000, m: 60000 };
const protections = new Map();

const norm = value => String(value || "").trim().toLowerCase().replace(/[أإآ]/g, "ا").replace(/ة/g, "ه");
const errText = error => error?.message || error?.error || (typeof error === "string" ? error : "خطأ غير معروف");
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function callApi(api, name, args) {
  return new Promise((resolve, reject) => {
    const fn = api?.[name];
    if (typeof fn !== "function") return reject(new Error(`المكتبة لا توفر الدالة ${name}`));
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      error ? reject(error) : resolve(value);
    };
    const timer = setTimeout(() => finish(new Error("انتهت مهلة الطلب")), CALL_TIMEOUT);
    try {
      const result = fn.call(api, ...args, (error, value) => finish(error, value));
      if (result && typeof result.then === "function") result.then(value => finish(null, value), finish);
    } catch (error) { finish(error); }
  });
}

function sendMsg(api, text, threadID, replyTo) {
  return new Promise(resolve => {
    let settled = false;
    const finish = (error, info) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(error ? null : info || null);
    };
    const timer = setTimeout(() => finish(new Error("انتهت مهلة الإرسال")), 15000);
    try {
      const result = api.sendMessage(text, String(threadID), (error, info) => finish(error, info), replyTo);
      if (result && typeof result.then === "function") result.then(info => finish(null, info), error => finish(error));
    } catch (error) { finish(error); }
  });
}

function setTitle(api, title, threadID) {
  const methodName = ["setTitle", "changeThreadName", "setThreadName"].find(name => typeof api?.[name] === "function");
  if (!methodName) return Promise.reject(new Error("المكتبة لا توفر دالة تغيير اسم القروب"));
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = error => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      error ? reject(error) : resolve();
    };
    const timer = setTimeout(() => finish(new Error("انتهت مهلة تغيير الاسم")), CALL_TIMEOUT);
    try {
      const result = api[methodName](title, String(threadID), finish);
      if (result && typeof result.then === "function") result.then(() => finish(), finish);
    } catch (error) { finish(error); }
  });
}

async function getThreadInfo(api, threadID) {
  try { return await callApi(api, "getThreadInfo", [String(threadID)]); }
  catch (error) { console.log("[NM] تعذر قراءة معلومات المجموعة:", errText(error)); return null; }
}

function getCurrentTitle(info) {
  return info ? String(info.threadName ?? info.name ?? "") : null;
}
function timerKey(threadID) { return `nm_${String(threadID)}`; }
function parseInterval(token) {
  const match = /^(\d+(?:\.\d+)?)([sdm])$/i.exec(String(token || "").trim());
  if (!match) return null;
  const ms = Math.round(Number(match[1]) * UNIT_MS[match[2].toLowerCase()]);
  return ms > 0 ? Math.max(MIN_INTERVAL, ms) : null;
}
function fmtMs(ms) { return ms % 60000 === 0 ? `${ms / 60000}d` : `${Math.round(ms / 100) / 10}s`; }

async function setSaved(loadData, saveData, threadID, title, intervalMs) {
  const data = (await loadData()) || {};
  data.nmGuard = data.nmGuard || {};
  if (title === null) delete data.nmGuard[String(threadID)];
  else data.nmGuard[String(threadID)] = { title: String(title), intervalMs: Math.max(MIN_INTERVAL, Number(intervalMs) || DEFAULT_INTERVAL) };
  await saveData(data);
}
async function getSaved(loadData, threadID) {
  const data = (await loadData()) || {};
  return data.nmGuard?.[String(threadID)] || null;
}
async function getAllSaved(loadData) {
  const data = (await loadData()) || {};
  return data.nmGuard && typeof data.nmGuard === "object" ? data.nmGuard : {};
}

function stopProtection(automicTimers, threadID) {
  const id = String(threadID);
  const key = timerKey(id);
  protections.delete(id);
  if (automicTimers?.[key]) {
    clearInterval(automicTimers[key]);
    delete automicTimers[key];
    return true;
  }
  return false;
}

function startProtection(ctx, threadID, title, intervalMs) {
  const id = String(threadID);
  const safeTitle = String(title || "").trim();
  const safeInterval = Math.max(MIN_INTERVAL, Number(intervalMs) || DEFAULT_INTERVAL);
  if (!id || !safeTitle) throw new Error("معرّف المجموعة أو الاسم غير صالح");
  stopProtection(ctx.automicTimers, id);
  const key = timerKey(id);
  let busy = false;
  let stopped = false;
  const handle = setInterval(async () => {
    if (busy || stopped) return;
    busy = true;
    try {
      const info = await getThreadInfo(ctx.api, id);
      if (stopped || ctx.automicTimers[key] !== handle || !info) return;
      const current = getCurrentTitle(info);
      if (current !== null && current !== safeTitle) {
        try { await setTitle(ctx.api, safeTitle, id); }
        catch (error) { console.log("[NM] تعذر إعادة اسم القروب:", errText(error)); }
      }
    } catch (error) {
      console.log("[NM] خطأ في حماية الاسم:", errText(error));
    } finally { busy = false; }
  }, safeInterval);
  handle.unref?.();
  ctx.automicTimers[key] = handle;
  protections.set(id, { title: safeTitle, intervalMs: safeInterval });
  return handle;
}

async function resumeAll(ctx) {
  const saved = await getAllSaved(ctx.loadData);
  let restored = 0;
  for (const [threadID, item] of Object.entries(saved)) {
    if (!item || typeof item.title !== "string" || !item.title.trim()) continue;
    const intervalMs = Number(item.intervalMs);
    if (protections.has(String(threadID)) || ctx.automicTimers?.[timerKey(threadID)]) continue;
    startProtection(ctx, threadID, item.title, Number.isFinite(intervalMs) && intervalMs > 0 ? intervalMs : DEFAULT_INTERVAL);
    restored++;
  }
  return restored;
}

module.exports = async (
  api, event, args, startTime, loadData, saveData, automicTimers, config,
  hostingInfo, botSentMessages, BOT_ID, builtInCommandNames,
  customCommandNames, commands, access = {}
) => {
  const threadID = String(event?.threadID || "");
  const senderID = String(event?.senderID || "");
  if (!threadID) return;
  const reply = text => sendMsg(api, text, threadID, event?.messageID);
  const developerIds = [
    ...(Array.isArray(config?.DEV_IDS) ? config.DEV_IDS : []), config?.DEV_ID,
  ].map(value => String(value || "")).filter(Boolean);
  const isDeveloper = access.isDeveloper === true || access.isDev === true || developerIds.includes(senderID);
  if (!isDeveloper) return reply("⛔ هذا الأمر للمطورين فقط.");

  const prefix = String(((await loadData()) || {}).prefix || "/");
  const rest = Array.isArray(args) ? args.slice(1) : [];
  const key = norm(rest[0]);
  const ctx = { api, loadData, saveData, automicTimers };

  if (!rest.length) {
    const saved = await getSaved(loadData, threadID);
    return reply(
      "🛡️ Nm — حماية اسم القروب\n\n" +
      `• ${prefix}nm [الفاصل] [الاسم] — تفعيل الحماية\n` +
      `• ${prefix}nm [الفاصل] — حماية الاسم الحالي\n` +
      `• ${prefix}nm حالة — حالة الحماية\n` +
      `• ${prefix}nm off — إيقاف الحماية\n\n` +
      "⏱ الفاصل: 30s أو 5d أو 2m (الافتراضي 5s).\n" +
      (saved ? `الحماية المحفوظة: [${saved.title}] كل ${fmtMs(saved.intervalMs)}` : "لا توجد حماية محفوظة هنا.")
    );
  }

  if (["off", "ايقاف", "stop"].includes(key)) {
    if (["all", "الكل"].includes(norm(rest[1]))) {
      const data = (await loadData()) || {};
      const ids = new Set([...Object.keys(data.nmGuard || {}), ...protections.keys()]);
      for (const id of ids) stopProtection(automicTimers, id);
      data.nmGuard = {};
      await saveData(data);
      return reply(`🛑 تم إيقاف حماية الاسم في ${ids.size} قروب.`);
    }
    const was = stopProtection(automicTimers, threadID);
    await setSaved(loadData, saveData, threadID, null);
    return reply(was ? "🛑 تم إيقاف حماية اسم القروب." : "ℹ️ الحماية غير مفعّلة في هذه المجموعة.");
  }

  if (["حاله", "status"].includes(key)) {
    const saved = await getSaved(loadData, threadID);
    const active = Boolean(automicTimers?.[timerKey(threadID)]);
    return reply(
      "📡 حالة حماية الاسم\n\n" +
      `الحماية: ${active ? "✅ شغالة" : "⏹ متوقفة"}\n` +
      (saved ? `الاسم المحفوظ: [${saved.title}]\nالفاصل: كل ${fmtMs(saved.intervalMs)}` : "لا يوجد اسم محفوظ.")
    );
  }

  let intervalMs = DEFAULT_INTERVAL;
  let titleTokens = rest;
  const parsed = parseInterval(rest[0]);
  if (parsed !== null) { intervalMs = parsed; titleTokens = rest.slice(1); }
  let title = titleTokens.join(" ").trim();
  if (!title) {
    const info = await getThreadInfo(api, threadID);
    title = getCurrentTitle(info) || "";
    if (!title) return reply(`❌ تعذر قراءة اسم القروب. اكتب الاسم صراحةً: ${prefix}nm 30s اسم القروب`);
  }

  const info = await getThreadInfo(api, threadID);
  if (!info) return reply("❌ تعذر التحقق من معلومات المجموعة؛ لم يتم تفعيل الحماية.");
  await setSaved(loadData, saveData, threadID, title, intervalMs);
  startProtection(ctx, threadID, title, intervalMs);
  try {
    if (getCurrentTitle(info) !== title) await setTitle(api, title, threadID);
  } catch (error) {
    console.log("[NM] تعذر ضبط الاسم فوراً؛ ستعيد الحماية المحاولة:", errText(error));
    return reply("⚠️ حُفظت الحماية وشُغّلت. تعذر تغيير الاسم فوراً؛ ستعيد المحاولة في الفحص القادم.");
  }
  return reply(`🛡️ تم تفعيل حماية اسم القروب.\n📝 الاسم: [${title}]\n⏱ الفحص كل: ${fmtMs(intervalMs)}\n🛑 للإيقاف: ${prefix}nm off`);
};

module.exports.aliases = ["nm"];
module.exports.resumeAll = resumeAll;
module.exports._internals = { parseInterval, fmtMs, timerKey, protections, startProtection, stopProtection };
