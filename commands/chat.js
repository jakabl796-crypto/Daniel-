"use strict";

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { createCanvas, GlobalFonts } = require("@napi-rs/canvas");

const WIDTH = 960;
const PADDING = 30;
const FONT_SIZE = 30;
const LINE_HEIGHT = 43;
const MAX_MESSAGES = 18;
const MAX_BODY_LENGTH = 900;

const FONT_DIRS = [
  "/system/fonts",
  "/usr/share/fonts/truetype/noto",
  "/usr/share/fonts/noto",
  "/usr/share/fonts/opentype/noto"
];
const findFont = name => FONT_DIRS.map(dir => path.join(dir, name)).find(file => fs.existsSync(file));
const REGULAR_FONT = findFont("NotoNaskhArabic-Regular.ttf");
const BOLD_FONT = findFont("NotoNaskhArabic-Bold.ttf");

if (!REGULAR_FONT || !BOLD_FONT) {
  throw new Error("DANIEL CHAT: Arabic fonts not found");
}

GlobalFonts.registerFromPath(REGULAR_FONT, "DanielArabic");
GlobalFonts.registerFromPath(BOLD_FONT, "DanielArabicBold");

function callApi(api, name, args, timeout = 20000) {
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
      () => finish(new Error(`انتهت مهلة ${name}`)),
      timeout
    );

    try {
      const result = fn.call(api, ...args, (error, value) => {
        finish(error, value);
      });

      if (result && typeof result.then === "function") {
        result.then(
          value => finish(null, value),
          error => finish(error)
        );
      } else if (result !== undefined && fn.length <= args.length) {
        finish(null, result);
      }
    } catch (error) {
      finish(error);
    }
  });
}
function timestampOf(message) {
  const raw = message?.timestamp;

  if (typeof raw === "string" && !/^\d+$/.test(raw)) {
    const parsed = Date.parse(raw);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  const value = Number(raw) || 0;
  if (!value) return 0;

  return value < 1e12 ? value * 1000 : value;
}

function formatTime(message) {
  const time = timestampOf(message);
  if (!time) return "";

  return new Intl.DateTimeFormat("ar-EG", {
    hour: "2-digit",
    minute: "2-digit",
    day: "2-digit",
    month: "short"
  }).format(new Date(time));
}

async function getDisplayName(api, uid, message) {
  if (message?.senderName) {
    return String(message.senderName);
  }

  if (typeof api.getUserInfo === "function") {
    try {
      const result = await callApi(
        api,
        "getUserInfo",
        [String(uid)]
      );

      const user = result?.[String(uid)];

      if (user?.name) return String(user.name);
      if (user?.firstName) return String(user.firstName);
    } catch (error) {
      console.log("[DANIEL CHAT] Name lookup:", error.message);
    }
  }

  return String(uid || "مستخدم");
}

async function prepareMessages(api, history, botID) {
  const messages = history
    .filter(message =>
      message &&
      (message.body || message.attachments?.length)
    )
    .sort((a, b) => timestampOf(a) - timestampOf(b))
    .slice(-MAX_MESSAGES);

  const names = new Map();

  for (const message of messages) {
    const uid = String(message.senderID || "");

    if (!uid || names.has(uid)) continue;

    if (uid === String(botID)) {
      names.set(uid, "DANIEL");
    } else {
      names.set(
        uid,
        await getDisplayName(api, uid, message)
      );
    }
  }

  return messages.map(message => {
    let body = String(message.body || "").trim();

    if (!body && message.attachments?.length) {
      body = "📎 مرفق";
    }

    if (body.length > MAX_BODY_LENGTH) {
      body = body.slice(0, MAX_BODY_LENGTH) + "…";
    }

    return {
      senderID: String(message.senderID || ""),
      name: names.get(String(message.senderID || "")) || "مستخدم",
      body,
      time: formatTime(message)
    };
  });
}

function roundedRect(ctx, x, y, width, height, radius, color) {
  ctx.fillStyle = color;
  ctx.beginPath();

  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + width - radius, y);
  ctx.arcTo(x + width, y, x + width, y + radius, radius);
  ctx.lineTo(x + width, y + height - radius);
  ctx.arcTo(
    x + width,
    y + height,
    x + width - radius,
    y + height,
    radius
  );
  ctx.lineTo(x + radius, y + height);
  ctx.arcTo(x, y + height, x, y + height - radius, radius);
  ctx.lineTo(x, y + radius);
  ctx.arcTo(x, y, x + radius, y, radius);

  ctx.closePath();
  ctx.fill();
}

