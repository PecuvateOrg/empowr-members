// Database side of /feedback. It writes to the admin Inbox (mem_contact_messages).
import "server-only";
import { createServiceClient } from "@/lib/supabase/service";
import { courseRunWhen, formatOccurrence } from "@/lib/format";
import { FEEDBACK_PER_HOUR, type FeedbackKind } from "@/lib/feedback-core";

/** Where problems and ideas are emailed: the tech team's mailbox, set in the server environment.
 *  Empty means nothing is emailed; the message is still saved and marked as not emailed. */
export const feedbackEmail = () => process.env.FEEDBACK_EMAIL?.trim() ?? "";

export type FeedbackBooking = {
  id: string;
  label: string;
  occurrenceId: string | null;
  courseRunId: string | null;
};

const RECENT_DAYS = 90;

type Row = {
  id: string;
  occurrence_id: string | null;
  course_run_id: string | null;
  participant: { name: string } | null;
  occurrence: { starts_at: string; ends_at: string; offering: { title: string } | null } | null;
  course_run: {
    label: string;
    starts_on: string | null;
    ends_on: string | null;
    starts_at_local: string | null;
    ends_at_local: string | null;
    offering: { title: string } | null;
  } | null;
};

/** This account's sessions that have started in the last 90 days. The form offers these and the
 *  route accepts only these. */
export async function listFeedbackBookings(accountId: string, now: Date = new Date()): Promise<FeedbackBooking[]> {
  const { data, error } = await createServiceClient()
    .from("mem_bookings")
    .select(
      `id, occurrence_id, course_run_id,
       participant:mem_participants(name),
       occurrence:mem_occurrences(starts_at, ends_at, offering:mem_offerings(title)),
       course_run:mem_course_runs(label, starts_on, ends_on, starts_at_local, ends_at_local, offering:mem_offerings(title))`
    )
    .eq("account_id", accountId)
    .in("status", ["confirmed", "attended", "no_show"])
    .order("created_at", { ascending: false });
  if (error) throw new Error(`feedback bookings read failed: ${error.message}`);

  const nowMs = now.getTime();
  const sinceMs = nowMs - RECENT_DAYS * 24 * 60 * 60 * 1000;
  return ((data ?? []) as unknown as Row[])
    .flatMap((row) => {
      const { occurrence: o, course_run: run } = row;
      const title = o?.offering?.title ?? run?.offering?.title;
      const starts = o?.starts_at ?? run?.starts_on;
      const ends = o?.ends_at ?? run?.ends_on ?? run?.starts_on;
      if (!title || !starts || !ends) return [];
      const startMs = new Date(starts).getTime();
      if (startMs > nowMs || new Date(ends).getTime() < sinceMs) return [];
      const when = o ? formatOccurrence(o.starts_at, o.ends_at) : courseRunWhen(run!);
      const who = row.participant?.name;
      return [{
        id: row.id,
        label: `${title}, ${when}${who ? ` (${who})` : ""}`,
        occurrenceId: row.occurrence_id,
        courseRunId: row.course_run_id,
        startMs,
      }];
    })
    .sort((a, b) => b.startMs - a.startMs)
    .map(({ startMs: _startMs, ...booking }) => booking);
}

/** Returns the new Inbox id, or null when the account has sent too many in the last hour. */
export async function insertFeedback(m: {
  accountId: string;
  name: string;
  email: string;
  topic: string;
  body: string;
  kind: FeedbackKind;
  replyWanted: boolean;
  pagePath: string | null;
  device: string;
  occurrenceId: string | null;
  courseRunId: string | null;
  emailed: boolean | null;
}): Promise<string | null> {
  const { data, error } = await createServiceClient().rpc("mem_submit_feedback", {
    p_account_id: m.accountId,
    p_name: m.name,
    p_email: m.email,
    p_topic: m.topic,
    p_body: m.body,
    p_kind: m.kind,
    p_reply_wanted: m.replyWanted,
    p_page_path: m.pagePath,
    p_device: m.device,
    p_occurrence_id: m.occurrenceId,
    p_course_run_id: m.courseRunId,
    p_emailed: m.emailed,
    p_hourly_limit: FEEDBACK_PER_HOUR,
  });
  if (error) throw new Error(`feedback save failed: ${error.message}`);
  return (data as string | null) ?? null;
}

export async function markFeedbackEmailed(id: string): Promise<void> {
  const { error } = await createServiceClient().from("mem_contact_messages").update({ emailed: true }).eq("id", id);
  if (error) throw new Error(`feedback emailed flag failed: ${error.message}`);
}
