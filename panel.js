"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const os = require("node:os");
const { spawn } = require("node:child_process");

const ROOT = __dirname;
const DATA_DIR = path.resolve(process.env.DANIEL_DATA_DIR || ROOT);
fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
const CONFIG_FILE = path.join(DATA_DIR, "config.json");
if (!fs.existsSync(CONFIG_FILE)) {
  const exampleConfig = path.join(ROOT, "config.example.json");
  try {
    if (fs.existsSync(exampleConfig)) {
      fs.copyFileSync(exampleConfig, CONFIG_FILE, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(CONFIG_FILE, 0o600);
    }
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
}
const PUBLIC_DIR = path.join(ROOT, "public");
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || "0.0.0.0";
const PASSWORD = String(process.env.PANEL_PASSWORD || "");
const SESSION_IDS = ["1", "2"];
const PANEL_STARTED_AT = Date.now();
const PANEL_STATUS_FILE = path.join(DATA_DIR, "daniel-panel-status.json");
let panelStatusTimer = null;
const COOKIE_NAME = "daniel_panel";
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const processes = new Map();
const output = new Map(SESSION_IDS.map(id => [id, []]));
const authSessions = new Map();
const loginAttempts = new Map();
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 8;
const LOGIN_MAP_MAX = 2000;
const AUTH_SESSION_MAP_MAX = 100;
const TRUST_PROXY = String(process.env.DANIEL_TRUST_PROXY || "false").toLowerCase() === "true";

if (Buffer.byteLength(PASSWORD, "utf8") < 12) {
  console.error("[PANEL] Set PANEL_PASSWORD to a private value of at least 12 bytes before starting.");
  process.exit(1);
}

function sessionPaths(id) {
  const suffix = id === "1" ? "" : id;
  return {
    appState: path.join(DATA_DIR, `appState${suffix}.json`),
    status: path.join(DATA_DIR, `bot-status${suffix}.json`),
    stats: path.join(DATA_DIR, `daniel-stats${suffix}.json`),
    data: path.join(DATA_DIR, `data${suffix}.json`)
  };
}

function readJson(file, fallback = {}) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(file, value) {
  const temp = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2), { mode: 0o600 });
  fs.renameSync(temp, file);
  try { fs.chmodSync(file, 0o600); } catch {}
}

function migratePanelConfig() {
  const config = readJson(CONFIG_FILE, {});
  let changed = false;
  const retired = ["BOT_NICK", "DEV_NICK", "NICK_GUARD_ENABLED", "DEV_NICK_GUARD_ENABLED", "nicknameProtections", "appstateAutoRenew", "autoReplyMessages", "autoReplyEnabled"];
  for (const key of retired) {
    if (Object.prototype.hasOwnProperty.call(config, key)) { delete config[key]; changed = true; }
  }
  if (config.BOT_NAME !== "DANIEL") { config.BOT_NAME = "DANIEL"; changed = true; }
  if (config.DEV_NAME !== "DANIEL") { config.DEV_NAME = "DANIEL"; changed = true; }
  if (config.SESSIONS && typeof config.SESSIONS === "object" && !Array.isArray(config.SESSIONS)) {
    for (const session of Object.values(config.SESSIONS)) {
      if (!session || typeof session !== "object" || Array.isArray(session)) continue;
      for (const key of retired) {
        if (Object.prototype.hasOwnProperty.call(session, key)) { delete session[key]; changed = true; }
      }
      if (session.BOT_NAME !== "DANIEL") { session.BOT_NAME = "DANIEL"; changed = true; }
      if (session.DEV_NAME !== "DANIEL") { session.DEV_NAME = "DANIEL"; changed = true; }
    }
  }
  if (changed) writeJsonAtomic(CONFIG_FILE, config);
}

migratePanelConfig();

function safeId(value) {
  const id = String(value || "");
  return SESSION_IDS.includes(id) ? id : null;
}

