const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const state = { sessions: [], activeLogSession: "1", refreshTimer: null, lastStatus: null };
const COMMAND_SECTIONS = [
  { title: "حالة النظام", description: "أوامر معلومات البوت", commands: [["/uptime", "مدة تشغيل DANIEL واستهلاك الذاكرة"], ["/ابتايم", "اسم بديل لعرض مدة التشغيل"]] },
  { title: "إدارة البادئة", description: "تخصيص بداية أوامر البوت", commands: [["/prefix", "عرض البادئة الحالية"], ["/prefix #", "تغيير البادئة إلى الرمز #"], ["/بادئة !", "تغيير البادئة بالعربية"]] },
  { title: "أدوات المطور", description: "أوامر صيانة وحماية المجموعات — للمطور فقط", commands: [["/devil", "إدارة نظام الرسائل المحدد"], ["/devilpv", "إدارة أهداف الرسائل الخاصة"], ["/nik", "حماية ألقاب أعضاء المجموعة"], ["/nm", "حماية اسم المجموعة"]] }
];

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
}
function number(value) { return new Intl.NumberFormat("en-US").format(Number(value) || 0); }
function duration(seconds) {
  const s = Math.max(0, Number(seconds) || 0);
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${m}m`;
  if (m) return `${m}m ${sec}s`;
  return `${sec}s`;
}
function toast(message, isError = false) {
  const node = document.createElement("div");
  node.className = `toast${isError ? " error" : ""}`;
  node.textContent = message;
  $("#toastArea").appendChild(node);
  setTimeout(() => node.remove(), 3700);
}
async function api(url, options = {}) {
  const response = await fetch(url, { credentials: "same-origin", ...options, headers: { ...(options.body ? { "Content-Type": "application/json" } : {}), ...(options.headers || {}) } });
  let data = {};
  try { data = await response.json(); } catch {}
  if (response.status === 401) { showLogin(); throw new Error(data.error || "انتهت جلسة الدخول."); }
  if (!response.ok) throw new Error(data.error || "تعذر تنفيذ الطلب.");
  return data;
}
function showLogin() {
  clearInterval(state.refreshTimer);
  $("#appView").classList.add("hidden");
  $("#loginView").classList.remove("hidden");
  $("#password").value = "";
}
function showApp() {
  $("#loginView").classList.add("hidden");
  $("#appView").classList.remove("hidden");
  refreshStatus();
  clearInterval(state.refreshTimer);
  state.refreshTimer = setInterval(refreshStatus, 6000);
}

$("#loginForm").addEventListener("submit", async event => {
  event.preventDefault();
  const button = event.submitter;
  button.disabled = true;
  $("#loginError").textContent = "";
  try {
    await api("/api/login", { method: "POST", body: JSON.stringify({ password: $("#password").value }) });
    showApp();
  } catch (error) { $("#loginError").textContent = error.message; }
  finally { button.disabled = false; }
});
$("#showPassword").addEventListener("click", () => {
  const field = $("#password");
  field.type = field.type === "password" ? "text" : "password";
});
$("#logoutBtn").addEventListener("click", async () => {
  try { await api("/api/logout", { method: "POST", body: "{}" }); } catch {}
  showLogin();
});

function renderSessionCard(session, large = false) {
  const id = session.id;
  const running = session.running;
  const label = id === "1" ? "الأولى" : "الثانية";
  const fileExists = session.appStateExists;
  return `<article class="session-card ${running ? "is-running" : ""} ${large ? "session-card-large" : ""}" data-session-card="${id}">
    <div class="session-card-top"><div class="session-identity"><div class="session-avatar ${id === "2" ? "second" : ""}">${id === "1" ? "01" : "02"}</div><div><div class="session-name">الجلسة ${label}</div><div class="session-subtitle">MESSENGER ACCOUNT / SLOT 0${id}</div></div></div><span class="status-pill ${running && !session.stopping ? "online" : ""}"><i></i>${session.stopping ? "جارٍ الإيقاف" : running ? "متصلة" : "متوقفة"}</span></div>
    <div class="session-divider"></div>
    <div class="session-info-grid"><div class="info-item"><span>معرّف حساب البوت</span><b>${escapeHtml(session.botId || "—")}</b></div><div class="info-item"><span>مدة التشغيل</span><b>${running ? duration(session.uptimeSeconds) : "—"}</b></div><div class="info-item"><span>الرسائل المسجلة</span><b>${number(session.stats.messages)}</b></div><div class="info-item"><span>الأوامر المنفذة</span><b>${number(session.stats.commands)}</b></div></div>
    ${large ? `<div class="session-file"><i class="file-indicator ${fileExists ? "present" : ""}"></i>${fileExists ? "ملف appState محفوظ" : "لم يتم رفع ملف appState"}</div>` : ""}
    <div class="session-actions"><button class="action-btn ${running ? "stop" : "start"}" data-action="${running ? "stop" : "start"}" data-id="${id}" ${session.stopping ? "disabled" : ""}>${session.stopping ? "جارٍ الإيقاف" : running ? "■ إيقاف" : "▶ تشغيل"}</button>${running ? `<button class="action-btn" data-action="restart" data-id="${id}">⟳ إعادة تشغيل</button>` : ""}<button class="action-btn" data-action="appstate" data-id="${id}">ملف الدخول</button><button class="action-btn settings" title="إعدادات" data-action="config" data-id="${id}">⚙</button></div>
  </article>`;
}
function renderSessions() {
  const list = state.sessions;
  $("#overviewSessions").innerHTML = list.map(item => renderSessionCard(item)).join("");
  $("#fullSessions").innerHTML = list.map(item => renderSessionCard(item, true)).join("");
}
function renderCommandDirectory() {
  const container = document.getElementById("commandDirectory");
  if (!container) return;
  const activePrefix = state.sessions.find(item => item.id === "1")?.prefix || "/";
  container.innerHTML = COMMAND_SECTIONS.map(section => `<article class="panel-card command-category"><div class="command-category-head"><div><h3>${escapeHtml(section.title)}</h3><p>${escapeHtml(section.description)}</p></div><span>${section.commands.length.toLocaleString("ar-EG")} أوامر</span></div><div class="command-entry-list">${section.commands.map(([command, description]) => `<div class="command-entry"><div><code>${escapeHtml(command.replace(/^\//, activePrefix))}</code><small>${escapeHtml(description)}</small></div><button class="copy-command" type="button" data-copy="${escapeHtml(command.replace(/^\//, activePrefix))}">نسخ</button></div>`).join("")}</div></article>`).join("");
}

function renderProtectionLayers(layers) {
  const container = document.getElementById("protectionLayers");
  const count = document.getElementById("protectionCount");
  if (!container || !count) return;
  const list = Array.isArray(layers) ? layers : [];
  const enabled = list.filter(item => item.enabled === true).length;
  count.textContent = `${enabled} / ${list.length} مفعّلة`;
  count.className = `status-pill ${enabled === list.length ? "online" : "offline"}`;
  container.innerHTML = list.map(item => `<div class="protection-item ${item.enabled ? "enabled" : "disabled"}"><i></i><div><b>${escapeHtml(item.name)}</b><small>${item.enabled ? "مفعّلة" : "غير مفعّلة"}</small></div></div>`).join("") || `<div class="terminal-empty">لا تتوفر بيانات طبقات الحماية.</div>`;
}

function renderStatus(data) {
  state.lastStatus = data;
  state.sessions = data.sessions || [];
  if (!document.getElementById("commandsView")?.classList.contains("hidden")) renderCommandDirectory();
  const online = state.sessions.filter(item => item.running).length;
  $("#onlineCount").innerHTML = `${online} <small>/ 2</small>`;
  $("#messageCount").textContent = number(data.totals.messages);
  $("#commandCount").textContent = number(data.totals.commands);
  $("#memoryValue").innerHTML = `${number(data.system.memoryMb)} <small>MB</small>`;
  $("#nodeValue").textContent = `Node.js ${data.system.node}`;
  $("#systemNode").textContent = data.system.node;
  $("#systemPlatform").textContent = data.system.platform;
  $("#panelUptime").textContent = duration(data.system.uptimeSeconds);
  $("#systemUptime").textContent = duration(data.system.systemUptimeSeconds);
  $("#freeMemory").textContent = `${number(data.system.freeMemoryMb)} MB`;
  $("#heapUsage").textContent = `${number(data.system.heapUsedMb)} / ${number(data.system.heapTotalMb)} MB`;
  $("#cpuLoad").textContent = (data.system.loadAverage || []).join(" / ");
  renderSessions();
  renderProtectionLayers(data.system?.protectionLayers);
  $("#topDate").textContent = new Intl.DateTimeFormat("ar-EG", { timeZone: "Africa/Cairo", dateStyle: "medium", timeStyle: "short" }).format(new Date());
}
async function refreshStatus() {
  try { renderStatus(await api("/api/status")); }
  catch (error) { if (!error.message.includes("انتهت")) toast(error.message, true); }
}
$("#refreshBtn").addEventListener("click", refreshStatus);
$("#refreshMusicBtn").addEventListener("click", loadMusicStatus);
document.addEventListener("click", async event => {
  const copyButton = event.target.closest("[data-copy]");
  if (!copyButton) return;
  try { await navigator.clipboard.writeText(copyButton.dataset.copy); toast("تم نسخ الأمر."); }
  catch { toast("تعذر النسخ من المتصفح.", true); }
});
$("#startAllBtn").addEventListener("click", () => bulkAction("start"));
$("#stopAllBtn").addEventListener("click", () => bulkAction("stop"));
async function bulkAction(action) {
  const sessions = state.sessions.filter(item => action === "start" ? !item.running && item.appStateExists : item.running);
  if (!sessions.length) return toast(action === "start" ? "لا توجد جلسات متوقفة بملف دخول محفوظ." : "لا توجد جلسات تعمل حالياً.");
  for (const item of sessions) {
    try { await api(`/api/sessions/${item.id}/${action}`, { method: "POST", body: "{}" }); }
    catch (error) { toast(`الجلسة ${item.id}: ${error.message}`, true); }
  }
  toast(action === "start" ? "تم إرسال أوامر التشغيل." : "تم إرسال أوامر الإيقاف.");
  setTimeout(refreshStatus, 800);
}

document.addEventListener("click", async event => {
  const nav = event.target.closest("[data-view]");
  if (nav) return switchView(nav.dataset.view);
  const goto = event.target.closest("[data-goto]");
  if (goto) return switchView(goto.dataset.goto);
  const button = event.target.closest("[data-action]");
  if (!button) return;
  const { action, id } = button.dataset;
  if (["start", "stop", "restart"].includes(action)) {
    button.disabled = true;
    try {
      await api(`/api/sessions/${id}/${action}`, { method: "POST", body: "{}" });
      toast(action === "start" ? `تم بدء الجلسة ${id}.` : action === "stop" ? `تم إيقاف الجلسة ${id}.` : `تمت إعادة تشغيل الجلسة ${id}.`);
      setTimeout(refreshStatus, 500);
    } catch (error) { toast(error.message, true); }
    finally { button.disabled = false; }
  } else if (action === "appstate") openAppStateModal(id);
  else if (action === "config") openConfigModal(id);
});
function switchView(name) {
  const labels = { overview: "نظرة عامة", commands: "دليل الأوامر", sessions: "إدارة الجلسات", activity: "سجل النشاط", music: "مركز الموسيقى" };
  $$(".view-section").forEach(section => section.classList.add("hidden"));
  $(`#${name}View`).classList.remove("hidden");
  $$(".nav-item").forEach(item => item.classList.toggle("active", item.dataset.view === name));
  $("#crumbTitle").textContent = labels[name] || "نظرة عامة";
  if (name === "commands") renderCommandDirectory();
  if (name === "activity") loadLogs(state.activeLogSession);
  if (name === "music") loadMusicStatus();
  refreshStatus();
}


