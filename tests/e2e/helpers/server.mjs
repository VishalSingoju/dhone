import { spawn, spawnSync } from "node:child_process";
import net from "node:net";
import path from "node:path";
import { loadEnvLocal, REPO_ROOT } from "./env.mjs";

export function findFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

async function waitForHttpReady(baseUrl, child, timeoutMs, outputTail) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (child.exitCode !== null) {
      throw new Error(
        `Next.js server exited prematurely (code=${child.exitCode}). Output:\n${outputTail.join("")}`
      );
    }
    try {
      const res = await fetch(`${baseUrl}/`, { redirect: "manual" });
      if (res.status > 0 && res.status < 500) {
        await res.arrayBuffer().catch(() => {});
        return;
      }
    } catch {
      // Server still booting
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(
    `Timed out after ${timeoutMs}ms waiting for Next.js at ${baseUrl}. Output:\n${outputTail.join("")}`
  );
}

export async function startNextServer({
  cwd = REPO_ROOT,
  port,
  dev = process.env.E2E_DEV === "1",
  timeoutMs = dev ? 60000 : 30000,
} = {}) {
  loadEnvLocal(cwd);
  const chosenPort = port ?? (await findFreePort());
  const nextBin = path.join(cwd, "node_modules", "next", "dist", "bin", "next");
  const args = [nextBin, dev ? "dev" : "start", "-H", "127.0.0.1", "-p", String(chosenPort)];

  const child = spawn(process.execPath, args, {
    cwd,
    env: { ...process.env, NODE_ENV: dev ? "development" : "production" },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });

  const outputTail = [];
  const pushTail = (chunk) => {
    outputTail.push(String(chunk));
    if (outputTail.length > 40) outputTail.shift();
  };
  child.stdout?.on("data", pushTail);
  child.stderr?.on("data", pushTail);

  const baseUrl = `http://127.0.0.1:${chosenPort}`;

  const stop = async () => {
    if (child.exitCode !== null || child.killed) return;
    await new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      child.once("exit", finish);
      try {
        child.kill("SIGTERM");
      } catch {
        finish();
      }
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
      }, 4000);
    });
  };

  try {
    await waitForHttpReady(baseUrl, child, timeoutMs, outputTail);
  } catch (err) {
    await stop();
    throw err;
  }

  return { baseUrl, port: chosenPort, stop };
}

/**
 * Ensures a Next.js base URL is available for a standalone test file.
 * If E2E_BASE_URL is provided (by runner.mjs or caller), reuses it without owning it.
 */
export async function ensureBaseUrl() {
  loadEnvLocal();
  if (process.env.E2E_BASE_URL) {
    const baseUrl = process.env.E2E_BASE_URL.replace(/\/+$/, "");
    return { baseUrl, stop: async () => {} };
  }
  return startNextServer();
}
