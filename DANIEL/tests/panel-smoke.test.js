"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const { spawn } = require("node:child_process");

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}
async function waitForHealth(url, child) {
  const started = Date.now();
  while (Date.now() - started < 10000) {
    if (child.exitCode !== null) throw new Error("panel exited before it became healthy");
    try {
      const response = await fetch(`${url}/health`);
      if (response.ok) return response;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error("panel health check timed out");
}

test("panel refuses to start when no private password is configured", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "daniel-panel-no-password-"));
  const port = await freePort();
  const root = path.resolve(__dirname, "../..");
  const child = spawn(process.execPath, [path.join(root, "panel.js")], {
    cwd: root,
    env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", DANIEL_DATA_DIR: dir, PANEL_PASSWORD: "", AUTO_START_SESSIONS: "false" },
    stdio: ["ignore", "ignore", "pipe"]
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", chunk => { stderr += chunk; });
  try {
    const exitCode = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error("panel did not reject a missing password"));
      }, 5000);
      child.once("error", error => { clearTimeout(timer); reject(error); });
      child.once("exit", code => { clearTimeout(timer); resolve(code); });
    });
    assert.equal(exitCode, 1);
    assert.match(stderr, /PANEL_PASSWORD/);
  } finally {
    if (child.exitCode === null) child.kill("SIGKILL");
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test("panel migrates legacy branding and removes retired automation config while preserving developer IDs", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "daniel-panel-migration-"));
  const port = await freePort();
  const root = path.resolve(__dirname, "../..");
  const oldConfig = {
    BOT_NAME: "FELIX",
    DEV_NAME: "FELIX DEVELOPER",
    DEV_ID: "12345678901",
    BOT_NICK: "old-nick",
    NICK_GUARD_ENABLED: true,
    SESSIONS: { "1": { BOT_NAME: "FELIX", DEV_NAME: "FELIX DEVELOPER", DEV_IDS: ["12345678901"], DEV_NICK: "old-dev" } }
  };
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify(oldConfig));
  const child = spawn(process.execPath, [path.join(root, "panel.js")], {
    cwd: root,
    env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", DANIEL_DATA_DIR: dir, PANEL_PASSWORD: "test-password-123456", AUTO_START_SESSIONS: "false" },
    stdio: ["ignore", "ignore", "pipe"]
  });
  try {
    await waitForHealth(`http://127.0.0.1:${port}`, child);
    const migrated = JSON.parse(fs.readFileSync(path.join(dir, "config.json"), "utf8"));
    assert.equal(migrated.BOT_NAME, "DANIEL");
    assert.equal(migrated.DEV_NAME, "DANIEL");
    assert.equal(migrated.SESSIONS["1"].BOT_NAME, "DANIEL");
    assert.deepEqual(migrated.SESSIONS["1"].DEV_IDS, ["12345678901"]);
    for (const key of ["BOT_NICK", "DEV_NICK", "NICK_GUARD_ENABLED"]) assert.equal(Object.hasOwn(migrated, key), false);
    assert.equal(Object.hasOwn(migrated.SESSIONS["1"], "DEV_NICK"), false);
  } finally {
    child.kill("SIGTERM");
    await Promise.race([
      new Promise(resolve => child.once("exit", resolve)),
      new Promise(resolve => setTimeout(resolve, 3000))
    ]);
    if (child.exitCode === null) child.kill("SIGKILL");
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("panel boots securely, serves the music page and exposes live status endpoints", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "daniel-panel-test-"));
  const port = await freePort();
  const password = "test-password-123456";
  const root = path.resolve(__dirname, "../..");
  const child = spawn(process.execPath, [path.join(root, "panel.js")], {
    cwd: root,
    env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", DANIEL_DATA_DIR: dir, PANEL_PASSWORD: password, AUTO_START_SESSIONS: "false" },
    stdio: ["ignore", "pipe", "pipe"]
  });
  try {
    const health = await waitForHealth(`http://127.0.0.1:${port}`, child);
    assert.equal((await health.json()).ok, true);

    const page = await fetch(`http://127.0.0.1:${port}`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /musicView/);

    const crossOriginLogin = await fetch(`http://127.0.0.1:${port}/api/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://attacker.example" },
      body: JSON.stringify({ password })
    });
    assert.equal(crossOriginLogin.status, 403);

    const badLogin = await fetch(`http://127.0.0.1:${port}/api/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: "incorrect" })
    });
    assert.equal(badLogin.status, 401);

    const invalidContentType = await fetch(`http://127.0.0.1:${port}/api/login`, {
      method: "POST", headers: { "Content-Type": "text/plain" }, body: password
    });
    assert.equal(invalidContentType.status, 400);

    const login = await fetch(`http://127.0.0.1:${port}/api/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password })
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get("set-cookie").split(";")[0];
    assert.match(login.headers.get("set-cookie"), /HttpOnly/);
    assert.match(login.headers.get("set-cookie"), /SameSite=Strict/);

    const crossOriginLogout = await fetch(`http://127.0.0.1:${port}/api/logout`, {
      method: "POST", headers: { cookie, "Content-Type": "application/json", Origin: "https://attacker.example" }, body: "{}"
    });
    assert.equal(crossOriginLogout.status, 403);

    const statusResponse = await fetch(`http://127.0.0.1:${port}/api/status`, { headers: { cookie } });
    assert.equal(statusResponse.status, 200);
    assert.equal(statusResponse.headers.get("x-frame-options"), "DENY");
    assert.equal(statusResponse.headers.get("permissions-policy"), "camera=(), microphone=(), geolocation=()");
    const status = await statusResponse.json();
    assert.equal(status.panel.online, true);
    assert.ok(status.panel.uptimeSeconds >= 0);
    assert.ok(status.system.systemUptimeSeconds >= 0);
    assert.ok(status.system.logicalCores >= 1);
    assert.ok(status.system.cpuModel.length > 0);
    assert.ok(status.system.heapUsedMb >= 0);
    assert.ok(status.system.heapTotalMb >= status.system.heapUsedMb);
    assert.ok(status.system.freeMemoryMb >= 0);
    assert.ok(status.system.processUptimeSeconds >= 0);
    assert.ok(Array.isArray(status.system.protectionLayers));
    assert.equal(status.system.protectionLayers.length, 30);
    assert.ok(status.system.protectionLayers.every(layer => typeof layer.enabled === "boolean"));
    assert.deepEqual(status.sessions.map(item => item.id), ["1", "2"]);

    const musicResponse = await fetch(`http://127.0.0.1:${port}/api/music/status`, { headers: { cookie } });
    assert.equal(musicResponse.status, 200);
    const music = await musicResponse.json();
    assert.equal(typeof music.ready, "boolean");
    assert.equal(typeof music.ytdlp.installed, "boolean");
    assert.equal(typeof music.ffmpeg.installed, "boolean");

    for (let i = 0; i < 8; i++) {
      const failed = await fetch(`http://127.0.0.1:${port}/api/login`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: "wrong-password" })
      });
      assert.equal(failed.status, 401);
    }
    const throttled = await fetch(`http://127.0.0.1:${port}/api/login`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: "wrong-password" })
    });
    assert.equal(throttled.status, 429);

    const heartbeat = JSON.parse(fs.readFileSync(path.join(dir, "daniel-panel-status.json"), "utf8"));
    assert.equal(heartbeat.online, true);
    assert.ok(heartbeat.timestamp > 0);
  } finally {
    child.kill("SIGTERM");
    await Promise.race([
      new Promise(resolve => child.once("exit", resolve)),
      new Promise(resolve => setTimeout(resolve, 3000))
    ]);
    if (child.exitCode === null) child.kill("SIGKILL");
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