async function loadMusicStatus() {
  const ids = ["musicSearchStatus", "musicYtdlpStatus", "musicFfmpegStatus", "musicReadyBadge"];
  ids.forEach(id => { const el = document.getElementById(id); if (el) { el.textContent = "جارٍ الفحص"; el.className = "status-pill"; } });
  try {
    const result = await api("/api/music/status");
    const setStatus = (id, item) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.textContent = item?.installed ? "جاهز" : "غير مثبت";
      el.className = `status-pill ${item?.installed ? "online" : "offline"}`;
    };
    setStatus("musicSearchStatus", result.searchLibrary);
    setStatus("musicYtdlpStatus", result.ytdlp);
    setStatus("musicFfmpegStatus", result.ffmpeg);
    document.getElementById("musicSearchVersion").textContent = result.searchLibrary?.version || "—";
    document.getElementById("musicYtdlpVersion").textContent = result.ytdlp?.version || "—";
    document.getElementById("musicFfmpegVersion").textContent = result.ffmpeg?.version || "—";
    const ready = document.getElementById("musicReadyBadge");
    ready.textContent = result.ready ? "جاهز لإرسال الأغاني" : "يحتاج إعداد الخادم";
    ready.className = `status-pill ${result.ready ? "online" : "offline"}`;
  } catch (error) {
    toast(error.message || "تعذر فحص متطلبات الموسيقى.", true);
  }
}

