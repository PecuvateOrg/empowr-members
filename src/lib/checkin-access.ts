import "server-only";
import { getAuthedCheckinStaff } from "@/lib/admin";
import { currentEccpRegister, grantMatchesTarget, type RegisterTarget } from "@/lib/eccp-register";
import { matchingOrigin, MEMBERS_REGISTER_ORIGIN, type RegisterGrant } from "@/lib/eccp-register-rules";

export type CheckinActor = { kind: "members-user"; id: string } | { kind: "eccp-coach"; id: string; grant: RegisterGrant };
/** This is a scoped capability, not a Members User or a broad staff allowlist entry. */
export async function getCheckinAccess(request: Request, target: RegisterTarget): Promise<CheckinActor | null> {
  const staff = await getAuthedCheckinStaff();
  if (staff) return { kind: "members-user", id: staff.id };
  if (request.method !== "GET" && !matchingOrigin(request, MEMBERS_REGISTER_ORIGIN)) return null;
  if (request.headers.get("sec-fetch-site") === "cross-site") return null;
  const grant = await currentEccpRegister();
  return grant && await grantMatchesTarget(grant, target) ? { kind: "eccp-coach", id: grant.coachId, grant } : null;
}
