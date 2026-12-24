import "server-only";
import { cookies } from "next/headers";
import { createServiceClient } from "@/lib/supabase/service";
import { foundationSessionDates } from "@/lib/course-attendance";
import { ECCP_REGISTER_COOKIE, opaqueCode, registerAccessEnabled, registerGrant, type RegisterGrant } from "@/lib/eccp-register-rules";

// Dedicated service credential, never a general EFN staff key or browser value.
const EFN_REGISTERS = "https://efn-dashboard.empowrcic.org/api/members/v1/register-grants";
export async function callRegisterBackend(action: "exchange" | "validate" | "revoke", token: string): Promise<Record<string, unknown> | null> {
  const secret = process.env.MEMBERS_EFN_REGISTER_SECRET;
  if (!registerAccessEnabled() || !secret || secret.length < 32 || !opaqueCode(token)) return null;
  try {
    const response = await fetch(`${EFN_REGISTERS}/${action}`, { method: "POST", cache: "no-store", redirect: "error",
      headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
      body: JSON.stringify(action === "exchange" ? { code: token, audience: "members-register" } : { token, audience: "members-register" }),
      signal: AbortSignal.timeout(10000) });
    if (!response.ok) return null;
    const data: unknown = await response.json();
    return data && typeof data === "object" && !Array.isArray(data) ? data as Record<string, unknown> : null;
  } catch { return null; }
}

/** Every page and mutation revalidates the live EFN assignment; no authorization cache. */
export async function currentEccpRegister(): Promise<RegisterGrant | null> {
  if (!registerAccessEnabled()) return null;
  const token = (await cookies()).get(ECCP_REGISTER_COOKIE)?.value;
  if (!token) return null;
  const data = await callRegisterBackend("validate", token);
  const grant = registerGrant(data);
  return grant && await activeRegisterSource(grant) ? grant : null;
}

/** Check Members' authoritative source too; a stale EFN assignment cannot reopen a cancellation. */
export async function activeRegisterSource(grant: RegisterGrant): Promise<boolean> {
  const db = createServiceClient(), source = grant.source;
  if (source.kind === "occurrence") {
    const { data, error } = await db.from("mem_occurrences").select("status").eq("id", source.id).maybeSingle();
    return !error && data?.status === "scheduled";
  }
  if (source.kind === "private-booking") {
    const { data, error } = await db.from("mem_private_bookings").select("status,kind").eq("id", source.id).maybeSingle();
    return !error && data?.status === "confirmed" && ["birthday", "coaching_one", "coaching_group"].includes(data.kind);
  }
  const { data, error } = await db.from("mem_course_runs").select("starts_on,ends_on").eq("id", source.id).maybeSingle();
  return !error && !!data && foundationSessionDates(data).includes(source.date);
}

export type RegisterTarget = { occurrenceId: string } | { privateBookingId: string } | { placeId: string } | { bookingId: string; date?: string } | { courseRunId: string; date: string };
export async function grantMatchesTarget(grant: RegisterGrant, target: RegisterTarget): Promise<boolean> {
  const source = grant.source;
  if ("occurrenceId" in target) return source.kind === "occurrence" && source.id === target.occurrenceId;
  if ("courseRunId" in target) return source.kind === "course-run" && source.id === target.courseRunId && source.date === target.date;
  if ("privateBookingId" in target) return source.kind === "private-booking" && source.id === target.privateBookingId;
  const db = createServiceClient();
  if ("placeId" in target) {
    if (source.kind !== "private-booking") return false;
    const { data, error } = await db.from("mem_private_booking_places").select("private_booking_id").eq("id", target.placeId).maybeSingle();
    return !error && data?.private_booking_id === source.id;
  }
  const { data, error } = await db.from("mem_bookings").select("occurrence_id,course_run_id").eq("id", target.bookingId).maybeSingle();
  return !error && !!data && (source.kind === "occurrence" ? data.occurrence_id === source.id && !target.date
    : source.kind === "course-run" && data.course_run_id === source.id && source.date === target.date);
}
