"use strict";

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function normalize(value) {
  return String(value || "").trim().toLowerCase()
    .replace(/[أإآ]/g, "ا").replace(/ة/g, "ه");
}

function callApi(api, name, args) {
  return new Promise((resolve, reject) => {
    const fn = api && api[name];
    if (typeof fn !== "function") {
      return reject(new Error(`الدالة ${name} غير متاحة`));
    }

    let done = false;
    const finish = (error, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      error ? reject(error) : resolve(value);
    };

    const timer = setTimeout(
      () => finish(new Error("انتهت مهلة الطلب")),
      30000
    );

    try {
      const result = fn.call(
        api,
        ...args,
        (error, value) => finish(error, value)
      );

      if (result && typeof result.then === "function") {
        result.then(
          value => finish(null, value),
          error => finish(error)
        );
      }
    } catch (error) {
      finish(error);
    }
  });
}

async function resolveUID(api, value) {
  const input = String(value || "").trim();

  if (/^\d{5,25}$/.test(input)) return input;

  let match = input.match(/[?&]id=(\d{5,25})/);
  if (!match) {
    match = input.match(/facebook\.com\/people\/[^/]+\/(\d{5,25})/i);
  }
  if (match) return match[1];

  if (typeof api.getUID === "function") {
    try {
      const result = await callApi(api, "getUID", [input]);
      const id = result && typeof result === "object"
        ? result.userID || result.uid || result.id
        : result;

      if (/^\d{5,25}$/.test(String(id || ""))) {
        return String(id);
      }
    } catch {}
  }

  return null;
}

async function getName(api, uid) {
  try {
    const info = await callApi(api, "getUserInfo", [uid]);
    return info?.[uid]?.name || uid;
  } catch {
    return uid;
  }
}

async function send(api, text, threadID) {
  try {
    await callApi(api, "sendMessage", [text, threadID]);
  } catch (error) {
    console.error("[ADDLOK SEND]", error.message || error);
  }
}

module.exports = async (
  api, event, args, startTime, loadData, saveData,
  timers, config, host, sent, botID, builtins, customs, commands, access = {}
) => {
  // تجاهل غير المطور بصمت تام.
  if (access.isDeveloper !== true) return;

  const threadID = String(event?.threadID || "");
  if (!threadID) return;

  const reply = text => send(api, text, threadID);
  const data = (await loadData()) || {};
  const prefix = String(data.prefix || "/");

  data.addlok = data.addlok && typeof data.addlok === "object"
    ? data.addlok
    : {};

  const list = Array.isArray(data.addlok.list)
    ? data.addlok.list
    : [];

  const rest = Array.isArray(args) ? args.slice(1) : [];
  const action = normalize(rest[0]);

  if (!action) {
    return reply(
      "🔒 Addlok — للمطور فقط\n\n" +
      `• ${prefix}addlok ns <ID أو رابط> ... — حفظ حساب واحد أو أكثر دون حد ثابت\n` +
      `• ${prefix}addlok on — انتظار خروج عضو ثم إضافة شخص واحد\n` +
      `• ${prefix}addlok off — إيقاف الانتظار في القروب الحالي\n` +
      `• ${prefix}addlok قائمة — عرض الحسابات المحفوظة\n` +
      `• ${prefix}addlok عرض — إظهار ID الشخص الذي ترد على رسالته\n` +
      `• ${prefix}addlok فلتر — حذف القائمة\n\n` +
      "الإضافة تتم بعد خروج عضو من القروب، شخص واحد لكل عملية خروج."
    );
  }

  if (action === "ns") {
    const inputs = rest.slice(1).flatMap(value =>
      String(value).split(",").map(item => item.trim()).filter(Boolean)
    );

    if (!inputs.length) {
      return reply(
        `أرسل ID واحدًا أو أكثر.\nمثال: ${prefix}addlok ns 100012345`
      );
    }

    const merged = new Map(
      list
        .filter(item => item && /^\d{5,25}$/.test(String(item.uid || "")))
        .map(item => [String(item.uid), {
          uid: String(item.uid),
          name: String(item.name || item.uid)
        }])
    );

    const messages = [];
    let added = 0;

    for (const input of inputs) {
      const uid = await resolveUID(api, input);

      if (!uid) {
        messages.push(`❌ تعذر استخراج ID من: ${input}`);
        continue;
      }

      if (merged.has(uid)) {
        messages.push(`ℹ️ ${uid}: محفوظ مسبقًا`);
        continue;
      }

      const name = await getName(api, uid);
      merged.set(uid, { uid, name });
      added++;
      messages.push(`✅ ${name} (${uid})`);
    }

    if (added > 0) {
      data.addlok.list = Array.from(merged.values());
      await saveData(data);
    }

    return reply(
      `💾 تمت معالجة القائمة.\nالحسابات الجديدة: ${added}\n` +
      `إجمالي المحفوظ: ${merged.size}\n\n` +
      (messages.join("\n") || "لا توجد تغييرات.")
    );
  }

  if (["عرض", "show", "view"].includes(action)) {
    const replied = event?.messageReply;

    console.log("[ADDLOK REPLY DEBUG]", JSON.stringify({
      eventType: event?.type,
      eventKeys: Object.keys(event || {}),
      replyKeys: replied && typeof replied === "object"
        ? Object.keys(replied)
        : [],
      replySenderID: replied?.senderID || null,
      replyUserID: replied?.userID || null,
      replyAuthor: replied?.author || null,
      replyToMessageID: event?.replyToMessageID || null,
      messageReplyType: typeof replied
    }));

    const uid = String(
      replied?.senderID ||
      replied?.userID ||
      replied?.author ||
      ""
    ).trim();

    if (!/^\d{5,25}$/.test(uid)) {
      return reply("⚠️ يجب أن ترد على رسالة الشخص أولاً، ثم تكتب /addlok عرض");
    }

    const name = await getName(api, uid);
    return reply(`👤 الشخص: ${name}\n🆔 ID: ${uid}`);
  }

  if (["قائمه", "list", "ls"].includes(action)) {
    const current = Array.isArray(data.addlok.list)
      ? data.addlok.list
      : [];

    if (!current.length) return reply("📭 القائمة فارغة.");

    return reply(
      "🔒 الحسابات المحفوظة:\n\n" +
      current.map((item, index) =>
        `${index + 1}. ${item.name || item.uid}\nID: ${item.uid}`
      ).join("\n\n")
    );
  }

  if (["فلتر", "clear", "filter"].includes(action)) {
    const count = list.length;
    data.addlok.list = [];
    await saveData(data);
    return reply(`🧹 تم حذف ${count} حساب من القائمة.`);
  }

  if (["on", "تفعيل"].includes(action)) {
    const current = Array.isArray(data.addlok.list) ? data.addlok.list : [];

    if (!current.length) {
      return reply(`لا توجد حسابات محفوظة. استخدم ${prefix}addlok ns <ID>`);
    }

    data.addlok.enabledThreads = Array.isArray(data.addlok.enabledThreads)
      ? data.addlok.enabledThreads.map(String) : [];

    if (!data.addlok.enabledThreads.includes(threadID)) {
      data.addlok.enabledThreads.push(threadID);
    }

    await saveData(data);
    return reply(
      "⏳ تم تفعيل Addlok بنظام الانتظار.\n" +
      "لن تتم إضافة أي شخص الآن.\n" +
      "عند خروج عضو من هذا القروب ستتم إضافة شخص واحد من القائمة.\n" +
      `لإيقاف النظام: ${prefix}addlok off`
    );
  }

  if (["off", "ايقاف", "إيقاف", "تعطيل"].includes(action)) {
    data.addlok.enabledThreads = (
      Array.isArray(data.addlok.enabledThreads)
        ? data.addlok.enabledThreads : []
    ).filter(id => String(id) !== threadID);

    await saveData(data);
    return reply("⏸️ تم إيقاف Addlok لهذا القروب.");
  }

  return reply(`أمر غير معروف. استخدم ${prefix}addlok لعرض المساعدة.`);
};

