"use strict";

// =====================================================================
//  Devil — تكرار رسائل ذكي
//  اتفاقيات بوتك: args[0] = اسم الأمر، و loadData() / saveData(data) بدون مفتاح.
// =====================================================================

// ضبط الأزمنة (قابل للتعديل من الخارج للاختبار: module.exports.tuning)
const tuning = {
  pollMs: 3000,                 // فحص رسائل الأشخاص
  silenceMs: 16 * 60 * 1000,    // الخروج بعد 16 دقيقة من آخر رد بشري
  pauseMs: 0,                  // لا توجد مهلة إضافية بعد بلوغ 16 دقيقة
  minDelayMs: 1000,             // أقل فاصل بين رسالتين (حماية من الحلقة السريعة)
  idleRetryMs: 5000,            // انتظار اكتمال المعلومات
  windowMinMs: 12 * 1000,       // أقل فاصل في الوضع العشوائي (مثل 1d): 12 ثانية
};

const UNIT_MS = { s: 1000, d: 60 * 1000, m: 60 * 1000 };
const CALL_TIMEOUT = 30000;

// القروبات الشغالة: threadID -> room
const rooms = new Map();
let resumed = false;

// ---------------------------------------------------------------------
//  Helpers
// ---------------------------------------------------------------------
const norm = s =>
  String(s || "")
    .trim()
    .toLowerCase()
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه");

const errText = e =>
  (e && (e.message || e.error || (typeof e === "string" ? e : ""))) || "خطأ غير معروف";

function callApi(api, name, args) {
  return new Promise((resolve, reject) => {
    const fn = api && api[name];
    if (typeof fn !== "function") return reject(new Error(`المكتبة لا توفر الدالة ${name}`));

    let done = false;
    const finish = (err, val) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      err ? reject(err) : resolve(val);
    };
    const timer = setTimeout(() => finish(new Error("انتهت مهلة الطلب")), CALL_TIMEOUT);

    try {
      const result = fn.call(api, ...args, (err, val) => finish(err, val));
      if (result && typeof result.then === "function") {
        result.then(v => finish(null, v), e => finish(e));
      }
    } catch (e) {
      finish(e);
    }
  });
}

