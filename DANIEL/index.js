"use strict";

const fs = require("node:fs");

// قبل تحميل المكتبة: عطّل التحديث التلقائي من npm وتسجيل الدخول التلقائي بالإيميل/كلمة السر
// (يُرسَل لخادم خارجي)، وأبقِ الحساب على appState فقط.
try {
  const fcaConfigPath = require("node:path").join(process.cwd(), "fca-config.json");
  let fcaConfig = {};
  try { fcaConfig = JSON.parse(fs.readFileSync(fcaConfigPath, "utf8")) || {}; } catch {}
  fcaConfig.autoUpdate = false;
  fcaConfig.checkUpdate = { ...(fcaConfig.checkUpdate || {}), enabled: false, install: false };
  fcaConfig.autoLogin = false;
  fcaConfig.apiServer = "";
  fcaConfig.credentials = { email: "", password: "", twofactor: "" };
  fs.writeFileSync(fcaConfigPath, JSON.stringify(fcaConfig, null, 2), { mode: 0o600 });
} catch (fcaConfigError) {
  console.error("[DANIEL FCA CONFIG]", String(fcaConfigError?.message || fcaConfigError).slice(0, 200));
}

const fcaLogin = require("@dongdev/fca-unofficial");
const path = require("node:path");
const os = require("node:os");
const stats = require("./stats");
const { normalizeData } = require("./data-store");
const { canExecuteCommand, canonicalCommand, ALLOWED_COMMANDS } = require("./command-access");
const { createCommandSafety } = require("./command-safety");
const { installThreadOperationGuard } = require("./thread-info-guard");
const { installTypingDelay } = require("./reply-delay");

const ROOT = path.resolve(__dirname, "..");
const DATA_DIR = path.resolve(process.env.DANIEL_DATA_DIR || ROOT);
fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
const SESSION_ID = String(process.env.DANIEL_SESSION_ID || "1");
if (!/^[12]$/.test(SESSION_ID)) throw new Error("رقم الجلسة غير صالح؛ استخدم 1 أو 2.");
const SESSION_SUFFIX = SESSION_ID === "1" ? "" : SESSION_ID;
const SESSION_FILE = path.join(DATA_DIR, `appState${SESSION_SUFFIX}.json`);
const DATA_FILE = path.join(DATA_DIR, `data${SESSION_SUFFIX}.json`);
const STATUS_FILE = path.join(DATA_DIR, `bot-status${SESSION_SUFFIX}.json`);
const CONFIG_FILE = path.join(DATA_DIR, "config.json");
const MAX_COMMAND_LENGTH = 1500;
// تأخير كل رسالة يرسلها البوت مع مؤشر "يكتب..." (انظر reply-delay.js). DANIEL_REPLY_DELAY_MS=0 يعطّله.

function readJson(file, fallback = {}) {
  try {
    const value = JSON.parse(fs.readFileSync(file, "utf8"));
    return value && typeof value === "object" ? value : fallback;
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(file, value) {
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2), { mode: 0o600 });
  fs.renameSync(temp, file);
  try { fs.chmodSync(file, 0o600); } catch {}
}

function sanitizeLog(value) {
  return String(value?.message || value || "خطأ غير معروف")
    .replace(/\b(EAA[A-Za-z0-9_-]{20,})\b/g, "[TOKEN REDACTED]")
    .replace(/\b(c_user|xs|fr|datr|sb|wd)=([^;\s]+)/gi, "$1=[REDACTED]")
    .replace(/(password|passwd|access[_ -]?token|cookie|appstate|session[_ -]?token)(\s*[:=]\s*)[^\s,;]+/gi, "$1$2[REDACTED]")
    .slice(0, 260);
}