module.exports.aliases = [];


// تتم معالجة الخروج خارج مسار الرسائل والأوامر.
const addlokBusyThreads = new Set();

module.exports.handleGroupLeave = async function (
  api, event, loadData, saveData, botID
) {
  if (!event || !["event", "log:unsubscribe"].includes(String(event.type || ""))) {
    return false;
  }

  const logType = String(event.logMessageType || event.type || "");
  if (logType !== "log:unsubscribe") return false;

  const threadID = String(event.threadID || "");
  if (!/^\d{5,25}$/.test(threadID) || addlokBusyThreads.has(threadID)) {
    return false;
  }

  const logData = event.logMessageData || {};
  const leftID = String(
    logData.leftParticipantFbId ||
    logData.leftParticipantFbID ||
    logData.removedParticipantFbId ||
    logData.participant_id ||
    ""
  );

  if (!/^\d{5,25}$/.test(leftID)) return false;
  if (String(botID || "") === leftID) return false;

  addlokBusyThreads.add(threadID);

  try {
    const data = (await loadData()) || {};
    data.addlok = data.addlok && typeof data.addlok === "object"
      ? data.addlok : {};

    const enabled = Array.isArray(data.addlok.enabledThreads)
      ? data.addlok.enabledThreads.map(String) : [];

    if (!enabled.includes(threadID)) return false;

    const list = Array.isArray(data.addlok.list)
      ? data.addlok.list : [];

    if (!list.length) {
      console.log("[ADDLOK] القائمة فارغة؛ لم تتم إضافة أحد.");
      return false;
    }

    const target = list[0];
    const uid = String(target?.uid || "");

    if (!/^\d{5,25}$/.test(uid)) return false;

    await new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => finish(new Error("انتهت مهلة الإضافة")), 30000);

      function finish(error) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        error ? reject(error) : resolve();
      }

      try {
        const result = api.addUserToGroup(uid, threadID, error => finish(error));
        if (result && typeof result.then === "function") {
          result.then(() => finish(), finish);
        }
      } catch (error) {
        finish(error);
      }
    });

    // القائمة تبقى كما حفظها المطور: لا يُحذف أحد تلقائيًا بعد الإضافة.
    // الشخص الذي أُضيف ينتقل إلى آخر القائمة فقط، ليأتي الدور على التالي في الخروج القادم.
    // الحذف يتم يدويًا فقط بأمر "فلتر".
    const latest = (await loadData()) || {};
    latest.addlok = latest.addlok && typeof latest.addlok === "object"
      ? latest.addlok : {};
    const latestList = Array.isArray(latest.addlok.list)
      ? latest.addlok.list : [];
    const usedIndex = latestList.findIndex(item => String(item?.uid || "") === uid);

    if (usedIndex !== -1 && latestList.length > 1) {
      const [used] = latestList.splice(usedIndex, 1);
      latestList.push(used);
      latest.addlok.list = latestList;
    }

    await saveData(latest);
    console.log(`[ADDLOK] تمت إضافة ${uid} بعد خروج ${leftID} من ${threadID}.`);
    return true;
  } catch (error) {
    console.error("[ADDLOK LEAVE]", error.message || error);
    return false;
  } finally {
    addlokBusyThreads.delete(threadID);
  }
};
