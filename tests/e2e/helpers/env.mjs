import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const E2E_ROOT = path.resolve(__dirname, "..");
export const REPO_ROOT = path.resolve(__dirname, "../../..");

let loaded = false;

/**
 * Quietly loads .env.local from REPO_ROOT into process.env without overriding
 * already-set variables and without ever printing secret values.
 */
export function loadEnvLocal(cwd = REPO_ROOT) {
  if (loaded) return;
  loaded = true;
  const envPath = path.join(cwd, ".env.local");
  if (!fs.existsSync(envPath)) return;

  const raw = fs.readFileSync(envPath, "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

export function getRequiredEnv() {
  loadEnvLocal();
  const required = [
    "NEXT_PUBLIC_SUPABASE_URL",
    "NEXT_PUBLIC_SUPABASE_ANON_KEY",
    "SUPABASE_SERVICE_ROLE_KEY",
  ];
  const missing = required.filter((k) => !process.env[k]);
  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variable(s) in .env.local or process.env: ${missing.join(", ")}`
    );
  }
  return {
    supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
    anonKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY,
    turnstileConfigured: Boolean(process.env.TURNSTILE_SECRET_KEY),
  };
}

/**
 * Baseline-safe HTTP response parser: checks content-type before JSON.parse
 * so 404/500 HTML pages produce clean HTTP status failures instead of SyntaxError.
 */
export async function safeFetch(url, init = {}) {
  const res = await fetch(url, init);
  const contentType = res.headers.get("content-type") ?? "";
  const text = await res.text();
  let json = null;
  let isJson = false;
  if (contentType.toLowerCase().includes("application/json")) {
    try {
      json = text ? JSON.parse(text) : null;
      isJson = true;
    } catch {
      isJson = false;
    }
  }
  return {
    status: res.status,
    ok: res.ok,
    headers: res.headers,
    contentType,
    text,
    json,
    isJson,
  };
}
