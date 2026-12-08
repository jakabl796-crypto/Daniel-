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
      `• ${prefix}addlok on — إضافة المحفوظين إلى القروب الحالي\n` +
      `• ${prefix}addlok قائمة — عرض الحسابات المحفوظة\n` +
      `• ${prefix}addlok عرض — إظهار ID الشخص الذي ترد على رسالته\n` +
      `• ${prefix}addlok فلتر — حذف القائمة\n\n` +
      "الإضافة تتم بطلبك فقط، ولا يعاد إدخال من يغادر القروب."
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
    const current = Array.isArray(data.addlok.list)
      ? data.addlok.list
      : [];

    if (!current.length) {
      return reply(`لا توجد حسابات محفوظة. استخدم ${prefix}addlok ns <ID>`);
    }

    let friends = null;

    if (typeof api.getFriendsList === "function") {
      try {
        const result = await callApi(api, "getFriendsList", []);
        if (Array.isArray(result)) {
          friends = new Set(result.map(item =>
            String(item.userID || item.uid || item.id || "")
          ));
        }
      } catch (error) {
        console.log("[ADDLOK FRIENDS]", error.message || error);
      }
    }

    const results = [];

    for (const item of current) {
      const uid = String(item.uid);
      const name = item.name || uid;

      if (friends && !friends.has(uid)) {
        results.push(`⚠️ ${name}: ليس ضمن قائمة أصدقاء البوت، تم تخطيه.`);
        continue;
      }

      try {
        await callApi(api, "addUserToGroup", [uid, threadID]);
        results.push(`✅ تمت إضافة ${name}`);
      } catch (error) {
        results.push(
          `❌ تعذرت إضافة ${name}: ${String(error?.message || error).slice(0, 180)}`
        );
      }

      await sleep(1200);
    }

    return reply("📋 نتيجة Addlok:\n\n" + results.join("\n"));
  }

  return reply(`أمر غير معروف. استخدم ${prefix}addlok لعرض المساعدة.`);
};

module.exports.aliases = [];