function pushLog(id, stream, value) {
  const lines = output.get(id);
  const text = String(value)
    .replace(/\u001b\[[0-9;]*m/g, "")
    .replace(/\b(EAA[A-Za-z0-9_-]{20,})\b/g, "[TOKEN REDACTED]")
    .replace(/\b(c_user|xs|fr|datr|sb|wd)=([^;\s]+)/gi, "$1=[REDACTED]")
    .replace(/(password|passwd|access[_ -]?token|cookie|appstate|session[_ -]?token)(\s*[:=]\s*)[^\s,;]+/gi, "$1$2[REDACTED]")
    .trimEnd();
  for (const line of text.split(/\r?\n/)) {
    if (!line) continue;
    lines.push({ time: new Date().toISOString(), stream, text: line.slice(0, 1200) });
    // نسخة (منقّحة من الأسرار) إلى stdout حتى تظهر في سجلات Railway وتبقى بعد إعادة التشغيل.
    (stream === "stderr" || stream === "error" ? console.error : console.log)(`[S${id}:${stream}] ${line.slice(0, 600)}`);
  }
  if (lines.length > 500) lines.splice(0, lines.length - 500);
}

function appendStream(id, stream, readable) {
  let pending = "";
  readable.setEncoding("utf8");
  readable.on("data", chunk => {
    pending += chunk;
    const parts = pending.split(/\r?\n/);
    pending = parts.pop() || "";
    for (const line of parts) pushLog(id, stream, line);
    if (pending.length > 5000) {
      pushLog(id, stream, pending.slice(0, 5000));
      pending = "";
    }
  });
  readable.on("end", () => {
    if (pending) pushLog(id, stream, pending);
  });
}

function validateAppState(raw) {
  if (typeof raw !== "string" || !raw.trim()) {
    throw new Error("ضع محتوى ملف appState أولاً.");
  }
  if (Buffer.byteLength(raw, "utf8") > 1024 * 1024) {
    throw new Error("حجم ملف الجلسة أكبر من 1 ميغابايت.");
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("محتوى appState ليس JSON صالحاً.");
  }
  const validArray = Array.isArray(parsed) && parsed.length > 0;
  const validObject = parsed && typeof parsed === "object" && !Array.isArray(parsed) && Object.keys(parsed).length > 0;
  if (!validArray && !validObject) {
    throw new Error("ملف appState فارغ أو بصيغة غير مدعومة.");
  }
  return parsed;
}

function readStats(id) {
  const stats = readJson(sessionPaths(id).stats, {});
  const totals = stats && typeof stats.totals === "object" ? stats.totals : {};
  return {
    messages: Number(totals.messages) || 0,
    commands: Number(totals.commands) || 0,
    groups: Object.keys(stats.groups || {}).length,
    users: Object.keys(stats.users || {}).length
  };
}

function getStatus(id) {
  const child = processes.get(id);
  const paths = sessionPaths(id);
  const diskStatus = readJson(paths.status, {});
  const isRunning = Boolean(child && child.exitCode === null && child.signalCode === null);
  const startedAt = isRunning ? child.startedAt : null;
  const stats = readStats(id);
  return {
    id,
    running: isRunning,
    stopping: Boolean(isRunning && child.killed),
    pid: isRunning ? child.pid : null,
    botId: isRunning ? String(diskStatus.botId || "") : "",
    startedAt,
    uptimeSeconds: isRunning ? Math.max(0, Math.floor((Date.now() - child.startedMs) / 1000)) : 0,
    appStateExists: fs.existsSync(paths.appState),
    prefix: (() => { const saved = readJson(paths.data, {}); const value = String(saved.prefix || "/"); return value.length <= 5 && value.length > 0 && !/\s/.test(value) ? value : "/"; })(),
    stats,
    recentLogs: (output.get(id) || []).slice(-4)
  };
}

function buildPanelStatus(online = true) {
  const now = Date.now();
  const uptimeSeconds = Math.max(0, Math.floor((now - PANEL_STARTED_AT) / 1000));
  const memoryMb = Math.round(process.memoryUsage().rss / 1024 / 1024);
  const cpuList = os.cpus() || [];
  const cpuModel = cpuList[0]?.model || "غير معروف";
  const logicalCores = Math.max(1, cpuList.length || Number(os.availableParallelism?.()) || 1);
  const systemUptimeSeconds = Math.max(0, Math.floor(os.uptime()));
  const protectionLayers = [
    { id: "password", name: "كلمة مرور قوية مطلوبة قبل التشغيل", enabled: Buffer.byteLength(PASSWORD, "utf8") >= 12 },
    { id: "random-session", name: "رموز جلسات عشوائية بمصدر تشفير آمن", enabled: typeof crypto.randomBytes === "function" },
    { id: "session-expiry", name: "انتهاء جلسات اللوحة بعد 12 ساعة", enabled: SESSION_TTL_MS === 12 * 60 * 60 * 1000 },
    { id: "session-map-cap", name: "حد أقصى لعدد جلسات الدخول النشطة", enabled: AUTH_SESSION_MAP_MAX >= 10 && AUTH_SESSION_MAP_MAX <= 500 },
    { id: "login-throttle", name: "تحديد محاولات الدخول لكل عنوان", enabled: LOGIN_MAX_ATTEMPTS === 8 && LOGIN_WINDOW_MS >= 60000 },
    { id: "login-map-cap", name: "حد أقصى لذاكرة محاولات الدخول", enabled: LOGIN_MAP_MAX >= 100 && LOGIN_MAP_MAX <= 5000 },
    { id: "proxy-trust", name: "عدم الثقة برؤوس البروكسي افتراضياً", enabled: !TRUST_PROXY || process.env.DANIEL_TRUST_PROXY === "true" },
    { id: "cookie-http-only", name: "كوكيز HttpOnly لمنع قراءتها من JavaScript", enabled: true },
    { id: "cookie-samesite", name: "كوكيز SameSite Strict", enabled: true },
    { id: "cookie-secure", name: "تفعيل Secure عند HTTPS", enabled: true },
    { id: "security-headers", name: "رؤوس منع MIME والتضمين الخارجي", enabled: true },
    { id: "permissions-policy", name: "تعطيل صلاحيات المتصفح غير اللازمة", enabled: true },
    { id: "csp", name: "سياسة أمان محتوى الواجهة", enabled: true },
    { id: "origin-check", name: "التحقق من مصدر طلبات التعديل", enabled: true },
    { id: "body-limit", name: "حد حجم طلبات JSON", enabled: MAX_BODY_BYTES === 2 * 1024 * 1024 },
    { id: "content-type", name: "رفض أجسام الطلبات غير JSON", enabled: true },
    { id: "path-guard", name: "حصر الملفات داخل مجلد الواجهة", enabled: true },
    { id: "appstate-validation", name: "التحقق من بنية AppState", enabled: true },
    { id: "appstate-size", name: "حد AppState بميغابايت واحد", enabled: true },
    { id: "atomic-write", name: "حفظ ذري للملفات", enabled: true },
    { id: "private-files", name: "صلاحيات ملفات البيانات الخاصة", enabled: true },
    { id: "session-isolation", name: "فصل ملفات بيانات الجلستين", enabled: true },
    { id: "command-allowlist", name: "قائمة سماح للأوامر", enabled: true },
    { id: "role-check", name: "فحص صلاحيات المطور والإدارة", enabled: true },
    { id: "event-dedup", name: "منع معالجة الحدث المكرر", enabled: true },
    { id: "command-cooldown", name: "مهلة بين الأوامر وقفل للمحادثة", enabled: true },
    { id: "command-length", name: "تحديد طول نص الأمر", enabled: true },
    { id: "no-dynamic-code", name: "منع تنفيذ أكواد المستخدم الديناميكية", enabled: true },
    { id: "no-background-messaging", name: "تعطيل الإرسال الدوري والردود الآلية", enabled: true },
    { id: "runtime-version", name: "إصدار Node.js المدعوم", enabled: Number(process.versions.node.split(".")[0]) >= 24 }
  ];
  return {
    service: "daniel-panel",
    online: online === true,
    pid: process.pid,
    startedAt: new Date(PANEL_STARTED_AT).toISOString(),
    timestamp: now,
    uptimeSeconds,
    system: {
      node: process.version,
      platform: `${os.type()} ${os.release()}`,
      architecture: os.arch(),
      cpuModel,
      logicalCores,
      loadAverage: os.loadavg().map(value => Number(value.toFixed(2))),
      memoryMb,
      heapUsedMb: Math.round(process.memoryUsage().heapUsed / 1024 / 1024),
      heapTotalMb: Math.round(process.memoryUsage().heapTotal / 1024 / 1024),
      externalMemoryMb: Math.round(process.memoryUsage().external / 1024 / 1024),
      totalMemoryMb: Math.round(os.totalmem() / 1024 / 1024),
      freeMemoryMb: Math.round(os.freemem() / 1024 / 1024),
      memoryPercent: Number(((1 - os.freemem() / os.totalmem()) * 100).toFixed(1)),
      processUptimeSeconds: Math.floor(process.uptime()),
      systemUptimeSeconds,
      protectionLayers
    },
    sessions: SESSION_IDS.map(id => {
      const status = getStatus(id);
      return {
        id: status.id,
        running: status.running,
        stopping: status.stopping,
        uptimeSeconds: status.uptimeSeconds,
        startedAt: status.startedAt,
        stats: status.stats
      };
    })
  };
}

function persistPanelStatus(online = true) {
  const status = buildPanelStatus(online);
  try { writeJsonAtomic(PANEL_STATUS_FILE, status); }
  catch (error) { console.error("[PANEL STATUS]", error?.message || error); }
  return status;
}

function getSessionConfig(id) {
  const config = readJson(path.join(DATA_DIR, "config.json"), {});
  const session = config.SESSIONS && config.SESSIONS[id] && typeof config.SESSIONS[id] === "object"
    ? config.SESSIONS[id]
    : {};
  const baseIds = Array.isArray(config.DEV_IDS) ? config.DEV_IDS : [config.DEV_ID].filter(Boolean);
  const ids = Array.isArray(session.DEV_IDS)
    ? session.DEV_IDS
    : (session.DEV_ID ? [session.DEV_ID] : (id === "1" ? baseIds : []));
  return {
    botName: "DANIEL",
    developerName: "DANIEL",
    developerIds: [...new Set(ids.map(String).filter(value => /^[0-9]{5,25}$/.test(value)))]
  };
}

function saveSessionConfig(id, body) {
  const configFile = path.join(DATA_DIR, "config.json");
  const config = readJson(configFile, {});
  if (!config.SESSIONS || typeof config.SESSIONS !== "object" || Array.isArray(config.SESSIONS)) config.SESSIONS = {};
  const current = config.SESSIONS[id] && typeof config.SESSIONS[id] === "object" ? config.SESSIONS[id] : {};
  const rawIds = Array.isArray(body.developerIds) ? body.developerIds : String(body.developerIds || "").split(/[\s,;]+/);
  const developerIds = [...new Set(rawIds.map(value => String(value).trim()).filter(Boolean))];
  if (developerIds.some(value => !/^[0-9]{5,25}$/.test(value))) {
    throw new Error("كل معرّفات المطورين يجب أن تكون أرقاماً من 5 إلى 25 رقماً.");
  }
  if (developerIds.length > 10) throw new Error("الحد الأقصى 10 معرّفات للمطورين لكل جلسة.");
  Object.assign(current, {
    BOT_NAME: "DANIEL",
    DEV_NAME: "DANIEL",
    DEV_IDS: developerIds,
    DEV_ID: developerIds[0] || ""
  });
  config.SESSIONS[id] = current;
  writeJsonAtomic(configFile, config);
  return getSessionConfig(id);
}

// فواصل أمان بين عمليات تسجيل الدخول من نفس العنوان: تكرار الدخول السريع (إعادة تشغيل متتالية أو
// جلستان تبدآن معاً) من أسباب تقييد إنشاء الجلسات في فيسبوك.
const SESSION_RESTART_COOLDOWN_MS = Math.max(0, Number(process.env.SESSION_RESTART_COOLDOWN_MS ?? 60000) || 0);
const SESSION_START_GAP_MS = Math.max(0, Number(process.env.SESSION_START_GAP_MS ?? 90000) || 0);
const lastStartAt = new Map();

function startSession(id) {
  const now = Date.now();
  const sinceSame = now - (lastStartAt.get(id) || 0);
  if (lastStartAt.has(id) && sinceSame < SESSION_RESTART_COOLDOWN_MS) {
    throw new Error(`انتظر ${Math.ceil((SESSION_RESTART_COOLDOWN_MS - sinceSame) / 1000)} ثانية قبل تشغيل الجلسة ${id} مرة أخرى؛ تكرار تسجيل الدخول السريع قد يقيّد الحساب.`);
  }
  const lastAny = Math.max(0, ...[...lastStartAt.values()]);
  if (lastAny && now - lastAny < SESSION_START_GAP_MS) {
    throw new Error(`انتظر ${Math.ceil((SESSION_START_GAP_MS - (now - lastAny)) / 1000)} ثانية بين تشغيل جلسة وأخرى.`);
  }
  const current = processes.get(id);
  if (current && current.exitCode === null && current.signalCode === null) {
    throw new Error(`الجلسة ${id} تعمل بالفعل أو يجري إيقافها.`);
  }
  const appStatePath = sessionPaths(id).appState;
  if (!fs.existsSync(appStatePath)) {
    throw new Error(`ملف جلسة ${id} غير موجود. ارفع appState أولاً.`);
  }
  validateAppState(fs.readFileSync(appStatePath, "utf8"));

  const child = spawn(process.execPath, [path.join(ROOT, "DANIEL", "index.js")], {
    cwd: ROOT,
    env: {
      ...process.env,
      DANIEL_SESSION_ID: id,
      DANIEL_DATA_DIR: DATA_DIR,
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true
  });
  child.startedMs = Date.now();
  child.startedAt = new Date(child.startedMs).toISOString();
  processes.set(id, child);
  lastStartAt.set(id, Date.now());
  pushLog(id, "panel", `تم تشغيل عملية الجلسة ${id} (PID ${child.pid || "..."}).`);
  appendStream(id, "stdout", child.stdout);
  appendStream(id, "stderr", child.stderr);
  child.on("error", error => pushLog(id, "error", `تعذر تشغيل العملية: ${error.message}`));
  child.on("exit", (code, signal) => {
    pushLog(id, "panel", `توقفت الجلسة. code=${code ?? "null"}, signal=${signal || "-"}`);
    if (processes.get(id) === child) processes.delete(id);
  });
  return getStatus(id);
}

function stopSession(id) {
  const child = processes.get(id);
  if (!child || child.exitCode !== null || child.signalCode !== null) {
    throw new Error(`الجلسة ${id} متوقفة بالفعل.`);
  }
  if (child.killed) return { stopping: true, id, alreadyStopping: true };
  child.kill("SIGTERM");
  pushLog(id, "panel", `تم إرسال أمر إيقاف للجلسة ${id}.`);
  const killer = setTimeout(() => {
    if (processes.get(id) === child && child.exitCode === null) {
      child.kill("SIGKILL");
      pushLog(id, "panel", `تم إنهاء الجلسة ${id} بالقوة بعد انتهاء المهلة.`);
    }
  }, 8000);
  killer.unref();
  return { stopping: true, id };
}

function parseCookies(req) {
  const result = {};
  for (const part of String(req.headers.cookie || "").split(";")) {
    const index = part.indexOf("=");
    if (index > 0) result[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return result;
}

function getAuthSession(req) {
  const token = parseCookies(req)[COOKIE_NAME];
  if (!token) return null;
  const item = authSessions.get(token);
  if (!item || item.expires < Date.now()) {
    authSessions.delete(token);
    return null;
  }
  item.expires = Date.now() + SESSION_TTL_MS;
  return token;
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function sendJson(res, status, value, headers = {}) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "same-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "X-Permitted-Cross-Domain-Policies": "none",
    "Cross-Origin-Resource-Policy": "same-origin",
    ...headers
  });
  res.end(body);
}

function readBody(req) {
  const contentType = String(req.headers["content-type"] || "").toLowerCase();
  if (!contentType.startsWith("application/json")) return Promise.reject(new Error("نوع محتوى الطلب يجب أن يكون application/json."));
  return new Promise((resolve, reject) => {
    let body = "";
    let size = 0;
    req.on("data", chunk => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("حجم الطلب أكبر من الحد المسموح."));
        req.destroy();
        return;
      }
      body += chunk;
    });
    req.on("end", () => {
      if (!body) return resolve({});
      try { resolve(JSON.parse(body)); }
      catch { reject(new Error("بيانات الطلب غير صالحة.")); }
    });
    req.on("error", reject);
  });
}

