"use strict";

const ID_RE = /^\d{5,25}$/;
function objectOrEmpty(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}
function cleanIdList(value) {
  return Array.isArray(value) ? [...new Set(value.map(String).filter(id => ID_RE.test(id)))].slice(0, 50) : [];
}
function cleanMap(value) {
  const source = objectOrEmpty(value);
  const result = Object.create(null);
  for (const [key, item] of Object.entries(source).slice(-500)) {
    if (!ID_RE.test(String(key))) continue;
    if (item && typeof item === "object" && Array.isArray(item)) continue;
    if (item === null || !["object", "boolean", "string", "number"].includes(typeof item)) continue;
    result[String(key)] = item;
  }
  return result;
}
function cleanNmGuard(value) {
  const source = objectOrEmpty(value);
  const result = Object.create(null);
  for (const [threadID, item] of Object.entries(source).slice(-500)) {
    if (!ID_RE.test(String(threadID)) || !item || typeof item !== "object" || Array.isArray(item)) continue;
    const title = String(item.title ?? "").trim().slice(0, 100);
    const interval = Number(item.intervalMs);
    if (!title) continue;
    result[threadID] = {
      title,
      intervalMs: Number.isFinite(interval) ? Math.min(86400000, Math.max(1000, Math.floor(interval))) : 5000
    };
  }
  return result;
}

function cleanAddlokList(value) {
  if (!Array.isArray(value)) return [];

  const result = [];
  const seen = new Set();

  for (const item of value) {
    const uid = String(
      item && typeof item === "object" ? item.uid || "" : item || ""
    ).trim();

    if (!ID_RE.test(uid) || seen.has(uid)) continue;
    seen.add(uid);

    const name = String(
      item && typeof item === "object" ? item.name || "" : ""
    ).trim().slice(0, 100);

    result.push({ uid, name: name || uid });
  }

  return result;
}

function normalizeData(value) {
  const data = objectOrEmpty(value);
  const prefix = typeof data.prefix === "string" && data.prefix.length > 0 && data.prefix.length <= 5 && !/\s/.test(data.prefix) ? data.prefix : "/";
  return {
    prefix,
    owners: cleanIdList(data.owners),
    admins: cleanIdList(data.admins),
    devil: objectOrEmpty(data.devil),
    devilpv: objectOrEmpty(data.devilpv),
    nikOriginal: cleanMap(data.nikOriginal),
    nikActive: cleanMap(data.nikActive),
    nmGuard: cleanNmGuard(data.nmGuard),
    addlok: {
      list: cleanAddlokList(objectOrEmpty(data.addlok).list),
      enabledThreads: cleanIdList(objectOrEmpty(data.addlok).enabledThreads)
    }
  };
}
module.exports = { normalizeData, cleanNmGuard };
