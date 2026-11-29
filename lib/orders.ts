import { validatePhone } from "./phone.ts";

export const MAX_ORDER_LINE_QTY = 20;
export const ORDER_HOLD_MINUTES = 15;
export const ORDER_RATE_LIMIT = {
  emailMax: 5,
  ipMax: 10,
  windowMs: 10 * 60 * 1000,
};

export type ValidatedOrderInput = {
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  address: {
    line1: string;
    line2: string;
    city: string;
    state: string;
    postalCode: string;
  };
  items: { variant_id: string; qty: number }[];
  saveAddress: boolean;
};

type RawOrderBody = {
  customerName?: unknown;
  customerEmail?: unknown;
  customerPhone?: unknown;
  address?: {
    line1?: unknown;
    line2?: unknown;
    city?: unknown;
    state?: unknown;
    postalCode?: unknown;
  };
  items?: unknown;
  saveAddress?: unknown;
  turnstileToken?: unknown;
};

const EMAIL_RE = /^[^\s@.]+(?:\.[^\s@.]+)*@[^\s@.]+(?:\.[^\s@.]+)+$/;

export function extractClientIp(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;
  return "unknown";
}

export function validateOrderInput(
  body: unknown
): { ok: true; value: ValidatedOrderInput } | { ok: false; error: string } {
  if (typeof body !== "object" || body === null) {
    return { ok: false, error: "Invalid request body." };
  }

  const b = body as RawOrderBody;
  const customerName = typeof b.customerName === "string" ? b.customerName.trim() : "";
  const customerEmail = typeof b.customerEmail === "string" ? b.customerEmail.trim() : "";
  const rawPhone = typeof b.customerPhone === "string" ? b.customerPhone.trim() : "";

  const addr = typeof b.address === "object" && b.address !== null ? b.address : {};
  const line1 = typeof addr.line1 === "string" ? addr.line1.trim() : "";
  const line2 = typeof addr.line2 === "string" ? addr.line2.trim() : "";
  const city = typeof addr.city === "string" ? addr.city.trim() : "";
  const state = typeof addr.state === "string" ? addr.state.trim() : "";
  const postalCode = typeof addr.postalCode === "string" ? addr.postalCode.trim() : "";

  if (
    !customerName ||
    !EMAIL_RE.test(customerEmail) ||
    !rawPhone ||
    !line1 ||
    !city ||
    !state ||
    !postalCode
  ) {
    return {
      ok: false,
      error: "Please fill in your name, email, phone, and full delivery address.",
    };
  }

  const phoneCheck = validatePhone(rawPhone);
  if (!phoneCheck.ok) {
    return { ok: false, error: phoneCheck.error };
  }
  const customerPhone = phoneCheck.value;

  if (!Array.isArray(b.items) || b.items.length === 0) {
    return { ok: false, error: "Your cart is empty." };
  }

  if (b.items.length > 50) {
    return { ok: false, error: "Too many items in a single order." };
  }

  const aggregated = new Map<string, number>();
  for (const entry of b.items) {
    if (typeof entry !== "object" || entry === null) {
      return { ok: false, error: "Invalid item in order." };
    }
    const { variantId, qty } = entry as { variantId?: unknown; qty?: unknown };
    const cleanId = typeof variantId === "string" ? variantId.trim() : "";
    if (!cleanId) {
      return { ok: false, error: "Invalid product variant in order." };
    }
    if (
      typeof qty !== "number" ||
      !Number.isFinite(qty) ||
      !Number.isInteger(qty) ||
      qty < 1 ||
      qty > MAX_ORDER_LINE_QTY
    ) {
      return {
        ok: false,
        error: `Quantity must be a whole number between 1 and ${MAX_ORDER_LINE_QTY}.`,
      };
    }
    const totalForVariant = (aggregated.get(cleanId) ?? 0) + qty;
    if (totalForVariant > MAX_ORDER_LINE_QTY) {
      return {
        ok: false,
        error: `Maximum ${MAX_ORDER_LINE_QTY} units per product variant per order.`,
      };
    }
    aggregated.set(cleanId, totalForVariant);
  }

  return {
    ok: true,
    value: {
      customerName,
      customerEmail,
      customerPhone,
      address: { line1, line2, city, state, postalCode },
      items: Array.from(aggregated, ([variant_id, qty]) => ({ variant_id, qty })),
      saveAddress: Boolean(b.saveAddress),
    },
  };
}