function migrateRuntimeConfig() {
  const current = readJson(CONFIG_FILE, {});
  let changed = false;
  const retired = ["BOT_NICK", "DEV_NICK", "NICK_GUARD_ENABLED", "DEV_NICK_GUARD_ENABLED", "nicknameProtections", "appstateAutoRenew", "autoReplyMessages", "autoReplyEnabled"];
  for (const key of retired) {
    if (Object.prototype.hasOwnProperty.call(current, key)) { delete current[key]; changed = true; }
  }
  if (current.BOT_NAME !== "DANIEL") { current.BOT_NAME = "DANIEL"; changed = true; }
  if (current.DEV_NAME !== "DANIEL") { current.DEV_NAME = "DANIEL"; changed = true; }
  if (current.SESSIONS && typeof current.SESSIONS === "object" && !Array.isArray(current.SESSIONS)) {
    for (const session of Object.values(current.SESSIONS)) {
      if (!session || typeof session !== "object" || Array.isArray(session)) continue;
      for (const key of retired) {
        if (Object.prototype.hasOwnProperty.call(session, key)) { delete session[key]; changed = true; }
      }
      if (session.BOT_NAME !== "DANIEL") { session.BOT_NAME = "DANIEL"; changed = true; }
      if (session.DEV_NAME !== "DANIEL") { session.DEV_NAME = "DANIEL"; changed = true; }
    }
  }
  if (changed) writeJsonAtomic(CONFIG_FILE, current);
  return current;
}

const savedConfig = migrateRuntimeConfig();
const sessionConfig = savedConfig.SESSIONS?.[SESSION_ID] || {};
const envDeveloperIds = String(process.env.DANIEL_DEV_IDS || process.env.DEV_IDS || "")
  .split(",").map(value => value.trim()).filter(value => /^\d{5,25}$/.test(value));

function getDeveloperIds(source = {}) {
  const session = source.SESSIONS?.[SESSION_ID] || {};
  let values = [];
  if (Array.isArray(session.DEV_IDS)) values = session.DEV_IDS;
  else if (session.DEV_ID) values = [session.DEV_ID];
  else if (SESSION_ID === "1") values = [
    ...(Array.isArray(source.DEV_IDS) ? source.DEV_IDS : []),
    source.DEV_ID,
    process.env.DANIEL_DEV_ID || process.env.DEV_ID,
    ...envDeveloperIds
  ];
  const ids = [...new Set(values.map(String).map(value => value.trim()).filter(value => /^\d{5,25}$/.test(value)))].slice(0, 50);
  const preferred = String(session.DEV_ID || (SESSION_ID === "1" ? source.DEV_ID || process.env.DANIEL_DEV_ID || process.env.DEV_ID || "" : "") || ids[0] || "").trim();
  if (/^\d{5,25}$/.test(preferred) && !ids.includes(preferred)) ids.unshift(preferred);
  return ids;
}

const DEV_IDS = getDeveloperIds(savedConfig);
const DEFAULT_BOT_NAME = "DANIEL";
const config = {
  BOT_NAME: DEFAULT_BOT_NAME,
  DEV_NAME: "DANIEL",
  DEV_ID: DEV_IDS[0] || "",
  DEV_IDS
};

if (!fs.existsSync(SESSION_FILE)) {
  throw new Error(`ملف appState للجلسة ${SESSION_ID} غير موجود. ارفعه من لوحة DANIEL أولاً.`);
}
let appState;
try {
  appState = JSON.parse(fs.readFileSync(SESSION_FILE, "utf8"));
} catch {
  throw new Error("ملف appState غير صالح بصيغة JSON.");
}
if (!(Array.isArray(appState) && appState.length) && !(appState && typeof appState === "object" && Object.keys(appState).length)) {
  throw new Error("ملف appState فارغ أو غير مدعوم.");
}

function loadData() {
  return normalizeData(readJson(DATA_FILE, {}));
}

function saveData(data) {
  writeJsonAtomic(DATA_FILE, normalizeData(data));
}

// Remove legacy automation flags from the runtime settings. They are no longer executed.
try {
  const legacy = readJson(DATA_FILE, {});
  let changed = false;
  for (const key of ["appstateAutoRenew", "autoReplyMessages", "autoReplyEnabled", "savedGroupNames", "nicknameProtections", "nicknameMemberCache", "protected", "locked", "mutedGroups", "freePrefix", "customCommands", "custom-commands", "publicMode", "repeatMessages", "randomMessages", "randomMessageEnabled", "randomReplyMessages", "randomReplyEnabled", "angelMessages", "engineEnabled"]) {
    if (Object.prototype.hasOwnProperty.call(legacy, key)) { delete legacy[key]; changed = true; }
  }
  if (changed) saveData(legacy);
} catch (error) {
  console.error("[DANIEL SETTINGS CLEANUP]", sanitizeLog(error));
}

