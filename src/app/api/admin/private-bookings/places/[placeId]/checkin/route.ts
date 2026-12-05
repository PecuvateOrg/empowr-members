import { eccpRpcStatus } from "@/lib/eccp-rpc-status";
// POST /api/admin/private-bookings/places/[placeId]/checkin — check a covered
// attendee in, or undo an accidental check-in. { checked_in: boolean }
//
// Door staff as well as admins, like the session register. Undo clears the
// check-in only; nobody paid for a covered place here, so it is never a refund.
import { NextResponse } from "next/server";
import { getCheckinAccess } from "@/lib/checkin-access";
import { privateBookingWaivers } from "@/lib/private-booking-waivers";
import { createServiceClient } from "@/lib/supabase/service";

const json = (body: unknown, init: ResponseInit = {}) => NextResponse.json(body, {
  ...init, headers: { ...Object.fromEntries(new Headers(init.headers)), "Cache-Control": "no-store" },
});

export async function POST(
  request: Request,
  { params }: { params: Promise<{ placeId: string }> }
) {
  const { placeId } = await params;
  const staff = await getCheckinAccess(request, { placeId });
  if (!staff) {
    return json({ error: "Not authorised" }, { status: 401 });
  }
  const body = await request.json().catch(() => null);
  if (!body || typeof body.checked_in !== "boolean") {
    return json({ error: "Invalid request" }, { status: 400 });
  }

  if (staff.kind === "eccp-coach") {
    const service = createServiceClient();
    const { data: place, error: placeError } = await service.from("mem_private_booking_places")
      .select("account_id,participant:mem_participants(id,name,person_id)").eq("id", placeId).maybeSingle();
    if (placeError || !place) return json({ error: "Attendee unavailable." }, { status: 503 });
    const row = place as unknown as { account_id: string; participant: { id: string; name: string; person_id: string | null } | null };
    if (body.checked_in && (!row.participant || !(await privateBookingWaivers(service, [row])).get(row.participant.id)))
      return json({ error: "A signed waiver is required." }, { status: 409 });
    const { data, error } = await service.rpc("mem_eccp_record_checkin", {
      p_source_kind: staff.grant.source.kind, p_source_id: staff.grant.source.id, p_session_date: null,
      p_target_id: placeId, p_coach_id: staff.id, p_grant_id: staff.grant.grantId, p_checked_in: body.checked_in,
    });
    if (error) return json({ error: "Could not update check-in." }, { status: eccpRpcStatus(error, "private place") });
    return json({ place: { id: placeId, checked_in_at: body.checked_in ? data : null } });
  }

  const { data, error } = await createServiceClient()
    .from("mem_private_booking_places")
    .update(
      body.checked_in
        ? { checked_in_at: new Date().toISOString(), checked_in_by_user_id: staff.id }
        : { checked_in_at: null, checked_in_by_user_id: null }
    )
    .eq("id", placeId)
    .select("id, checked_in_at");
  if (error) {
    console.error("private check-in failed", placeId, error);
    return json({ error: "Could not update check-in." }, { status: 500 });
  }
  if (!data?.length) {
    return json({ error: "Attendee not found." }, { status: 404 });
  }
  return json({ place: data[0] });
}
