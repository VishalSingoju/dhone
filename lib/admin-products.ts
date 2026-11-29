export const PG_INT4_MAX = 2147483647;

export function parsePositiveRupeesToPaise(raw: unknown): number | null {
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw <= 0) return null;
    const paise = Math.round(raw * 100);
    return isValidPricePaise(paise) ? paise : null;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const num = Number(trimmed);
    if (!Number.isFinite(num) || num <= 0) return null;
    const paise = Math.round(num * 100);
    return isValidPricePaise(paise) ? paise : null;
  }
  return null;
}

export function parseNonNegInt(raw: unknown): number | null {
  if (typeof raw === "number") {
    return isValidNonNegInt(raw) ? raw : null;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const num = Number(trimmed);
    return isValidNonNegInt(num) ? num : null;
  }
  return null;
}

export function isValidPricePaise(v: unknown): v is number {
  return (
    typeof v === "number" &&
    Number.isFinite(v) &&
    Number.isInteger(v) &&
    v > 0 &&
    v <= PG_INT4_MAX
  );
}

export function isValidNonNegInt(v: unknown): v is number {
  return (
    typeof v === "number" &&
    Number.isFinite(v) &&
    Number.isInteger(v) &&
    v >= 0 &&
    v <= PG_INT4_MAX
  );
}