const commandDirectory = path.join(ROOT, "commands");
const commands = Object.create(null);
for (const file of fs.readdirSync(commandDirectory).filter(name => name.endsWith(".js")).sort()) {
  const name = path.basename(file, ".js").toLowerCase();
  if (!ALLOWED_COMMANDS.has(name)) continue;
  if (name === "devilpv") continue;
  const handler = require(path.join(commandDirectory, file));
  if (typeof handler !== "function") throw new Error(`معالج الأمر ${name} غير صالح.`);
  commands[name] = handler;
  for (const alias of Array.isArray(handler.aliases) ? handler.aliases : []) {
    const aliasName = String(alias || "").trim().toLowerCase();
    if (!aliasName || Object.prototype.hasOwnProperty.call(commands, aliasName)) continue;
    Object.defineProperty(commands, aliasName, { value: handler, enumerable: false, configurable: true, writable: true });
  }
}

const safety = createCommandSafety({ cooldownMs: 1800, maxBodyLength: MAX_COMMAND_LENGTH, maxSeenEvents: 5000 });

const danielAutoReaction = {
  count: 0,
  recent: [],
  seen: new Set(),
  emojis: ["👍", "❤️", "😂", "🔥", "😍", "😮", "👏"]
};

async function danielMaybeAutoReact(event) {
  const senderID = String(event?.senderID || "");
  const messageID = String(event?.messageID || event?.messageId || "");
  const threadID = String(event?.threadID || "");

  if (!senderID || !messageID || !threadID) return;
  if (senderID === String(currentBotId || "")) return;
  if (danielAutoReaction.seen.has(messageID)) return;

  danielAutoReaction.seen.add(messageID);
  if (danielAutoReaction.seen.size > 2500) {
    danielAutoReaction.seen.clear();
  }

  danielAutoReaction.count++;
  danielAutoReaction.recent.push({ messageID, threadID });

  if (danielAutoReaction.recent.length > 55) {
    danielAutoReaction.recent.shift();
  }

  if (danielAutoReaction.count % 55 !== 0) return;

  const candidates = danielAutoReaction.recent.filter(item =>
    item.messageID && item.threadID
  );

  if (!candidates.length || typeof api?.setMessageReaction !== "function") return;

  const selected = candidates[Math.floor(Math.random() * candidates.length)];
  const emoji = danielAutoReaction.emojis[
    Math.floor(Math.random() * danielAutoReaction.emojis.length)
  ];

  setTimeout(async () => {
    try {
      await api.setMessageReaction(
        emoji,
        selected.messageID,
        selected.threadID
      );
      console.log("[DANIEL AUTO-REACTION] تم إرسال تفاعل تلقائي.");
    } catch (error) {
      console.error("[DANIEL AUTO-REACTION]", sanitizeLog(error));
    }
  }, 1500 + Math.floor(Math.random() * 2500));
}
const automicTimers = Object.create(null);
const startedAt = Date.now();
let currentBotId = "";
let reportedOnline = false;
let heartbeat = null;
let stopped = false;
let accountHaltScheduled = false;

function writeBotStatus(online) {
  try {
    writeJsonAtomic(STATUS_FILE, {
      online: online === true,
      botId: currentBotId,
      sessionId: SESSION_ID,
      startedAt: new Date(startedAt).toISOString(),
      updatedAt: new Date().toISOString(),
      runtime: { node: process.version, platform: os.platform(), arch: os.arch() }
    });
  } catch (error) {
    console.error("[DANIEL STATUS]", sanitizeLog(error));
  }
}

function shutdown(reason = "shutdown") {
  if (stopped) return;
  stopped = true;
  reportedOnline = false;
  if (heartbeat) clearInterval(heartbeat);
  writeBotStatus(false);
  console.log(`[DANIEL] إيقاف آمن: ${reason}`);
}