function wrapText(ctx, text, maxWidth) {
  const words = String(text || "").split(/\s+/).filter(Boolean);

  if (!words.length) return [""];

  const lines = [];
  let current = "";

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;

    if (current && ctx.measureText(candidate).width > maxWidth) {
      lines.push(current);
      current = word;
    } else {
      current = candidate;
    }
  }

  if (current) lines.push(current);

  return lines.slice(0, 8);
}

function drawText(ctx, text, x, y, color, font, align = "right") {
  ctx.font = font;
  ctx.fillStyle = color;
  ctx.textBaseline = "top";
  ctx.direction = "rtl";
  ctx.textAlign = align;
  ctx.fillText(String(text || ""), x, y);
}

function drawConversation(title, messages, botID) {
  const measuring = createCanvas(WIDTH, 100);
  const measure = measuring.getContext("2d");

  measure.direction = "rtl";
  measure.textAlign = "right";
  measure.font = `${FONT_SIZE}px DanielArabic`;

  const prepared = messages.map(message => {
    const own = message.senderID === String(botID);

    const lines = wrapText(
      measure,
      message.body,
      680
    );

    const textWidth = Math.max(
      0,
      ...lines.map(line => measure.measureText(line).width)
    );

    const bubbleWidth = Math.min(
      770,
      Math.max(220, textWidth + 44)
    );

    const height = 75 + lines.length * LINE_HEIGHT;

    return {
      ...message,
      own,
      lines,
      bubbleWidth,
      height
    };
  });

  const headerHeight = 150;
  const footerHeight = 85;
  const messageGap = 24;

  const contentHeight = prepared.reduce(
    (sum, message) => sum + message.height + messageGap,
    0
  );

  const height = Math.min(
    14000,
    Math.max(
      600,
      headerHeight + contentHeight + footerHeight + 40
    )
  );

  const canvas = createCanvas(WIDTH, height);
  const ctx = canvas.getContext("2d");

  ctx.fillStyle = "#eef1f6";
  ctx.fillRect(0, 0, WIDTH, height);

  ctx.fillStyle = "#0866ff";
  ctx.fillRect(0, 0, WIDTH, headerHeight);

  drawText(
    ctx,
    "DANIEL MESSENGER",
    WIDTH - 40,
    27,
    "#ffffff",
    'bold 37px "DanielArabicBold"'
  );

  drawText(
    ctx,
    title || "محادثة ماسنجر",
    WIDTH - 40,
    88,
    "#ffffff",
    '26px "DanielArabic"'
  );

  let y = headerHeight + 30;

  for (const message of prepared) {
    if (y + message.height > height - footerHeight) break;

    const x = message.own
      ? WIDTH - PADDING - message.bubbleWidth
      : PADDING;

    roundedRect(
      ctx,
      x,
      y,
      message.bubbleWidth,
      message.height,
      20,
      message.own ? "#d5e7ff" : "#ffffff"
    );

    const textX = x + message.bubbleWidth - 20;

    drawText(
      ctx,
      message.name,
      textX,
      y + 12,
      message.own ? "#0756c9" : "#596579",
      'bold 21px "DanielArabicBold"'
    );

    let textY = y + 47;

    for (const line of message.lines) {
      drawText(
        ctx,
        line,
        textX,
        textY,
        "#172033",
        `${FONT_SIZE}px "DanielArabic"`
      );

      textY += LINE_HEIGHT;
    }

    drawText(
      ctx,
      message.time,
      textX,
      y + message.height - 27,
      "#718096",
      '17px "DanielArabic"'
    );

    y += message.height + messageGap;
  }

  ctx.fillStyle = "#dce2eb";
  ctx.fillRect(0, height - footerHeight, WIDTH, footerHeight);

  drawText(
    ctx,
    "DANIEL • CHAT HISTORY",
    WIDTH - 35,
    height - 55,
    "#526078",
    'bold 20px "DanielArabicBold"'
  );

  return canvas;
}

