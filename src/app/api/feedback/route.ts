// POST /api/feedback: a signed-in member reports a problem with the platform or shares an idea for it.
// Name, email and account come from the session, never from the form. The Inbox row is saved first;
// the email and the staff alert follow, and neither can lose it.
import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuthedAccount } from "@/lib/auth";
import { alertStaff } from "@/lib/contact-inbox";
import { FEEDBACK_EMAIL, insertFeedback, markFeedbackEmailed } from "@/lib/feedback";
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

  let id: string | null;
  try {
    id = await insertFeedback({
      accountId: authed.account.id,
      name,
      email,
      topic,
      body: v.message,
      kind: v.kind,
      replyWanted: v.replyWanted,
      pagePath,
      device,
    });
  } catch (err) {
    console.error("feedback save failed", authed.account.id, err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "Your message could not be sent. Please try again." }, { status: 500 });
  }
  if (!id) {
    return NextResponse.json({ error: "You've sent several messages just now. Please try again in an hour." }, { status: 429 });
  }

  try {
    const sent = await sendEmail({
      to: FEEDBACK_EMAIL,
      replyTo: email,
      subject: `${FEEDBACK_SUBJECT_PREFIX} ${topic} from ${name}`.replace(/\s+/g, " "),
      html: emailLayout(
        `<p style="white-space:pre-wrap;">${esc(v.message)}</p>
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

  // alertStaff never throws.
  if (v.kind === "problem" || v.replyWanted) await alertStaff({ id, name, topic, body: v.message });

  return NextResponse.json({ ok: true });
}
