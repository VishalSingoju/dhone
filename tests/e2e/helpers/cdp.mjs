import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const CHROME_CANDIDATES = [
  process.env.E2E_CHROME_PATH,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
].filter(Boolean);

export function findBrowserBinary() {
  for (const p of CHROME_CANDIDATES) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error(
    `No Headless Chrome/Edge binary found. Checked: ${CHROME_CANDIDATES.join(", ")}`
  );
}

export async function launchCdpBrowser({ timeoutMs = 10000 } = {}) {
  const binary = findBrowserBinary();
  const baseTmp = process.env.E2E_TMP_DIR || os.tmpdir();
  fs.mkdirSync(baseTmp, { recursive: true });
  const userDataDir = path.join(
    baseTmp,
    `dhone_e2e_cdp_${process.pid}_${crypto.randomBytes(4).toString("hex")}`
  );
  fs.mkdirSync(userDataDir, { recursive: true });

  const child = spawn(
    binary,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--disable-background-networking",
      "--disable-sync",
      "--metrics-recording-only",
      "--remote-debugging-port=0",
      `--user-data-dir=${userDataDir}`,
      "about:blank",
    ],
    {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    }
  );

  let wsEndpoint;
  try {
    wsEndpoint = await new Promise((resolve, reject) => {
      let buf = "";
      const timer = setTimeout(() => {
        reject(new Error(`Timed out waiting for Chrome DevTools WS URL. Output: ${buf}`));
      }, timeoutMs);

      const onData = (chunk) => {
        buf += String(chunk);
        const m = buf.match(/DevTools listening on (ws:\/\/[^\s\r\n]+)/);
        if (m) {
          clearTimeout(timer);
          child.stderr?.off("data", onData);
          resolve(m[1]);
        }
      };

      child.stderr?.on("data", onData);
      child.once("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`Browser exited before CDP ready (code=${code}). Output: ${buf}`));
      });
    });
  } catch (err) {
    try {
      child.kill("SIGKILL");
    } catch {}
    fs.rmSync(userDataDir, { recursive: true, force: true });
    throw err;
  }

  const ws = new WebSocket(wsEndpoint);
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("Timed out opening CDP WebSocket")), 5000);
    ws.addEventListener("open", () => {
      clearTimeout(t);
      resolve();
    });
    ws.addEventListener("error", (e) => {
      clearTimeout(t);
      reject(new Error(`CDP WebSocket error: ${e?.message ?? "unknown"}`));
    });
  });

  let nextId = 1;
  const pending = new Map();
  const eventHandlers = new Map();

  ws.addEventListener("message", (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id !== undefined) {
      const slot = pending.get(msg.id);
      if (slot) {
        pending.delete(msg.id);
        if (msg.error) slot.reject(new Error(`CDP ${slot.method}: ${msg.error.message}`));
        else slot.resolve(msg.result);
      }
      return;
    }
    if (msg.method) {
      const set = eventHandlers.get(msg.method);
      if (set) {
        for (const fn of set) {
          try {
            fn(msg.params, msg.sessionId);
          } catch {}
        }
      }
    }
  });

  function send(method, params = {}, sessionId) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`CDP command timed out: ${method}`));
      }, 10000);
      pending.set(id, {
        method,
        resolve: (res) => {
          clearTimeout(timer);
          resolve(res);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
      ws.send(JSON.stringify(payload));
    });
  }

  function on(method, fn) {
    if (!eventHandlers.has(method)) eventHandlers.set(method, new Set());
    eventHandlers.get(method).add(fn);
    return () => eventHandlers.get(method)?.delete(fn);
  }

  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });

  await send("Page.enable", {}, sessionId);
  await send("Runtime.enable", {}, sessionId);
  await send("Network.enable", {}, sessionId);

  const dialogQueue = [];
  on("Page.javascriptDialogOpening", async () => {
    const next = dialogQueue.shift();
    if (next) {
      await send(
        "Page.handleJavaScriptDialog",
        { accept: next.accept !== false, ...(next.promptText !== undefined ? { promptText: String(next.promptText) } : {}) },
        sessionId
      ).catch(() => {});
    } else {
      await send("Page.handleJavaScriptDialog", { accept: false }, sessionId).catch(() => {});
    }
  });

  let interceptRules = [];
  let fetchEnabled = false;

  on("Fetch.requestPaused", async (params, sid) => {
    if (sid !== sessionId) return;
    const reqUrl = params.request?.url ?? "";
    const reqMethod = params.request?.method ?? "GET";
    let matchedIndex = -1;
    for (let i = 0; i < interceptRules.length; i++) {
      const r = interceptRules[i];
      if (r.match({ url: reqUrl, method: reqMethod })) {
        matchedIndex = i;
        break;
      }
    }
    if (matchedIndex >= 0) {
      const rule = interceptRules[matchedIndex];
      if (rule.once) interceptRules.splice(matchedIndex, 1);
      const bodyStr =
        typeof rule.body === "string" ? rule.body : JSON.stringify(rule.body ?? {});
      const headers = Object.entries({
        "Content-Type": "application/json",
        ...(rule.headers ?? {}),
      }).map(([name, value]) => ({ name, value: String(value) }));
      await send(
        "Fetch.fulfillRequest",
        {
          requestId: params.requestId,
          responseCode: rule.status ?? 500,
          responseHeaders: headers,
          body: Buffer.from(bodyStr, "utf8").toString("base64"),
        },
        sessionId
      ).catch(() => {});
    } else {
      await send("Fetch.continueRequest", { requestId: params.requestId }, sessionId).catch(() => {});
    }
  });

  async function evaluate(expression, { awaitPromise = true } = {}) {
    const res = await send(
      "Runtime.evaluate",
      { expression, awaitPromise, returnByValue: true },
      sessionId
    );
    if (res.exceptionDetails) {
      const desc =
        res.exceptionDetails.exception?.description ||
        res.exceptionDetails.text ||
        "Runtime evaluation error";
      throw new Error(`CDP evaluate error: ${desc}`);
    }
    return res.result?.value;
  }

  async function waitFor(fnExpr, { timeoutMs: tMs = 4000, intervalMs = 100, message } = {}) {
    const deadline = Date.now() + tMs;
    let lastErr = null;
    while (Date.now() < deadline) {
      try {
        const val = await evaluate(`(async () => (${fnExpr}))()`);
        if (val) return val;
      } catch (e) {
        lastErr = e;
      }
      await new Promise((r) => setTimeout(r, intervalMs));
    }
    throw new Error(
      message ||
        `waitFor timed out after ${tMs}ms${lastErr ? ` (${lastErr.message})` : ""}`
    );
  }

  async function goto(url, { timeoutMs: tMs = 10000 } = {}) {
    let loaded = false;
    const off = on("Page.loadEventFired", (_p, sid) => {
      if (sid === sessionId) loaded = true;
    });
    try {
      await send("Page.navigate", { url }, sessionId);
      const deadline = Date.now() + tMs;
      while (!loaded && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 50));
      }
      await waitFor("document.readyState === 'complete'", {
        timeoutMs: 3000,
        message: `Document did not reach readyState=complete for ${url}`,
      });
      await new Promise((r) => setTimeout(r, 150));
    } finally {
      off();
    }
  }

  async function waitForSelector(selector, { timeoutMs: tMs = 4000, message } = {}) {
    return waitFor(`Boolean(document.querySelector(${JSON.stringify(selector)}))`, {
      timeoutMs: tMs,
      message: message || `Expected selector ${selector} within ${tMs}ms`,
    });
  }

  async function waitForText(text, { timeoutMs: tMs = 4000, message } = {}) {
    return waitFor(
      `Boolean(document.body && document.body.innerText.includes(${JSON.stringify(text)}))`,
      {
        timeoutMs: tMs,
        message: message || `Expected text ${JSON.stringify(text)} within ${tMs}ms`,
      }
    );
  }

  async function waitForUrl(substring, { timeoutMs: tMs = 7000, message } = {}) {
    const ms = Math.max(tMs, 7000);
    if (substring === "/admin") {
      return waitFor(
        `window.location.pathname.startsWith('/admin') && !window.location.pathname.startsWith('/admin/login')`,
        {
          timeoutMs: ms,
          message: message || `Expected URL on /admin dashboard (not /admin/login) within ${ms}ms`,
        }
      );
    }
    return waitFor(`window.location.href.includes(${JSON.stringify(substring)})`, {
      timeoutMs: ms,
      message: message || `Expected URL containing ${JSON.stringify(substring)} within ${ms}ms`,
    });
  }

  async function fill(selector, value) {
    await waitForSelector(selector, { timeoutMs: 4000 });
    const ok = await evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return false;
      el.focus();
      const proto = el.tagName === 'TEXTAREA'
        ? window.HTMLTextAreaElement.prototype
        : window.HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(el, ${JSON.stringify(String(value))});
      else el.value = ${JSON.stringify(String(value))};
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    if (!ok) throw new Error(`fill failed for selector: ${selector}`);
  }

  async function selectOption(selector, value) {
    await waitForSelector(selector, { timeoutMs: 4000 });
    const ok = await evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return false;
      const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')?.set;
      if (setter) setter.call(el, ${JSON.stringify(String(value))});
      else el.value = ${JSON.stringify(String(value))};
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    if (!ok) throw new Error(`selectOption failed for selector: ${selector}`);
  }

  async function click(selector) {
    await waitForSelector(selector, { timeoutMs: 4000 });
    const ok = await evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return false;
      el.click();
      return true;
    })()`);
    if (!ok) throw new Error(`click failed for selector: ${selector}`);
  }

  async function clickButtonText(substring) {
    await waitFor(
      `Array.from(document.querySelectorAll('button, a')).some(el => (el.innerText || '').includes(${JSON.stringify(substring)}))`,
      { timeoutMs: 4000, message: `Button/link with text ${JSON.stringify(substring)} not found` }
    );
    await evaluate(`(() => {
      const els = Array.from(document.querySelectorAll('button, a'));
      const target = els.find(el => (el.innerText || '').includes(${JSON.stringify(substring)}));
      if (!target) throw new Error('Target not found');
      target.click();
    })()`);
  }

  async function clearState(origin) {
    await send("Network.clearBrowserCookies", {}, sessionId);
    if (origin) {
      await send(
        "Storage.clearDataForOrigin",
        { origin, storageTypes: "all" },
        sessionId
      ).catch(() => {});
    }
    await evaluate(`(() => { try { localStorage.clear(); sessionStorage.clear(); } catch {} })()`).catch(
      () => {}
    );
  }

  async function clearCookies() {
    await send("Network.clearBrowserCookies", {}, sessionId);
  }

  function queueDialogs(responses) {
    for (const r of responses) {
      if (typeof r === "string") dialogQueue.push({ accept: true, promptText: r });
      else if (r === null) dialogQueue.push({ accept: false });
      else dialogQueue.push(r);
    }
  }

  function clearDialogQueue() {
    dialogQueue.length = 0;
  }

  async function setInterceptions(rules) {
    interceptRules = [...rules];
    if (!fetchEnabled) {
      await send(
        "Fetch.enable",
        { patterns: [{ urlPattern: "*", requestStage: "Request" }] },
        sessionId
      );
      fetchEnabled = true;
    }
  }

  async function clearInterceptions() {
    interceptRules = [];
    if (fetchEnabled) {
      await send("Fetch.disable", {}, sessionId).catch(() => {});
      fetchEnabled = false;
    }
  }

  async function close() {
    try {
      await clearInterceptions();
    } catch {}
    try {
      ws.close();
    } catch {}
    await new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      child.once("exit", finish);
      try {
        child.kill("SIGTERM");
      } catch {}
      setTimeout(() => {
        if (done) return;
        try {
          if (process.platform === "win32" && child.pid) {
            spawnSync("taskkill", ["/T", "/F", "/PID", String(child.pid)], {
              stdio: "ignore",
              windowsHide: true,
            });
          } else {
            child.kill("SIGKILL");
          }
        } catch {}
        finish();
      }, 2000);
    });
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }

  return {
    goto,
    evaluate,
    waitFor,
    waitForSelector,
    waitForText,
    waitForUrl,
    fill,
    selectOption,
    click,
    clickButtonText,
    clearState,
    clearCookies,
    queueDialogs,
    clearDialogQueue,
    setInterceptions,
    clearInterceptions,
    close,
  };
}
