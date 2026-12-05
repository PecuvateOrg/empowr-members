import { NextResponse } from "next/server";
import { getCheckinAccess } from "@/lib/checkin-access";
import { getBookingForCheckin } from "@/lib/admin-data";
import { createServiceClient } from "@/lib/supabase/service";

const json = (body: unknown, init: ResponseInit = {}) => NextResponse.json(body, {
  ...init, headers: { ...Object.fromEntries(new Headers(init.headers)), "Cache-Control": "no-store" },
});

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const body: unknown = await request.json().catch(() => null);
  const date =
    body && typeof body === "object" && "session_date" in body
      ? body.session_date
      : null;
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date))
    return json(
      { error: "Choose a course session date." },
      { status: 400 },
    );
  const staff = await getCheckinAccess(request, { bookingId: id, date });
  if (!staff) return json({ error: "Not authorised" }, { status: 401 });
  const parsedDate = new Date(`${date}T12:00:00Z`);
  if (
    !Number.isFinite(parsedDate.getTime()) ||
    parsedDate.toISOString().slice(0, 10) !== date
  )
    return json(
      { error: "Choose a valid course session date." },
      { status: 400 },
    );
  let booking: Awaited<ReturnType<typeof getBookingForCheckin>>;
  try {
    booking = await getBookingForCheckin(id);
  } catch (error) {
    console.error("course check-in lookup failed", id, error);
    return json(
      { error: "Could not load this booking — please try again." },
      { status: 500 },
    );
  }
  if (!booking?.isCourseRun || !booking.waiverSigned)
    return json(
      { error: "A course booking with a signed waiver is required." },
      { status: 409 },
    );
  const { data, error } = staff.kind === "eccp-coach"
    ? await createServiceClient().rpc("mem_eccp_record_checkin", {
      p_source_kind: staff.grant.source.kind, p_source_id: staff.grant.source.id, p_session_date: date,
      p_target_id: id, p_coach_id: staff.id, p_grant_id: staff.grant.grantId, p_checked_in: true,
    })
    : await createServiceClient().rpc("mem_check_in_course_booking", { p_booking_id: id, p_session_date: date, p_checked_in_by: staff.id });
  if (error) {
    const invalid = ["mem_course_checkin_invalid", "mem_eccp_target_mismatch", "mem_eccp_source_unavailable", "mem_eccp_invalid"]
      .some((code) => error.message.includes(code));
    console.error("course check-in failed", id, error.code);
    return json(
      {
        error: invalid
          ? "This booking cannot be checked in for that date."
          : "Could not save check-in. Please try again.",
      },
      { status: invalid ? 409 : 500 },
    );
  }
  return json({
    ok: true,
    rowFlipped: Boolean(data),
    alreadyAttended: !data,
  });
}
