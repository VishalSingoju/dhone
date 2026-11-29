export type PhoneValidationResult =
  | { ok: true; value: string }
  | { ok: false; error: string };

type CountryPhoneRule = {
  dialCode: string;
  pattern: RegExp;
  error: string;
};

// Structured country-specific E.164 rules; add entries here as regional rules expand.
const COUNTRY_PHONE_RULES: readonly CountryPhoneRule[] = [
  {
    dialCode: "+91",
    pattern: /^\+91[6-9]\d{9}$/,
    error: "Enter a valid Indian mobile number (+91 followed by 10 digits starting with 6-9).",
  },
];

const GENERAL_E164_RE = /^\+[1-9]\d{6,14}$/;
const ALLOWED_RAW_CHARS_RE = /^[\d\s\-().+]+$/;

export function validatePhone(raw: unknown): PhoneValidationResult {
  if (typeof raw !== "string") {
    return { ok: false, error: "Please enter a phone number." };
  }

  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: "Please enter a phone number." };
  }

  if (!ALLOWED_RAW_CHARS_RE.test(trimmed)) {
    return { ok: false, error: "Phone number contains invalid characters." };
  }

  const plusCount = (trimmed.match(/\+/g) ?? []).length;
  if (plusCount > 1 || (plusCount === 1 && !trimmed.startsWith("+"))) {
    return { ok: false, error: "Enter a valid phone number with a single leading +." };
  }

  const compact = trimmed.replace(/[\s\-().]/g, "");

  if (compact.startsWith("+")) {
    const rule = COUNTRY_PHONE_RULES.find((r) => compact.startsWith(r.dialCode));
    if (rule) {
      return rule.pattern.test(compact)
        ? { ok: true, value: compact }
        : { ok: false, error: rule.error };
    }
    if (!GENERAL_E164_RE.test(compact)) {
      return {
        ok: false,
        error: "Enter a valid international number in E.164 format (e.g. +14155552671).",
      };
    }
    return { ok: true, value: compact };
  }

  // Local Indian formats without '+': 9876543210, 09876543210, 919876543210
  if (/^[6-9]\d{9}$/.test(compact)) {
    return { ok: true, value: `+91${compact}` };
  }
  if (/^0[6-9]\d{9}$/.test(compact)) {
    return { ok: true, value: `+91${compact.slice(1)}` };
  }
  if (/^91[6-9]\d{9}$/.test(compact)) {
    return { ok: true, value: `+${compact}` };
  }

  return {
    ok: false,
    error: "Enter a valid 10-digit Indian mobile number or international number starting with +.",
  };
}

export function normalizePhoneToE164(raw: unknown): string | null {
  const res = validatePhone(raw);
  return res.ok ? res.value : null;
}
