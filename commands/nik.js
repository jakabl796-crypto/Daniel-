"use strict";

// Nik: تغيير كنيات أعضاء المجموعة مع حفظ الأصل واسترجاعه وحماية اختيارية.
const CHANGE_GAP = 1000;
const PROTECT_INTERVAL = 3000;
const CALL_TIMEOUT = 30000;
const protections = new Map();
let resumed = false;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const norm = value => String(value || "").trim().toLowerCase().replace(/[أإآ]/g, "ا").replace(/ة/g, "ه");
const errText = error => String(error?.message || error?.error || error || "خطأ غير معروف");

function callApi(api, name, args) {
  return new Promise((resolve, reject) => {
    const fn = api?.[name];
    if (typeof fn !== "function") return reject(new Error(`المكتبة لا توفر الدالة ${name}`));
    let done = false;
    const finish = (error, value) => {
      if (done) return;
      done = true;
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
    let done = false;
    const finish = info => { if (done) return; done = true; clearTimeout(timer); resolve(info || null); };
    const timer = setTimeout(() => finish(null), 15000);
    try {
      const result = api.sendMessage(text, String(threadID), (error, info) => finish(error ? null : info), replyTo);
      if (result && typeof result.then === "function") result.then(finish, () => finish(null));
    } catch { finish(null); }
  });
}

function setNickname(api, nickname, threadID, userID) {
  const name = ["changeNickname", "setNickname", "nickname"].find(key => typeof api?.[key] === "function");
  if (!name) return Promise.reject(new Error("المكتبة لا توفر دالة تغيير الكنية"));
  return callApi(api, name, [String(nickname), String(threadID), String(userID)]);
}

async function getThreadInfo(api, threadID) {
  try { return await callApi(api, "getThreadInfo", [String(threadID)]); } catch { return null; }
}
const pickNicknames = info => {
  const value = info?.nicknames || info?.customNicknames;
  return value && typeof value === "object" ? value : {};
};
const timerKey = threadID => `nik_${threadID}`;

async function saveOriginals(loadData, saveData, threadID, nicknames, participantIDs) {
  const data = (await loadData()) || {};
  data.nikOriginal = data.nikOriginal || {};
  const bucket = data.nikOriginal[threadID] = data.nikOriginal[threadID] || {};
  for (const uid of participantIDs) if (!(uid in bucket)) bucket[uid] = String(nicknames[uid] || "");
  await saveData(data);
}
async function getOriginals(loadData, threadID) {
  const data = (await loadData()) || {};
  return data.nikOriginal?.[threadID] || null;
}
async function clearOriginals(loadData, saveData, threadID) {
  const data = (await loadData()) || {};
  if (data.nikOriginal) delete data.nikOriginal[threadID];
  await saveData(data);
}
async function setActiveNickname(loadData, saveData, threadID, nickname) {
  const data = (await loadData()) || {};
  data.nikActive = data.nikActive || {};
  if (nickname === null) delete data.nikActive[threadID];
  else data.nikActive[threadID] = nickname;
  await saveData(data);
}
async function getActiveNickname(loadData, threadID) {
  const data = (await loadData()) || {};
  return data.nikActive?.[threadID] || null;
}

function stopProtection(automicTimers, threadID) {
  const key = timerKey(threadID);
  const timer = automicTimers[key];
  if (timer) clearInterval(timer);
  delete automicTimers[key];
  protections.delete(String(threadID));
  return Boolean(timer);
}

function startProtection(ctx, threadID, nickname) {
  threadID = String(threadID);
  stopProtection(ctx.automicTimers, threadID);
  let busy = false;
  const handle = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      const info = await getThreadInfo(ctx.api, threadID);
      if (!info) return;
      const nicknames = pickNicknames(info);
      const ids = Array.isArray(info.participantIDs) ? info.participantIDs.map(String) : [];
      for (const uid of ids) {
        if (ctx.automicTimers[timerKey(threadID)] !== handle) break;
        if (uid === String(ctx.BOT_ID) || String(nicknames[uid] || "") === nickname) continue;
        try { await setNickname(ctx.api, nickname, threadID, uid); }
        catch (error) { console.warn(`[NIK] تعذر تحديث كنية عضو: ${errText(error).slice(0, 120)}`); }
        await sleep(CHANGE_GAP);
      }
    } catch (error) { console.warn("[NIK] خطأ في حماية الكنيات:", errText(error)); }
    finally { busy = false; }
  }, PROTECT_INTERVAL);
  ctx.automicTimers[timerKey(threadID)] = handle;
  protections.set(threadID, { nickname });
}

async function resumeAll(ctx) {
  const data = (await ctx.loadData()) || {};
  const active = data.nikActive || {};
  for (const [threadID, nickname] of Object.entries(active)) {
    if (typeof nickname === "string" && nickname && !ctx.automicTimers[timerKey(threadID)]) startProtection(ctx, threadID, nickname);
  }
  return Object.keys(active).length;
}