const modal = $("#modalBackdrop");
function showModal(title, eyebrow, html) {
  $("#modalTitle").textContent = title;
  $("#modalEyebrow").textContent = eyebrow;
  $("#modalContent").innerHTML = html;
  modal.classList.remove("hidden");
}
function closeModal() { modal.classList.add("hidden"); $("#modalContent").innerHTML = ""; }
$("#modalClose").addEventListener("click", closeModal);
modal.addEventListener("click", event => { if (event.target === modal) closeModal(); });
document.addEventListener("keydown", event => { if (event.key === "Escape") closeModal(); });

async function openAppStateModal(id) {
  const session = state.sessions.find(item => item.id === id);
  if (session?.running) return toast("أوقف الجلسة قبل تغيير ملف الدخول.", true);
  showModal(`ملف دخول الجلسة ${id}`, "SECURE SESSION FILE", `<div class="field-group"><label>ملف appState بصيغة JSON</label><div class="drop-zone"><label for="appStateFile">＋ اختر ملف JSON من جهازك</label><input id="appStateFile" type="file" accept=".json,application/json"></div><textarea id="appStateText" spellcheck="false" placeholder='الصق محتوى ملف appState هنا...'></textarea><div class="field-hint">يُحفظ الملف على الخادم باسم appState${id === "1" ? "" : id}.json. لن يظهر محتواه مرة أخرى داخل اللوحة.</div></div><div class="modal-actions"><button class="primary-btn" id="saveAppState">حفظ ملف الدخول</button><button class="modal-secondary" id="cancelModal">إلغاء</button></div>`);
  $("#appStateFile").addEventListener("change", async event => {
    const file = event.target.files[0];
    if (!file) return;
    if (file.size > 1024 * 1024) return toast("الملف أكبر من 1 ميغابايت.", true);
    $("#appStateText").value = await file.text();
  });
  $("#cancelModal").addEventListener("click", closeModal);
  $("#saveAppState").addEventListener("click", async () => {
    const content = $("#appStateText").value;
    try {
      await api(`/api/sessions/${id}/appstate`, { method: "POST", body: JSON.stringify({ appState: content }) });
      toast("تم حفظ ملف الدخول بأمان."); closeModal(); refreshStatus();
    } catch (error) { toast(error.message, true); }
  });
}
async function openConfigModal(id) {
  try {
    const config = await api(`/api/sessions/${id}/config`);
    showModal(`إعدادات الجلسة ${id}`, "DANIEL SESSION SETTINGS", `<div class="field-group"><label>اسم البوت</label><input value="DANIEL" disabled><div class="field-hint">اسم النظام ثابت: DANIEL</div></div><div class="field-group"><label>معرّفات المطوّر المصرّح بها</label><input id="cfgDevIds" value="${escapeHtml(config.developerIds.join(", "))}" placeholder="61500000000000, 61500000000001"><div class="field-hint">افصل بين أكثر من معرّف بفاصلة. الإعدادات مستقلة لكل جلسة. اسم المطوّر في النظام هو DANIEL.</div></div><div class="modal-actions"><button class="primary-btn" id="saveConfig">حفظ الإعدادات</button><button class="modal-secondary" id="cancelModal">إلغاء</button></div>`);
    $("#cancelModal").addEventListener("click", closeModal);
    $("#saveConfig").addEventListener("click", async () => {
      const payload = {
        developerIds: $("#cfgDevIds").value
      };
      try {
        await api(`/api/sessions/${id}/config`, { method: "POST", body: JSON.stringify(payload) });
        toast("تم حفظ إعدادات الجلسة. أعد تشغيلها لتطبيق التغييرات."); closeModal();
      } catch (error) { toast(error.message, true); }
    });
  } catch (error) { toast(error.message, true); }
}

