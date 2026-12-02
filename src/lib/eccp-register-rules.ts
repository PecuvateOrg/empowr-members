// Source keys are the identifiers emitted by the existing Members schedule feed.
export const ECCP_REGISTER_COOKIE = "__Host-members_eccp_register";
export const ECCP_ORIGIN = "https://eccp.empowrcic.org";
export const MEMBERS_REGISTER_ORIGIN = "https://members.empowrcic.org";
export const registerAccessEnabled = (env: Record<string, string | undefined> = process.env) => env.MEMBERS_ECCP_REGISTERS_ENABLED === "true";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const opaqueCode = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{43,512}$/.test(v);
export type RegisterSource = { kind: "occurrence"; id: string } | { kind: "private-booking"; id: string } | { kind: "course-run"; id: string; date: string };
export type RegisterGrant = { grantId: string; coachId: string; sourceKey: string; expiresAt: string; source: RegisterSource };
export function registerSource(key: unknown): RegisterSource | null {
  if (typeof key !== "string") return null;
  const [kind, id, date, extra] = key.split(":");
  if (!uuid.test(id ?? "") || extra !== undefined) return null;
  if ((kind === "occurrence" || kind === "private-booking") && date === undefined) return { kind, id };
  if (kind !== "course-run" || !/^\d{4}-\d{2}-\d{2}$/.test(date ?? "")) return null;
  const day = new Date(date + "T12:00:00Z");
  return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === date ? { kind, id, date } : null;
}
export function registerGrant(value: unknown, now = Date.now()): RegisterGrant | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const source = registerSource(v.sourceKey);
  if (v.schemaVersion !== 1 || typeof v.grantId !== "string" || !uuid.test(v.grantId)
    || typeof v.coachId !== "string" || !uuid.test(v.coachId) || !source || typeof v.expiresAt !== "string"
    || !(Date.parse(v.expiresAt) > now) || Date.parse(v.expiresAt) > now + 12 * 60 * 60 * 1000) return null;
  return { grantId: v.grantId, coachId: v.coachId, sourceKey: v.sourceKey as string, expiresAt: v.expiresAt, source };
}
export const matchingOrigin = (request: Request, expected: string) => request.headers.get("origin") === expected;
