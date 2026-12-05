import { eccpRpcStatus } from "@/lib/eccp-rpc-status";
// POST /api/admin/bookings/[id]/checkin — staff marks a booking attended
// after visually confirming it on the /checkin/[id] lookup page
// (reached by scanning the ticket QR). Deliberately a separate, explicit
// mutation from the lookup itself — a GET must never check someone in
// (bots/link-previews/back-button reloads), and staff need the visual
// confirm step anyway for safeguarding.
//
// Optimistic claim (.eq("status","confirmed")) makes a second scan/tap
// a no-op rather than an error — the caller just sees rowFlipped: false
// and can render "Already checked in".
//
// course_run bookings are refused here too, not just hidden client-side:
// the schema has no per-week attendance concept, so marking one week
// attended would make the whole run look done. See BookingForCheckin.
import { NextResponse } from "next/server";
import { getCheckinAccess } from "@/lib/checkin-access";
import { getBookingForCheckin } from "@/lib/admin-data";
import { createServiceClient } from "@/lib/supabase/service";

type Params = { params: Promise<{ id: string }> };

const json = (body: unknown, init: ResponseInit = {}) => NextResponse.json(body, {
  ...init, headers: { ...Object.fromEntries(new Headers(init.headers)), "Cache-Control": "no-store" },
});

export async function POST(request: Request, { params }: Params) {
  const { id } = await params;
  const staff = await getCheckinAccess(request, { bookingId: id });
  if (!staff) {
    return json({ error: "Not authorised" }, { status: 401 });
  }

  try {
    const booking = await getBookingForCheckin(id);
    if (!booking) return json({ error: "Booking not found." }, { status: 404 });
    if (!booking.waiverSigned) return json({ error: "A signed waiver is required." }, { status: 409 });

    const service = createServiceClient();
    if (staff.kind === "eccp-coach") {
      const { data, error } = await service.rpc("mem_eccp_record_checkin", {
        p_source_kind: staff.grant.source.kind, p_source_id: staff.grant.source.id, p_session_date: null,
        p_target_id: id, p_coach_id: staff.id, p_grant_id: staff.grant.grantId, p_checked_in: true,
      });
      if (error) return json({ error: "Could not check in this booking." }, { status: eccpRpcStatus(error, "booking") });
      return json({ ok: true, rowFlipped: Boolean(data) });
    }
    const { data, error } = await service
      .from("mem_bookings")
      .update({ status: "attended" })
      .eq("id", id)
      .eq("status", "confirmed")
      .not("occurrence_id", "is", null)
      .select("id")
      .maybeSingle();

    if (error) {
      console.error("checkin: update failed", id, error);
      return json(
        { error: "Could not check in this booking — please try again." },
        { status: 500 }
      );
    }

    return json({ ok: true, rowFlipped: Boolean(data) });
  } catch (error) {
    console.error("checkin: lookup failed", error);
    return json({ error: "Could not load this booking — please try again." }, { status: 500 });
  }
}
