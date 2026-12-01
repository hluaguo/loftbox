export type ObjectValue = Record<string, unknown>;

export function object(value: unknown): ObjectValue {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as ObjectValue : {};
}

export function objects(value: unknown): ObjectValue[] {
  return Array.isArray(value) ? value.map(object) : [];
}

export function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function number(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function requiredText(value: unknown, field: string): string {
  const found = text(value);
  if (!found) throw new Error(`Codex did not return ${field}.`);
  return found;
}

export function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "Codex could not complete the request.";
}

export function expiry(seconds: unknown): string | undefined {
  const value = number(seconds);
  if (value === undefined || value <= 0 || value > 8.64e12) return undefined;
  return new Date(value * 1000).toISOString();
}