$$("[data-log-session]").forEach(button => button.addEventListener("click", () => {
  state.activeLogSession = button.dataset.logSession;
  $$("[data-log-session]").forEach(item => item.classList.toggle("active", item === button));
  loadLogs(state.activeLogSession);
}));
async function loadLogs(id) {
  try {
    const data = await api(`/api/sessions/${id}/logs?limit=250`);
    $("#terminalTitle").textContent = `SESSION 0${id} / OUTPUT`;
    const box = $("#terminalBody");
    if (!data.logs.length) {
      box.innerHTML = '<div class="terminal-empty">لا توجد سجلات بعد. شغّل الجلسة لعرض المخرجات.</div>';
      return;
    }
    box.innerHTML = data.logs.map(log => `<div class="terminal-line ${log.stream === "stderr" || log.stream === "error" ? "stderr" : ""}"><span class="terminal-time">${new Date(log.time).toLocaleTimeString("en-GB")}</span><span class="terminal-stream">${escapeHtml(log.stream.toUpperCase())}</span><span class="terminal-text">${escapeHtml(log.text)}</span></div>`).join("");
    box.scrollTop = box.scrollHeight;
  } catch (error) { toast(error.message, true); }
}
$("#clearLogsViewRefresh").addEventListener("click", () => loadLogs(state.activeLogSession));
$("#copyLogsBtn").addEventListener("click", async () => {
  try {
    const data = await api(`/api/sessions/${state.activeLogSession}/logs?limit=250`);
    await navigator.clipboard.writeText(data.logs.map(item => `[${item.time}] [${item.stream}] ${item.text}`).join("\n"));
    toast("تم نسخ السجل.");
  } catch (error) { toast(error.message || "تعذر نسخ السجل.", true); }
});

(async () => {
  try {
    await api("/api/status");
    showApp();
  } catch { showLogin(); }
})();
