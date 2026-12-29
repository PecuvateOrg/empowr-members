// POST /api/feedback: a signed-in member reports a problem, shares an idea or comments on a session.
// Name, email and account come from the session, never from the form. The Inbox row is saved first;
// the email and the staff alert follow, and neither can lose it.
import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuthedAccount } from "@/lib/auth";
import { alertStaff } from "@/lib/contact-inbox";
import {
  feedbackEmail,
  insertFeedback,
  listFeedbackBookings,
  markFeedbackEmailed,
  type FeedbackBooking,
} from "@/lib/feedback";
import {
  cleanPagePath,
  describeDevice,
  FEEDBACK_KINDS,
  FEEDBACK_MAX,
  FEEDBACK_SUBJECT_PREFIX,
  KIND_LABEL,
} from "@/lib/feedback-core";
import { detailRow, emailLayout, esc, sendEmail } from "@/lib/email";

const schema = z.object({
  kind: z.enum(FEEDBACK_KINDS),
  message: z.string().trim().min(1).max(FEEDBACK_MAX),
  replyWanted: z.boolean(),
  from: z.string().max(2000).nullable().optional(),
  bookingId: z.string().uuid().nullable().optional(),
});

export async function POST(request: Request) {
  const authed = await getAuthedAccount();
  if (!authed) return NextResponse.json({ error: "Please sign in to send this." }, { status: 401 });
  const email = authed.user.email;
  if (!email) return NextResponse.json({ error: "Your account has no email address. Please use Contact us." }, { status: 409 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Please tell us a little more, then send again." }, { status: 400 });
  const v = parsed.data;

  const name = authed.account.name.trim().slice(0, 200) || "Member";
  const topic = KIND_LABEL[v.kind];
  const pagePath = cleanPagePath(v.from);
  const device = describeDevice(request.headers.get("user-agent"));
  const emailStaff = v.kind !== "session";

  let id: string | null;
  let body = v.message;
  try {
    let booking: FeedbackBooking | undefined;
    if (v.kind === "session") {
      if (!v.bookingId) return NextResponse.json({ error: "Please choose a session." }, { status: 400 });
      booking = (await listFeedbackBookings(authed.account.id)).find((b) => b.id === v.bookingId);
      if (!booking) return NextResponse.json({ error: "That session isn't one of your recent bookings." }, { status: 403 });
      body = `Session: ${booking.label}\n\n${v.message}`;
    }
    id = await insertFeedback({
      accountId: authed.account.id,
      name,
      email,
      topic,
      body,
      kind: v.kind,
      replyWanted: v.replyWanted,
      pagePath,
      device,
      occurrenceId: booking?.occurrenceId ?? null,
      courseRunId: booking?.courseRunId ?? null,
      emailed: emailStaff ? false : null,
    });
  } catch (err) {
    console.error("feedback save failed", authed.account.id, err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "Your message could not be sent. Please try again." }, { status: 500 });
  }
  if (!id) {
    return NextResponse.json({ error: "You've sent several messages just now. Please try again in an hour." }, { status: 429 });
  }

  const to = feedbackEmail();
  if (emailStaff && !to) console.error("feedback not emailed: FEEDBACK_EMAIL is not set", id);
  if (emailStaff && to) {
    try {
      const sent = await sendEmail({
        to,
        replyTo: email,
        subject: `${FEEDBACK_SUBJECT_PREFIX} ${topic} from ${name}`.replace(/\s+/g, " "),
        html: emailLayout(
          `<p style="white-space:pre-wrap;">${esc(body)}</p>
<table role="presentation" width="100%">
${detailRow("From", esc(`${name} (${email})`))}
${detailRow("Reply wanted", v.replyWanted ? "Yes" : "No")}
${detailRow("Page", esc(pagePath ?? "Not known"))}
${detailRow("Phone or browser", esc(device))}
</table>`,
          { preheader: `${topic} from a member`, heading: topic }
        ),
      });
      if (sent) await markFeedbackEmailed(id);
    } catch (err) {
      console.error("feedback email failed", id, err instanceof Error ? err.message : err);
    }
  }

  // alertStaff never throws.
  if (v.kind === "problem" || v.replyWanted) await alertStaff({ id, name, topic, body });

  return NextResponse.json({ ok: true });
}
