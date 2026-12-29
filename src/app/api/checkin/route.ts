// The satisfaction check-in card. GET says whether to show it; POST records an answer or a close.
// Who is asked is decided here, on the server, both times.
import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuthedAccount } from "@/lib/auth";
import { canAskCheckin, recordCheckin } from "@/lib/checkin";
import { CHECKIN_COMMENT_MAX } from "@/lib/checkin-rules";

const schema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("answer"),
    score: z.number().int().min(1).max(5),
    comment: z.string().trim().max(CHECKIN_COMMENT_MAX).optional(),
  }),
  z.object({ action: z.literal("close") }),
]);

export async function GET() {
  const authed = await getAuthedAccount();
  if (!authed) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  try {
    return NextResponse.json({ ask: await canAskCheckin(authed) });
  } catch (err) {
    console.error("check-in eligibility failed", authed.account.id, err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "Could not check" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const authed = await getAuthedAccount();
  if (!authed) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  const v = parsed.data;
  try {
    if (!(await canAskCheckin(authed))) {
      return NextResponse.json({ error: "There is nothing to answer just now." }, { status: 409 });
    }
    await recordCheckin(
      authed.account.id,
      v.action === "close" ? { outcome: "closed" } : { outcome: "answered", score: v.score, comment: v.comment || null }
    );
  } catch (err) {
    console.error("check-in save failed", authed.account.id, err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "We couldn't save that. Please try again." }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}
