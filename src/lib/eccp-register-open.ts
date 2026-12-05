import { ECCP_ORIGIN, MEMBERS_REGISTER_ORIGIN, matchingOrigin, opaqueCode, registerGrant } from "./eccp-register-rules";

type Dependencies = { enabled: () => boolean; exchange: (code: string) => Promise<Record<string, unknown> | null> };
/** Pure request gate; an EFN exchange must atomically consume a single-use code. */
export async function openRegister(request: Request, deps: Dependencies) {
  if (!deps.enabled()) return { status: 404 as const, error: "Not found" };
  if (!matchingOrigin(request, ECCP_ORIGIN)) return { status: 403 as const, error: "Invalid request origin" };
  if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/x-www-form-urlencoded")
    return { status: 400 as const, error: "Invalid request" };
  const raw = await request.text();
  if (raw.length > 1024) return { status: 400 as const, error: "Invalid request" };
  const form = new URLSearchParams(raw);
  if (form.getAll("code").length !== 1 || [...form.keys()].some(key => key !== "code") || !opaqueCode(form.get("code")))
    return { status: 400 as const, error: "Invalid request" };
  const data = await deps.exchange(form.get("code")!);
  const grant = registerGrant(data);
  if (!grant || !opaqueCode(data?.token)) return { status: 403 as const, error: "This register link has expired or is no longer available. Open it again from My Shifts." };
  return { status: 303 as const, token: data.token, maxAge: Math.max(1, Math.floor((Date.parse(grant.expiresAt) - Date.now()) / 1000)), location: `${MEMBERS_REGISTER_ORIGIN}/coach-register` };
}
