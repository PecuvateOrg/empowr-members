// Database side of the satisfaction check-in. The rules are in lib/checkin-rules.ts.
// mem_checkin_responses is service-role only (ops/sql/members-feedback-checkin.sql).
import "server-only";
import { createServiceClient } from "@/lib/supabase/service";
import { isAdminEmail } from "@/lib/admin";
import { hasStaffDomain, shouldAsk } from "@/lib/checkin-rules";
import type { AuthedAccount } from "@/lib/auth";

/** Throws on a failed read: "could not check" must never turn into "ask them". */
export async function canAskCheckin({ user, account }: AuthedAccount, now: Date = new Date()): Promise<boolean> {
  const email = user.email;
  // No email means we cannot tell whether this is staff, so do not ask.
  if (!email || isAdminEmail(email) || hasStaffDomain(email)) return false;

  const service = createServiceClient();
  const [history, bookings] = await Promise.all([
    service
      .from("mem_checkin_responses")
      .select("outcome, created_at")
      .eq("account_id", account.id)
      .order("created_at", { ascending: false })
      .limit(20),
    service
      .from("mem_bookings")
      .select("id", { count: "exact", head: true })
      .eq("account_id", account.id)
      .in("status", ["confirmed", "attended"]),
  ]);
  if (history.error) throw new Error(`check-in history read failed: ${history.error.message}`);
  if (bookings.error) throw new Error(`check-in bookings read failed: ${bookings.error.message}`);
  const rows = (history.data ?? []) as { outcome: "answered" | "closed"; created_at: string }[];

  return shouldAsk({
    now,
    accountCreatedAt: account.created_at,
    hasQualifyingBooking: (bookings.count ?? 0) > 0,
    isStaff: false,
    lastAnsweredAt: rows.find((r) => r.outcome === "answered")?.created_at ?? null,
    lastClosedAt: rows.find((r) => r.outcome === "closed")?.created_at ?? null,
  });
}

export async function recordCheckin(
  accountId: string,
  response: { outcome: "answered"; score: number; comment: string | null } | { outcome: "closed" }
): Promise<void> {
  const { error } = await createServiceClient()
    .from("mem_checkin_responses")
    .insert({ account_id: accountId, ...response });
  // 23505: already recorded today (a double submit).
  if (error && error.code !== "23505") throw new Error(`check-in save failed: ${error.message}`);
}

export type CheckinSummary = {
  count: number;
  average: number | null;
  faces: { score: number; count: number }[];
  months: { month: string; count: number; average: number }[];
  comments: { score: number; comment: string; created_at: string }[];
};

/** Null on failure, never zeroes (see getMemberStats). */
export async function getCheckinSummary(): Promise<CheckinSummary | null> {
  const adminEmails = (process.env.ADMIN_EMAILS ?? "").split(",").map((e) => e.trim()).filter(Boolean);
  const { data, error } = await createServiceClient().rpc("mem_checkin_summary", { p_admin_emails: adminEmails });
  if (error || !data) {
    console.error("check-in summary failed", error);
    return null;
  }
  return data as CheckinSummary;
}