module.exports = async (api, event, args, startTime, loadData, saveData, automicTimers, config, hostingInfo, botSentMessages, BOT_ID, builtInCommandNames, customCommandNames, commands, access = {}) => {
  const threadID = String(event?.threadID || "");
  const messageID = event?.messageID;
  const senderID = String(event?.senderID || "");
  if (!threadID) return;
  const reply = text => sendMsg(api, text, threadID, messageID);
  const ctx = { api, loadData, saveData, automicTimers, BOT_ID };
  const data = (await loadData()) || {};
  const prefix = String(data.prefix || "/");
  const devIDs = [...(Array.isArray(config?.DEV_IDS) ? config.DEV_IDS : []), config?.DEV_ID].map(value => String(value || "")).filter(Boolean);
  const isDev = access.isDeveloper === true && devIDs.includes(senderID);
  if (!isDev) return reply("⛔ هذا الأمر للمطورين فقط.");
  if (!resumed) { resumed = true; await resumeAll(ctx); }

  const rest = args.slice(1);
  const key = norm(rest[0]);
  if (!rest.length) return reply(
    "👥 🛡️ Nik — تغيير الكنيات\n\n" +
    `• ${prefix}nik [الكنية الجديدة] — تغيير كنيات أعضاء المجموعة وتفعيل الحماية\n` +
    `• ${prefix}nik ايقاف — إيقاف الحماية فقط\n` +
    `• ${prefix}nik استرجاع — استرجاع الكنيات الأصلية المحفوظة\n` +
    `• ${prefix}nik حالة — عرض حالة الحماية\n\n` +
    "⚡ فاصل التغيير: ثانية واحدة لكل عضو."
  );

  if (["ايقاف", "off", "stop"].includes(key)) {
    const was = stopProtection(automicTimers, threadID);
    await setActiveNickname(loadData, saveData, threadID, null);
    return reply(was ? "🛑 توقفت حماية الكنيات؛ الكنيات الحالية لم تتغير." : "ℹ️ الحماية غير مفعّلة في هذه المجموعة.");
  }
  if (["حاله", "status"].includes(key)) {
    const active = Boolean(automicTimers[timerKey(threadID)]);
    const nickname = await getActiveNickname(loadData, threadID);
    return reply(`📡 حالة الكنيات\nالحماية: ${active ? "✅ شغالة" : "⏹ متوقفة"}\nالكنية: ${nickname || "—"}`);
  }
  if (["استرجاع", "رجع", "restore", "undo"].includes(key)) {
    const originals = await getOriginals(loadData, threadID);
    if (!originals || !Object.keys(originals).length) return reply("📭 لا توجد كنيات محفوظة للاسترجاع في هذه المجموعة.");
    stopProtection(automicTimers, threadID);
    await setActiveNickname(loadData, saveData, threadID, null);
    const ids = Object.keys(originals);
    await reply(`↩️ جارٍ استرجاع كنيات ${ids.length} عضو...`);
    let restored = 0;
    const failed = [];
    for (let i = 0; i < ids.length; i++) {
      try { await setNickname(api, originals[ids[i]], threadID, ids[i]); restored++; }
      catch { failed.push(ids[i]); }
      if (i < ids.length - 1) await sleep(CHANGE_GAP);
    }
    if (!failed.length) await clearOriginals(loadData, saveData, threadID);
    else {
      const latest = (await loadData()) || {};
      latest.nikOriginal = latest.nikOriginal || {};
      latest.nikOriginal[threadID] = Object.fromEntries(failed.map(uid => [uid, originals[uid]]));
      await saveData(latest);
    }
    return reply(`✅ تم استرجاع ${restored} من ${ids.length} كنية.` + (failed.length ? `\n❌ تعذر استرجاع ${failed.length}؛ بقيت محفوظة لإعادة المحاولة.` : ""));
  }

  const nickname = rest.join(" ").trim();
  if (!nickname) return reply(`⚠️ اكتب الكنية الجديدة.\nمثال: ${prefix}nik 🔥 عضو مميز`);
  if (nickname.length > 80) return reply("⚠️ الكنية طويلة جداً؛ الحد الأقصى 80 حرفاً.");
  const info = await getThreadInfo(api, threadID);
  const allIDs = Array.isArray(info?.participantIDs) ? info.participantIDs.map(String) : [];
  const members = allIDs.filter(uid => uid !== String(BOT_ID));
  if (!members.length) return reply("❌ تعذرت قراءة أعضاء المجموعة.");
  await saveOriginals(loadData, saveData, threadID, pickNicknames(info), members);
  await reply(`🔳 بدء تغيير الكنيات\n👥 الأعضاء: ${members.length}\n⚡ فاصل التغيير: ثانية واحدة\n🛡️ ستبدأ الحماية بعد الانتهاء.`);
  let changed = 0;
  const failed = [];
  for (let i = 0; i < members.length; i++) {
    try { await setNickname(api, nickname, threadID, members[i]); changed++; }
    catch { failed.push(members[i]); }
    if (i < members.length - 1) await sleep(CHANGE_GAP);
  }
  await setActiveNickname(loadData, saveData, threadID, nickname);
  startProtection(ctx, threadID, nickname);
  return reply(`${changed === members.length ? "✅ تم تغيير جميع الكنيات." : `⚠️ تم تغيير ${changed} من ${members.length}.`}\n📝 الكنية: [${nickname}]\n` +
    (failed.length ? `❌ فشل ${failed.length} عضو.\n` : "") +
    `🔁 الحماية تفحص كل ${PROTECT_INTERVAL / 1000} ثوانٍ.\n↩️ الاسترجاع: ${prefix}nik استرجاع\n🛑 إيقاف الحماية: ${prefix}nik ايقاف`);
};

module.exports.resumeAll = resumeAll;
module.exports.tuning = { CHANGE_GAP, PROTECT_INTERVAL };
module.exports._internals = { protections, timerKey, pickNicknames };
module.exports.aliases = ["nik", "كنيات"];
