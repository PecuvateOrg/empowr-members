// Database side of /feedback. It writes to the admin Inbox (mem_contact_messages).
// Kept for 2 years: the nightly job members-purge-feedback deletes older rows.
import "server-only";
import { createServiceClient } from "@/lib/supabase/service";
import { FEEDBACK_PER_HOUR, type FeedbackKind } from "@/lib/feedback-core";

/** Where problems and ideas are emailed. */
export const FEEDBACK_EMAIL = "tech@pecuvate.com";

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
}):Promise<string | null> {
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
    // Never linked to a session: feedback is about the platform only.
    p_occurrence_id: null,
    p_course_run_id: null,
    // Set to true by markFeedbackEmailed once the email has gone.
    p_emailed: false,
    p_hourly_limit: FEEDBACK_PER_HOUR,
  });
  if (error) throw new Error(`feedback save failed: ${error.message}`);
  return (data as string | null) ?? null;
}

export async function markFeedbackEmailed(id: string): Promise<void> {
  const { error } = await createServiceClient().from("mem_contact_messages").update({ emailed: true }).eq("id", id);
  if (error) throw new Error(`feedback emailed flag failed: ${error.message}`);
}