async function sendImage(api, threadID, filePath, replyToMessageID) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const stream = fs.createReadStream(filePath);

    const finish = (error, info) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      stream.destroy();
      error ? reject(error) : resolve(info);
    };

    const timeout = setTimeout(
      () => finish(new Error("انتهت مهلة إرسال صورة المحادثة.")),
      60000
    );

    stream.once("error", finish);

    try {
      const result = api.sendMessage(
        {
          body: "📸 سجل المحادثة — DANIEL",
          attachment: [stream]
        },
        String(threadID),
        (error, info) => finish(error, info),
        replyToMessageID == null ? undefined : String(replyToMessageID)
      );

      if (result && typeof result.then === "function") {
        result.then(
          info => finish(null, info),
          error => finish(error)
        );
      }
    } catch (error) {
      finish(error);
    }
  });
}

module.exports = async (
  api,
  event,
  args,
  startTime,
  loadData,
  saveData,
  timers,
  config,
  host,
  sent,
  botID,
  builtins,
  customs,
  commands,
  access = {}
) => {
  if (access.isDeveloper !== true) return;

  const threadID = String(event?.threadID || "");
  if (!threadID) return;

  let stage = "قراءة سجل المحادثة";
  let tempDir = "";
  let tempFile = "";

  try {
    const history = await callApi(
      api,
      "getThreadHistory",
      [threadID, 50, null],
      30000
    );

    if (!Array.isArray(history) || !history.length) {
      return callApi(api, "sendMessage", [
        "لا توجد رسائل متاحة لإنشاء صورة المحادثة.",
        threadID
      ]);
    }

    stage = "قراءة معلومات المحادثة";

    let threadTitle = "محادثة ماسنجر";

    try {
      const info = await callApi(
        api,
        "getThreadInfo",
        [threadID]
      );

      threadTitle = String(
        info?.threadName ||
        info?.name ||
        threadTitle
      );
    } catch {}

    stage = "تجهيز أسماء ورسائل المشاركين";

    const messages = await prepareMessages(
      api,
      history,
      botID
    );

    if (!messages.length) {
      return callApi(api, "sendMessage", [
        "لم أجد رسائل قابلة للعرض.",
        threadID
      ]);
    }

    stage = "رسم الصورة";

    const canvas = drawConversation(
      threadTitle,
      messages,
      botID
    );

    stage = "تحويل الصورة إلى PNG";

    const imageBuffer = canvas.toBuffer("image/png");

    if (!imageBuffer || imageBuffer.length < 100) {
      throw new Error("PNG image buffer is empty");
    }

    stage = "حفظ الصورة المؤقتة";

    tempDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "daniel-chat-")
    );

    tempFile = path.join(tempDir, "chat.png");

    await fs.promises.writeFile(tempFile, imageBuffer);

    stage = "إرسال الصورة إلى ماسنجر";

    const sendResult = await sendImage(
      api,
      threadID,
      tempFile,
      event?.messageID
    );

    const confirmedMessageID = sendResult?.messageID || sendResult?.messageId;
    const confirmedThreadID = sendResult?.threadID || sendResult?.threadId;

    if (!confirmedMessageID) {
      console.error("[DANIEL CHAT] نتيجة الإرسال لا تحتوي على messageID:", sendResult);
      throw new Error("لم يصل تأكيد إرسال الرسالة من ماسنجر (messageID مفقود)");
    }

    if (confirmedThreadID && String(confirmedThreadID) !== threadID) {
      throw new Error(`معرّف المحادثة المؤكدة لا يطابق الوجهة: ${confirmedThreadID}`);
    }

    console.log(
      `[DANIEL CHAT] تأكد إرسال الصورة | messageID: ${confirmedMessageID} | threadID: ${threadID} | الرسائل: ${messages.length} | الحجم: ${imageBuffer.length} bytes`
    );
  } catch (error) {
    console.error(
      `[DANIEL CHAT] المرحلة: ${stage}`,
      error.stack || error
    );

    try {
      await callApi(api, "sendMessage", [
        `تعذر إنشاء صورة المحادثة أثناء: ${stage}. راجع سجل DANIEL.`,
        threadID
      ]);
    } catch (sendError) {
      console.error(
        "[DANIEL CHAT] تعذر إرسال رسالة الخطأ:",
        sendError.message
      );
    }
  } finally {
    if (tempDir) {
      try {
        await fs.promises.rm(tempDir, {
          recursive: true,
          force: true
        });
      } catch (cleanupError) {
        console.error(
          "[DANIEL CHAT CLEANUP]",
          cleanupError.message || cleanupError
        );
      }
    }
  }
};

module.exports.aliases = ["chat", "شات"];