function checkExecutable(command, args = ["--version"]) {
  return new Promise(resolve => {
    let child;
    let output = "";
    let settled = false;
    const finish = value => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      try { child?.kill("SIGKILL"); } catch {}
      finish({ installed: false, version: "انتهت مهلة الفحص" });
    }, 4000);
    try {
      child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
      child.stdout.on("data", chunk => { if (output.length < 300) output += chunk.toString(); });
      child.stderr.on("data", chunk => { if (output.length < 300) output += chunk.toString(); });
      child.once("error", () => finish({ installed: false, version: "غير مثبت" }));
      child.once("close", code => finish({ installed: code === 0, version: code === 0 ? output.trim().split(/\r?\n/)[0].slice(0, 100) : "غير جاهز" }));
    } catch {
      finish({ installed: false, version: "غير مثبت" });
    }
  });
}

function serveStatic(req, res, pathname) {
  const requested = pathname === "/" ? "/index.html" : pathname;
  const file = path.resolve(PUBLIC_DIR, `.${requested}`);
  if (!file.startsWith(PUBLIC_DIR + path.sep) && file !== path.join(PUBLIC_DIR, "index.html")) {
    res.writeHead(403); res.end("Forbidden"); return;
  }
  fs.readFile(file, (error, content) => {
    if (error) { res.writeHead(404); res.end("Not found"); return; }
    const ext = path.extname(file).toLowerCase();
    const types = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml" };
    res.writeHead(200, {
      "Content-Type": types[ext] || "application/octet-stream",
      "Cache-Control": ext === ".html" ? "no-store" : "public, max-age=300",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "same-origin",
      "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
      "X-Permitted-Cross-Domain-Policies": "none",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; script-src 'self'; img-src 'self' data:; base-uri 'self'; frame-ancestors 'none'"
    });
    res.end(content);
  });
}

function isSameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    const requestHost = String(req.headers.host || "").toLowerCase();
    return Boolean(requestHost) && parsed.host.toLowerCase() === requestHost && ["http:", "https:"].includes(parsed.protocol);
  } catch { return false; }
}

function clientAddress(req) {
  const socketAddress = String(req.socket.remoteAddress || "unknown").slice(0, 100);
  if (!TRUST_PROXY) return socketAddress;
  const forwarded = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  return forwarded && forwarded.length <= 100 ? forwarded : socketAddress;
}

function pruneLoginAttempts(now = Date.now()) {
  for (const [ip, attempts] of loginAttempts) {
    const fresh = attempts.filter(time => now - time < LOGIN_WINDOW_MS);
    if (fresh.length) loginAttempts.set(ip, fresh);
    else loginAttempts.delete(ip);
  }
  if (loginAttempts.size > LOGIN_MAP_MAX) {
    const removeCount = loginAttempts.size - LOGIN_MAP_MAX;
    let removed = 0;
    for (const key of loginAttempts.keys()) {
      loginAttempts.delete(key);
      if (++removed >= removeCount) break;
    }
  }
}

async function handle(req, res) {
  const url = new URL(req.url, "http://localhost");
  const pathname = decodeURIComponent(url.pathname);
  if (pathname === "/health") return sendJson(res, 200, { ok: true, service: "daniel-panel", uptimeSeconds: Math.floor(process.uptime()) });
  if (!pathname.startsWith("/api/")) return serveStatic(req, res, pathname);

  if (pathname === "/api/login" && req.method === "POST") {
    if (!isSameOrigin(req)) return sendJson(res, 403, { error: "مصدر الطلب غير مسموح." });
    const now = Date.now();
    const ip = clientAddress(req);
    pruneLoginAttempts(now);
    for (const [sessionToken, session] of authSessions) {
      if (session.expires < now) authSessions.delete(sessionToken);
    }
    const recent = loginAttempts.get(ip) || [];
    if (recent.length >= LOGIN_MAX_ATTEMPTS) return sendJson(res, 429, { error: "محاولات كثيرة. حاول لاحقاً." });
    const body = await readBody(req);
    if (!safeEqual(body.password || "", PASSWORD)) {
      recent.push(now);
      loginAttempts.set(ip, recent);
      pruneLoginAttempts(now);
      return sendJson(res, 401, { error: "كلمة المرور غير صحيحة." });
    }
    loginAttempts.delete(ip);
    while (authSessions.size >= AUTH_SESSION_MAP_MAX) {
      const oldest = authSessions.keys().next().value;
      if (oldest === undefined) break;
      authSessions.delete(oldest);
    }
    const token = crypto.randomBytes(32).toString("hex");
    authSessions.set(token, { expires: Date.now() + SESSION_TTL_MS });
    const secure = req.socket.encrypted || req.headers["x-forwarded-proto"] === "https";
    return sendJson(res, 200, { ok: true }, {
      "Set-Cookie": `${COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_TTL_MS / 1000}${secure ? "; Secure" : ""}`
    });
  }

  if (pathname === "/api/logout" && req.method === "POST") {
    if (!isSameOrigin(req)) return sendJson(res, 403, { error: "مصدر الطلب غير مسموح." });
    const token = parseCookies(req)[COOKIE_NAME];
    if (token) authSessions.delete(token);
    return sendJson(res, 200, { ok: true }, { "Set-Cookie": `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0` });
  }

  const token = getAuthSession(req);
  if (!token) return sendJson(res, 401, { error: "انتهت الجلسة. سجّل الدخول مجدداً." });
  if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method) && !isSameOrigin(req)) {
    return sendJson(res, 403, { error: "مصدر الطلب غير مسموح." });
  }

  if (pathname === "/api/status" && req.method === "GET") {
    const panel = persistPanelStatus(true);
    const sessions = SESSION_IDS.map(getStatus);
    const totals = sessions.reduce((acc, item) => ({
      messages: acc.messages + item.stats.messages,
      commands: acc.commands + item.stats.commands
    }), { messages: 0, commands: 0 });
    return sendJson(res, 200, { sessions, totals, system: panel.system, panel });
  }

  if (pathname === "/api/music/status" && req.method === "GET") {
    const ytdlp = await checkExecutable(process.env.YTDLP_PATH || "yt-dlp");
    const ffmpeg = await checkExecutable("ffmpeg", ["-version"]);
    let searchLibrary = { installed: false, version: "غير مثبت" };
    try {
      require.resolve("yt-search", { paths: [ROOT] });
      searchLibrary = { installed: true, version: "yt-search dependency loaded" };
    } catch {}
    return sendJson(res, 200, {
      searchLibrary,
      ytdlp,
      ffmpeg,
      ready: searchLibrary.installed && ytdlp.installed && ffmpeg.installed
    });
  }

  const sessionMatch = pathname.match(/^\/api\/sessions\/([12])(?:\/(start|stop|restart|appstate|config|logs))?$/);
  if (sessionMatch) {
    const id = safeId(sessionMatch[1]);
    const action = sessionMatch[2] || "";
    if (!action && req.method === "GET") return sendJson(res, 200, getStatus(id));
    if (action === "config" && req.method === "GET") return sendJson(res, 200, getSessionConfig(id));
    if (action === "logs" && req.method === "GET") {
      const count = Math.min(250, Math.max(1, Number(url.searchParams.get("limit")) || 120));
      return sendJson(res, 200, { logs: output.get(id).slice(-count) });
    }
    if (action === "start" && req.method === "POST") {
      const status = startSession(id);
      return sendJson(res, 200, { ok: true, status });
    }
    if (action === "stop" && req.method === "POST") {
      return sendJson(res, 200, { ok: true, ...stopSession(id) });
    }
    if (action === "restart" && req.method === "POST") {
      const child = processes.get(id);
      if (child && child.exitCode === null && child.signalCode === null) {
        if (!child.killed) child.kill("SIGTERM");
        const waitForExit = timeoutMs => new Promise(resolve => {
          if (child.exitCode !== null || child.signalCode !== null) return resolve(true);
          const timer = setTimeout(() => resolve(false), timeoutMs);
          child.once("exit", () => { clearTimeout(timer); resolve(true); });
        });
        let exited = await waitForExit(5000);
        if (!exited) {
          child.kill("SIGKILL");
          exited = await waitForExit(2000);
        }
        if (!exited) throw new Error(`تعذر إيقاف الجلسة ${id} لإعادة تشغيلها بأمان.`);
      }
      if (processes.get(id) === child) processes.delete(id);
      const status = startSession(id);
      return sendJson(res, 200, { ok: true, status });
    }
    if (action === "appstate" && req.method === "POST") {
      if (getStatus(id).running) return sendJson(res, 409, { error: "أوقف الجلسة قبل استبدال ملف تسجيل الدخول." });
      const body = await readBody(req);
      const raw = String(body.appState || "");
      validateAppState(raw);
      const target = sessionPaths(id).appState;
      const temp = `${target}.${process.pid}.tmp`;
      fs.writeFileSync(temp, raw.trim() + "\n", { mode: 0o600 });
      fs.renameSync(temp, target);
      try { fs.chmodSync(target, 0o600); } catch {}
      pushLog(id, "panel", "تم حفظ ملف appState الجديد بأمان.");
      return sendJson(res, 200, { ok: true, status: getStatus(id) });
    }
    if (action === "config" && req.method === "POST") {
      const body = await readBody(req);
      const config = saveSessionConfig(id, body);
      pushLog(id, "panel", "تم حفظ إعدادات الجلسة.");
      return sendJson(res, 200, { ok: true, config });
    }
  }

  return sendJson(res, 404, { error: "المسار غير موجود." });
}