process.once("SIGINT", () => { shutdown("SIGINT"); process.exit(0); });
process.once("SIGTERM", () => { shutdown("SIGTERM"); process.exit(0); });
process.once("exit", () => writeBotStatus(false));
process.on("unhandledRejection", reason => console.error("[DANIEL UNHANDLED]", sanitizeLog(reason)));

fcaLogin({ appState }, { listenEvents: true, selfListen: false, emitReady: true }, (error, api) => {
  if (error || !api) {
    writeBotStatus(false);
    console.error("[DANIEL LOGIN] تعذر تسجيل الدخول:", sanitizeLog(error));
    console.error("[DANIEL LOGIN] لن تُنفّذ محاولات تسجيل دخول إضافية من هذا البرنامج. افحص حالة الحساب من التطبيق الرسمي.");
    return;
  }

  try {
    currentBotId = String(api.getCurrentUserID?.() || "");
    if (!currentBotId) throw new Error("لم تُرجع مكتبة الاتصال معرّف الحساب الحالي.");
    installThreadOperationGuard(api);
    installTypingDelay(api);
  } catch (setupError) {
    console.error("[DANIEL INIT]", sanitizeLog(setupError));
    shutdown("initialization failed");
    return;
  }

  reportedOnline = true;
  writeBotStatus(true);
  heartbeat = setInterval(() => writeBotStatus(reportedOnline), 10000);

  // استعادة كل نظام مستقل عند اتصال الجلسة، وليس عند انتظار أول أمر من المطور.
  // إعدادات Devil للمجموعات و Devilpv للخاص محفوظة في مفاتيح منفصلة.
  const restoreTasks = [];
  if (typeof commands.devil?.restoreRooms === "function") {
    restoreTasks.push(commands.devil.restoreRooms(api, loadData, saveData, config, currentBotId, []));
  }
  if (typeof commands.nik?.resumeAll === "function") {
    restoreTasks.push(commands.nik.resumeAll({ api, loadData, saveData, config, BOT_ID: currentBotId, automicTimers }));
  }
  if (typeof commands.nm?.resumeAll === "function") {
    restoreTasks.push(commands.nm.resumeAll({ api, loadData, saveData, config, BOT_ID: currentBotId, automicTimers }));
  }
  Promise.allSettled(restoreTasks).then(results => {
    for (const result of results) {
      if (result.status === "rejected") console.error("[DANIEL RESTORE] تعذر استعادة إحدى المهام المحفوظة:", sanitizeLog(result.reason));
    }
    if (restoreTasks.length) console.log(`[DANIEL RESTORE] تمت محاولة استعادة ${restoreTasks.length} أنظمة مستقلة.`);
  });
  heartbeat.unref?.();
  console.log(`[DANIEL] متصل بنجاح | الجلسة ${SESSION_ID} | ID: ${currentBotId}`);
  console.log(`[DANIEL] تم تحميل ${new Set(Object.values(commands)).size} أمراً مسموحاً. أنظمة الحماية المحفوظة تُستعاد بصورة مستقلة.`);

  if (typeof api.on === "function") {
    for (const eventName of ["checkpoint", "checkpoint_282", "checkpoint_956", "loginBlocked", "sessionExpired", "account_inactive"]) {
      api.on(eventName, details => {
        reportedOnline = false;
        writeBotStatus(false);
        console.error(`[DANIEL ACCOUNT] ${eventName}:`, sanitizeLog(details));
        // فيسبوك رفض الحساب: أوقف الجلسة فوراً بدل الاستمرار في إرسال طلبات (مراقبة Devil وحماية Nik/Nm
        // وغيرها تعيد المحاولة كل بضع ثوانٍ وتزيد من تقييد الحساب). لا إعادة تشغيل تلقائية؛
        // ارفع appState جديداً من اللوحة وشغّل الجلسة يدوياً.
        if (!accountHaltScheduled) {
          accountHaltScheduled = true;
          console.error(`[DANIEL ACCOUNT] تم إيقاف الجلسة ${SESSION_ID} تلقائياً بسبب ${eventName}.`);
          setTimeout(() => { shutdown(`account event: ${eventName}`); process.exit(2); }, 500);
        }
      });
    }
    api.on("rateLimit", details => {
      console.warn("[DANIEL RATE LIMIT] أبلغت المكتبة عن حد للطلبات؛ لن يحاول البرنامج تجاوز هذا الحد.", sanitizeLog(details));
    });
  }

  api.listenMqtt(async (listenerError, event) => {
    if (listenerError) {
      const errorText = sanitizeLog(listenerError);
      console.error("[DANIEL MQTT]", errorText);
      if (/checkpoint|logged.?out|login required|invalid app.?state|session.{0,20}(expired|invalid)|authentication|not authenticated|too many sessions|session limit|rate.?limit|temporarily blocked|\b429\b|\b368\b/i.test(errorText)) {
        reportedOnline = false;
        writeBotStatus(false);
      }
      return;
    }
    if (!event) return;

    if (commands.addlok && typeof commands.addlok.handleGroupLeave === "function") {
      try {
        await commands.addlok.handleGroupLeave(
          api, event, loadData, saveData, currentBotId
        );
      } catch (addlokError) {
        console.error("[ADDLOK EVENT]", sanitizeLog(addlokError));
      }
    }

    if (!["message", "message_reply"].includes(event.type)) return;
    if (!safety.acceptEvent(event, currentBotId)) return;

    try { stats.recordMessage(event); } catch (statsError) { console.error("[DANIEL STATS]", sanitizeLog(statsError)); }

    const senderID = String(event.senderID || "");
    const developerIds = getDeveloperIds(readJson(CONFIG_FILE, savedConfig));
    const isDeveloper = developerIds.includes(senderID);

    // تجاهل رسائل غير المطور بصمت تام، دون أوامر أو تفاعلات أو ردود.
    if (!isDeveloper) return;

    // التفاعل التلقائي العشوائي (كل 55 رسالة) نشاط آلي لم يطلبه المطور؛ معطّل ما لم يُفعَّل صراحةً.
    if (process.env.DANIEL_AUTO_REACTION === "true") {
      danielMaybeAutoReact(event).catch(error =>
        console.error("[DANIEL AUTO-REACTION]", sanitizeLog(error))
      );
    }

    const body = String(event.body || "").trim();
    const data = loadData();
    const prefix = data.prefix || "/";
    if (!body.startsWith(prefix)) return;

    const commandLine = body.slice(prefix.length).trim();
    const match = commandLine.match(/^(\S+)(?:\s+([\s\S]*))?$/);
    if (!match) return;
    const rawCommand = match[1].toLowerCase();
    const cmd = canonicalCommand(rawCommand);
    const handler = commands[cmd] || commands[rawCommand];
    if (typeof handler !== "function") return;

    const release = safety.acquireCommand(event);
    if (!release) return;

    const owners = [...new Set([...developerIds, ...data.owners])];
    const admins = [...new Set([...owners, ...data.admins])];
    const isOwner = owners.includes(senderID);
    const isAdmin = admins.includes(senderID);
    const publicMode = data.publicMode === true;

    if (!canExecuteCommand({ cmd, isDeveloper, isOwner, isAdmin })) {
      stats.recordUnauthorized(cmd);
      stats.save();
      release();
      return;
    }

    const args = commandLine.split(/\s+/);
    args.rawText = match[2] || "";
    stats.recordCommand(cmd, senderID, String(event.threadID));

    try {
      await handler(
        api, event, args, startedAt,
        loadData, saveData, automicTimers, config,
        { platform: os.platform(), arch: os.arch(), node: process.version },
        [], currentBotId, Object.keys(commands), [], commands,
        { isDeveloper, isOwner, isAdmin }
      );
    } catch (commandError) {
      stats.recordCommandError(cmd);
      console.error(`[DANIEL COMMAND ${cmd}]`, sanitizeLog(commandError));
      if (isDeveloper) { try { await api.sendMessage("تعذر تنفيذ الأمر حالياً. راجع سجل النشاط.", String(event.threadID)); } catch {} }
    } finally {
      stats.save();
      release();
    }
  });
});