export function createOrderRateLimiter(opts?: {
  emailMax?: number;
  ipMax?: number;
  windowMs?: number;
  nowFn?: () => number;
}) {
  const emailMax = opts?.emailMax ?? ORDER_RATE_LIMIT.emailMax;
  const ipMax = opts?.ipMax ?? ORDER_RATE_LIMIT.ipMax;
  const windowMs = opts?.windowMs ?? ORDER_RATE_LIMIT.windowMs;
  const nowFn = opts?.nowFn ?? Date.now;
  const buckets = new Map<string, number[]>();

  function prune(key: string, now: number): number[] {
    const cutoff = now - windowMs;
    const recent = (buckets.get(key) ?? []).filter((ts) => ts > cutoff);
    if (recent.length === 0) buckets.delete(key);
    else buckets.set(key, recent);
    return recent;
  }

  return {
    check(
      ip: string,
      email: string
    ): { allowed: boolean; retryAfterSeconds: number; reason?: string } {
      const now = nowFn();
      const ipKey = `ip:${ip || "unknown"}`;
      const emailKey = `email:${email.trim().toLowerCase()}`;

      const ipHits = prune(ipKey, now);
      if (ipHits.length >= ipMax) {
        const retryAfterSeconds = Math.max(
          1,
          Math.ceil((ipHits[0] + windowMs - now) / 1000)
        );
        return {
          allowed: false,
          retryAfterSeconds,
          reason: "Too many checkout attempts from this network. Please wait and try again.",
        };
      }

      const emailHits = prune(emailKey, now);
      if (emailHits.length >= emailMax) {
        const retryAfterSeconds = Math.max(
          1,
          Math.ceil((emailHits[0] + windowMs - now) / 1000)
        );
        return {
          allowed: false,
          retryAfterSeconds,
          reason: "Too many checkout attempts for this email. Please wait and try again.",
        };
      }

      ipHits.push(now);
      buckets.set(ipKey, ipHits);
      emailHits.push(now);
      buckets.set(emailKey, emailHits);

      return { allowed: true, retryAfterSeconds: 0 };
    },
  };
}

export const orderRateLimiter = createOrderRateLimiter();

export async function verifyTurnstileToken({
  token,
  secretKey,
  remoteIp,
  fetchFn = fetch,
}: {
  token: unknown;
  secretKey: string | undefined;
  remoteIp?: string;
  fetchFn?: typeof fetch;
}): Promise<{ ok: true } | { ok: false; status: 400 | 403; error: string }> {
  const secret = secretKey?.trim();
  if (!secret) {
    return { ok: true };
  }

  const responseToken = typeof token === "string" ? token.trim() : "";
  if (!responseToken) {
    return {
      ok: false,
      status: 400,
      error: "Please complete the verification challenge.",
    };
  }

  const form = new URLSearchParams({
    secret,
    response: responseToken,
  });
  if (remoteIp && remoteIp !== "unknown") {
    form.set("remoteip", remoteIp);
  }

  try {
    const res = await fetchFn("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });
    if (!res.ok) {
      return {
        ok: false,
        status: 403,
        error: "Bot verification failed. Please try again.",
      };
    }
    const data = (await res.json()) as { success?: unknown } | null;
    if (data?.success !== true) {
      return {
        ok: false,
        status: 403,
        error: "Bot verification failed. Please try again.",
      };
    }
    return { ok: true };
  } catch {
    return {
      ok: false,
      status: 403,
      error: "Bot verification failed. Please try again.",
    };
  }
}