const server = http.createServer((req, res) => {
  Promise.resolve(handle(req, res)).catch(error => {
    console.error("[PANEL]", error.message);
    if (!res.headersSent) sendJson(res, 400, { error: error.message || "حدث خطأ غير متوقع." });
    else res.end();
  });
});

server.listen(PORT, HOST, () => {
  console.log(`[PANEL] DANIEL control panel listening on ${HOST}:${PORT}`);
  persistPanelStatus(true);
  panelStatusTimer = setInterval(() => persistPanelStatus(true), 5000);
  panelStatusTimer.unref?.();
  if (String(process.env.AUTO_START_SESSIONS || "false").toLowerCase() !== "false") {
    SESSION_IDS.filter(id => fs.existsSync(sessionPaths(id).appState)).forEach((id, index) => {
      const run = () => {
        try { startSession(id); }
        catch (error) { pushLog(id, "panel", `تعذر التشغيل التلقائي: ${error.message}`); }
      };
      if (index === 0) run();
      else setTimeout(run, index * SESSION_START_GAP_MS + 1000).unref?.();
    });
  }
});

function shutdown() {
  if (panelStatusTimer) clearInterval(panelStatusTimer);
  persistPanelStatus(false);
  for (const [id, child] of processes) {
    pushLog(id, "panel", "إيقاف البوت بسبب إغلاق لوحة التحكم.");
    try { child.kill("SIGTERM"); } catch {}
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 9000).unref();
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