function sendMsg(api, text, threadID, replyTo) {
  return new Promise(resolve => {
    let finished = false;
    const finish = info => {
      if (finished) return;
      finished = true;
      clearTimeout(guard);
      resolve(info || null);
    };
    const guard = setTimeout(() => finish(null), 15000);
    try {
      const result = api.sendMessage(text, String(threadID), (err, info) => finish(err ? null : info), replyTo);
      if (result && typeof result.then === "function") result.then(finish, () => finish(null));
    } catch {
      finish(null);
    }
  });
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

const fmtMs = ms => (ms % 60000 === 0 ? `${ms / 60000}d` : `${Math.round(ms / 100) / 10}s`);

// ---------------------------------------------------------------------
//  Timer parsing
//    56s            -> ثابت كل 56 ثانية
//    1d             -> في كل مرة رقم عشوائي من 12 إلى 60 ثانية
//    25s 48s | 25s-48s | 5d 7d -> عشوائي بين الرقمين
//    ثابت 1d        -> ثابت كل دقيقة
//    عشوائي 56s     -> عشوائي داخل 56 ثانية
// ---------------------------------------------------------------------
function parseDur(tok) {
  const m = /^(\d+(?:\.\d+)?)([sdm])$/i.exec(String(tok).trim());
  if (!m) return null;
  return { ms: Math.round(parseFloat(m[1]) * UNIT_MS[m[2].toLowerCase()]), unit: m[2].toLowerCase() };
}

function parseTimer(tokens) {
  const list = tokens.slice();
  let force = null;

  const first = norm(list[0]);
  if (["ثابت", "fixed"].includes(first)) { force = "fixed"; list.shift(); }
  else if (["عشوائي", "rand", "random"].includes(first)) { force = "window"; list.shift(); }

  const parts = list.flatMap(t => String(t).split("-")).filter(Boolean);
  if (!parts.length || parts.length > 2) return null;

  const vals = parts.map(parseDur);
  if (vals.some(v => v === null || !(v.ms > 0))) return null;

  const floor = tuning.minDelayMs;

  // رقمان: عشوائي بينهما
  if (vals.length === 2) {
    if (force) return null;
    const a = Math.max(floor, vals[0].ms);
    const b = Math.max(floor, vals[1].ms);
    return { mode: "range", min: Math.min(a, b), max: Math.max(a, b) };
  }

  const v = vals[0];
  const mode = force || (v.unit === "s" ? "fixed" : "window");

  if (mode === "fixed") {
    const ms = Math.max(floor, v.ms);
    return { mode: "fixed", min: ms, max: ms };
  }
  // وضع عشوائي داخل المدة: 1d => رقم عشوائي من 12 إلى 60 ثانية، 2d => من 12 إلى 120
  const max = Math.max(floor, v.ms);
  const min = Math.min(Math.max(floor, tuning.windowMinMs), max);
  return { mode: "window", min, max };
}

function describeTimer(t) {
  if (!t) return "—";
  if (t.mode === "fixed") return `ثابت كل ${fmtMs(t.min)}`;
  return `عشوائي بين ${fmtMs(t.min)} و${fmtMs(t.max)}`;
}

function nextDelay(t) {
  if (!t) return tuning.idleRetryMs;
  // ثواني كاملة مختلفة في كل مرة (مثل 12 ثم 44 ثم 17)
  const raw = t.min + Math.random() * (t.max - t.min);
  const whole = Math.round(raw / 1000) * 1000;
  return Math.min(t.max, Math.max(t.min, whole));
}

// ---------------------------------------------------------------------
//  Room engine
// ---------------------------------------------------------------------
async function getCfg(ctx) {
  const d = (await ctx.loadData()) || {};
  return d.devil || {};
}

async function persistRoom(ctx, tid, on) {
  const d = (await ctx.loadData()) || {};
  d.devil = d.devil || {};
  const set = new Set((d.devil.rooms || []).map(String));
  on ? set.add(String(tid)) : set.delete(String(tid));
  d.devil.rooms = [...set];
  await ctx.saveData(d);
}

async function post(room, text) {
  const info = await sendMsg(room.ctx.api, text, room.tid);
  if (info && info.messageID && Array.isArray(room.ctx.botSentMessages)) {
    try { room.ctx.botSentMessages.push(info.messageID); } catch {}
  }
  return info;
}

function isHuman(room, m) {
  const { BOT_ID, botSentMessages } = room.ctx;
  if (!m || !m.messageID) return false;
  if (String(m.senderID) === String(BOT_ID)) return false;
  if (Array.isArray(botSentMessages) && botSentMessages.includes(m.messageID)) return false;
  return true;
}

// أحدث رسالة من إنسان؛ ترجع وقتها أو 0
async function latestHumanTs(room) {
  let history;
  try {
    history = await callApi(room.ctx.api, "getThreadHistory", [room.tid, 15, null]);
  } catch {
    return null;
  }
  if (!Array.isArray(history)) return null;

  let ts = 0;
  for (const m of history) {
    if (!isHuman(room, m)) continue;
    const raw = Number(m.timestamp) || 0;
    const t = raw > 0 && raw < 1e12 ? raw * 1000 : raw;
    if (t > ts) ts = t;
  }
  return ts;
}

// حلقة الإرسال: رسالة الآن ثم فاصل عشوائي/ثابت
async function sendLoop(room) {
  clearTimeout(room.timer);
  if (room.stopped || room.state !== "active") return;

  const cfg = await getCfg(room.ctx);
  if (!cfg.message || !cfg.timer) {
    room.timer = setTimeout(() => sendLoop(room), tuning.idleRetryMs); // ينتظر المعلومات
    return;
  }

  await post(room, cfg.message);
  if (room.stopped || room.state !== "active") return;

  room.timer = setTimeout(() => sendLoop(room), nextDelay(cfg.timer));
}

// عند بلوغ مهلة الصمت نوقف الإرسال ثم نخرج في دورة المراقبة التالية
async function enterPause(room) {
  clearTimeout(room.timer);
  room.state = "paused";
  room.pausedAt = Date.now();
  console.log(`[DEVIL] ${room.tid}: لم يصل رد لمدة 16 دقيقة؛ سيخرج في فحص المراقبة التالي`);
}

async function leaveRoom(room) {
  const { ctx, tid } = room;
  stopRoom(tid);
  try { await persistRoom(ctx, tid, false); } catch {}

  try {
    await callApi(ctx.api, "removeUserFromGroup", [String(ctx.BOT_ID), String(tid)]);
    console.log(`[DEVIL] ${tid}: خرج من القروب لعدم وجود رد بشري`);
  } catch (e) {
    console.log(`[DEVIL] ${tid}: تعذر الخروج من القروب:`, errText(e));
  }
}

function stopRoom(tid) {
  const room = rooms.get(String(tid));
  if (!room) return false;
  room.stopped = true;
  clearTimeout(room.timer);
  clearTimeout(room.watch);
  rooms.delete(String(tid));
  return true;
}

function startRoom(ctx, tid) {
  tid = String(tid);
  stopRoom(tid);

  const room = {
    ctx,
    tid,
    stopped: false,
    state: "active",       // active | paused
    timer: null,
    watch: null,
    lastHuman: Date.now(),
    historyInitialized: false,
    pausedAt: 0,
  };
  rooms.set(tid, room);

  const tick = async () => {
    if (room.stopped) return;

    try {
      const ts = await latestHumanTs(room);
      if (room.stopped) return;
      // لا نخرج من القروب إذا تعذر جلب السجل؛ ننتظر فحصاً ناجحاً.
      if (ts !== null) {
        if (!room.historyInitialized) {
          room.lastHuman = ts || Date.now();
          room.historyInitialized = true;
        } else if (ts > room.lastHuman) {
          room.lastHuman = ts;
          if (room.state === "paused") {
            room.state = "active";
            room.pausedAt = 0;
            console.log(`[DEVIL] ${tid}: رد بشري، استئناف`);
            sendLoop(room);
          }
        }

        const now = Date.now();
        if (room.state === "active" && now - room.lastHuman >= tuning.silenceMs) {
          await enterPause(room);
        } else if (room.state === "paused" && room.pausedAt) {
          return leaveRoom(room);
        }
      }
    } catch (e) {
      console.log("[DEVIL] خطأ في المراقبة:", errText(e));
    }

    if (!room.stopped) room.watch = setTimeout(tick, tuning.pollMs);
  };

  sendLoop(room);
  room.watch = setTimeout(tick, tuning.pollMs);
  return room;
}

// استئناف القروبات المحفوظة (يمكن استدعاؤه عند تشغيل البوت)
async function restoreRooms(api, loadData, saveData, config, BOT_ID, botSentMessages) {
  resumed = true;
  const ctx = { api, loadData, saveData, config, BOT_ID, botSentMessages };
  const d = (await loadData()) || {};
  const saved = (d.devil && d.devil.rooms) || [];
  for (const tid of saved) {
    if (!rooms.has(String(tid))) startRoom(ctx, tid);
  }
  return saved.length;
}

// ---------------------------------------------------------------------
//  Command
// ---------------------------------------------------------------------
module.exports = async (
  api,
  event,
  args,
  startTime,
  loadData,
  saveData,
  automicTimers,
  config,
  hostingInfo,
  botSentMessages,
  BOT_ID,
  builtInCommandNames,
  customCommandNames,
  commands,
  access = {}
) => {
  const threadID = String((event && event.threadID) || "");
  const messageID = event && event.messageID;
  const senderID = String((event && event.senderID) || "");
  if (!threadID) return;

  const reply = text => sendMsg(api, text, threadID, messageID);
  const ctx = { api, loadData, saveData, config, BOT_ID, botSentMessages };

  const data = (await loadData()) || {};
  const prefix = String(data.prefix || "!");
  data.devil = data.devil || {};

  // ---------------- للمطور فقط ----------------
  const devIDs = [
    ...(Array.isArray(config && config.DEV_IDS) ? config.DEV_IDS : []),
    config && config.DEV_ID,
  ]
    .map(v => String(v || ""))
    .filter(Boolean);

  const isDev =
    access.isDeveloper === true ||
    access.isDev === true ||
    devIDs.length === 0 ||
    devIDs.includes(senderID);

  if (!isDev) return reply("⛔ هذا الأمر للمطورين فقط.");

  // استئناف القروبات المحفوظة مرة واحدة بعد تشغيل البوت
  if (!resumed) {
    resumed = true;
    await restoreRooms(api, loadData, saveData, config, BOT_ID, botSentMessages);
  }

  const save = () => saveData(data);
  const rest = args.slice(1);
  const key = norm(rest[0]);

  // نص الرسالة كما كتبه المطور (بأسطره) بعد اسم الأمر
  const rawAfterCommand = () =>
    String((event && event.body) || "").replace(/^\s*\S+\s*/, "");

  // ======================= مساعدة =======================
  if (!rest.length && !(event.messageReply && event.messageReply.body)) {
    return reply(
      "😈 Devil — تكرار رسائل ذكي\n\n" +
        `• ${prefix}devil <الرسالة>   حفظ الرسالة\n` +
        `• ${prefix}devil مؤقت <الفاصل>   حفظ الزمن\n` +
        `• ${prefix}devil room   تفعيله في هذا القروب\n` +
        `• ${prefix}devil off room   إيقافه هنا\n` +
        `• ${prefix}devil 🌐   عرض المعلومات\n` +
        `• ${prefix}devil تحديث   مسح المعلومات لإدخالها من جديد\n\n` +
        "⏱ صيغ المؤقت (s ثواني | d دقائق):\n" +
        "• 56s  ثابت كل 56 ثانية\n" +
        "• 1d   عشوائي داخل الدقيقة (من 12 إلى 60 ثانية)\n" +
        "• 25s 48s  أو  5d 7d   عشوائي بين الرقمين\n" +
        "• ثابت 1d  /  عشوائي 56s"
    );
  }

  // ======================= مؤقت =======================
  if (["مؤقت", "موقت", "timer"].includes(key) || key === "مؤقت") {
    const tokens = rest.slice(1);
    if (!tokens.length) {
      return reply(`⏱ المؤقت الحالي: ${describeTimer(data.devil.timer)}`);
    }
    const t = parseTimer(tokens);
    if (!t) {
      return reply(
        "⚠️ صيغة غير صحيحة.\nأمثلة: 56s  |  1d  |  25s 48s  |  5d 7d  |  ثابت 1d"
      );
    }
    data.devil.timer = t;
    await save();
    return reply(`✅ تم حفظ المؤقت: ${describeTimer(t)}`);
  }

  // ======================= room =======================
  if (["room", "غرفه", "روم"].includes(key) && rest.length === 1) {
    await restoreSafe(ctx);
    startRoom(ctx, threadID);
    await persistRoom(ctx, threadID, true);

    const d = (await loadData()) || {};
    const cfg = d.devil || {};
    const missing = [];
    if (!cfg.message) missing.push(`الرسالة (${prefix}devil <النص>)`);
    if (!cfg.timer) missing.push(`المؤقت (${prefix}devil مؤقت 30s)`);

    return reply(
      "😈 تم تفعيل Devil في هذا القروب.\n" +
        (missing.length
          ? `⚠️ ناقص: ${missing.join(" و")}. سيبدأ الإرسال فور اكتمالها.`
          : `📝 الرسالة: ${cfg.message}\n⏱ المؤقت: ${describeTimer(cfg.timer)}`) +
        "\n\n👀 إذا لم يصل أي رد بشري لمدة 16 دقيقة من آخر رسالة، يخرج DANIEL من هذا القروب تلقائياً."
    );
  }

  // ======================= off room =======================
  if (key === "off" || key === "ايقاف") {
    const sub = norm(rest[1]);

    if (["all", "الكل"].includes(sub)) {
      const ids = [...rooms.keys()];
      ids.forEach(stopRoom);
      data.devil.rooms = [];
      await save();
      return reply(`🛑 تم إيقاف ${ids.length} قروب.`);
    }

    const was = stopRoom(threadID);
    await persistRoom(ctx, threadID, false);
    return reply(was ? "🛑 تم إيقاف Devil في هذا القروب." : "ℹ️ Devil غير مفعّل هنا.");
  }

  // ======================= 🌐 معلومات =======================
  if (["🌐", "info", "معلومات", "حاله"].includes(key)) {
    const cfg = data.devil;
    const room = rooms.get(threadID);

    let status = "⏹ متوقف";
    if (room) {
      if (room.state === "active") {
        const left = Math.max(0, tuning.silenceMs - (Date.now() - room.lastHuman));
        status = `✅ شغال (إيقاف بعد صمت ${Math.ceil(left / 1000)}ث)`;
      } else {
        status = "⏸ اكتملت مهلة الصمت؛ جارٍ تنفيذ الخروج من القروب";
      }
    }

    return reply(
      "🌐 معلومات Devil\n\n" +
        `📝 الرسالة: ${cfg.message || "—"}\n` +
        `⏱ المؤقت: ${describeTimer(cfg.timer)}\n` +
        `🏠 هذا القروب: ${status}\n` +
        `📡 القروبات الشغالة: ${rooms.size}`
    );
  }

  // ======================= تحديث =======================
  if (["تحديث", "update", "reset"].includes(key)) {
    data.devil.message = "";
    data.devil.timer = null;
    await save();
    return reply(
      "🔄 تم مسح المعلومات. أدخلها من جديد:\n" +
        `1) ${prefix}devil <الرسالة>\n2) ${prefix}devil مؤقت <الفاصل>\n` +
        "(القروبات الشغالة تنتظر المعلومات الجديدة ثم تكمل)"
    );
  }

  // ======================= حفظ الرسالة =======================
  let text = rawAfterCommand();
  if (["رساله", "msg", "message"].includes(key)) {
    text = text.replace(/^\s*\S+\s*/, "");
  }
  text = text.trim();

  if (!text && event.messageReply && event.messageReply.body) {
    text = String(event.messageReply.body).trim();
  }
  if (!text) return reply(`⚠️ اكتب الرسالة: ${prefix}devil <النص>`);

  data.devil.message = text;
  await save();
  return reply(`✅ تم حفظ الرسالة:\n${text}`);
};

// تأكد أن الاستئناف تم قبل تفعيل قروب جديد
async function restoreSafe(ctx) {
  if (!resumed) {
    resumed = true;
    try { await restoreRooms(ctx.api, ctx.loadData, ctx.saveData, ctx.config, ctx.BOT_ID, ctx.botSentMessages); } catch {}
  }
}

module.exports.restoreRooms = restoreRooms;
module.exports.tuning = tuning;
module.exports._internals = { parseTimer, nextDelay, describeTimer, rooms, latestHumanTs, startRoom, enterPause };
module.exports.aliases = ["devil"];
