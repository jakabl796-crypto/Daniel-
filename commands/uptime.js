"use strict";

const os = require("node:os");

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
    } catch { finish(null); }
  });
}

function two(value) { return String(value).padStart(2, "0"); }

function formatDuration(secondsOrMs, inputIsMs = true) {
  const total = Math.max(0, Math.floor((inputIsMs ? secondsOrMs / 1000 : secondsOrMs) || 0));
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const clock = `${two(hours)}:${two(minutes)}:${two(seconds)}`;
  return `${days} يوم، ${clock}`;
}

function formatBytes(bytes) {
  const value = Math.max(0, Number(bytes) || 0);
  if (value >= 1024 ** 3) return `${(value / 1024 ** 3).toFixed(2)} GB`;
  if (value >= 1024 ** 2) return `${(value / 1024 ** 2).toFixed(1)} MB`;
  return `${(value / 1024).toFixed(1)} KB`;
}

function getMetrics() {
  const usage = process.memoryUsage();
  const cpu = os.loadavg().map(value => Number(value.toFixed(2)));
  return {
    rss: usage.rss,
    heapUsed: usage.heapUsed,
    heapTotal: usage.heapTotal,
    external: usage.external,
    systemFree: os.freemem(),
    systemTotal: os.totalmem(),
    systemUptime: os.uptime(),
    cpu,
    cores: Math.max(1, os.cpus()?.length || Number(os.availableParallelism?.()) || 1)
  };
}

module.exports = async (api, event, args, startTime) => {
  const threadID = String(event?.threadID || "");
  if (!threadID) return;

  const started = Number(startTime) || Date.now();
  const now = Date.now();
  const metrics = getMetrics();
  const startedDate = new Date(started);
  const startedLabel = `${two(startedDate.getDate())}/${two(startedDate.getMonth() + 1)}/${startedDate.getFullYear()} ${two(startedDate.getHours())}:${two(startedDate.getMinutes())}:${two(startedDate.getSeconds())}`;
  const sessionId = /^[12]$/.test(String(process.env.DANIEL_SESSION_ID || "1")) ? String(process.env.DANIEL_SESSION_ID || "1") : "1";
  const memoryPercent = metrics.systemTotal ? ((metrics.rss / metrics.systemTotal) * 100).toFixed(3) : "0.000";

  const message = [
    "╭━━━〔 🤖 DANIEL · UPTIME 〕━━━╮",
    "",
    `⏱️ مدة تشغيل البوت: ${formatDuration(now - started)}`,
    `🕒 وقت بدء التشغيل: ${startedLabel}`,
    `🧩 الجلسة: ${sessionId}  |  PID: ${process.pid}`,
    "",
    "〔 موارد العملية 〕",
    `• الذاكرة الفعلية RSS: ${formatBytes(metrics.rss)} (${memoryPercent}% من ذاكرة النظام)`,
    `• Heap: ${formatBytes(metrics.heapUsed)} / ${formatBytes(metrics.heapTotal)}`,
    `• الذاكرة الخارجية: ${formatBytes(metrics.external)}`,
    "",
    "〔 موارد الجهاز 〕",
    `• مدة تشغيل النظام: ${formatDuration(metrics.systemUptime * 1000)}`,
    `• الذاكرة الحرة: ${formatBytes(metrics.systemFree)} / ${formatBytes(metrics.systemTotal)}`,
    `• الأنوية المنطقية: ${metrics.cores}`,
    `• حمل النظام (1 / 5 / 15 دقيقة): ${metrics.cpu.join(" / ")}`,
    "",
    "〔 بيئة التشغيل 〕",
    `• Node.js: ${process.version}`,
    `• النظام: ${os.type()} ${os.release()} (${os.arch()})`,
    "",
    "╰━━━━━━━━━━━━━━━━━━━━━━╯"
  ].join("\n");

  return sendMsg(api, message, threadID, event?.messageID);
};

module.exports.aliases = ["uptime", "ابتايم", "تشغيل"];
module.exports._internals = { formatDuration, formatBytes, getMetrics };
