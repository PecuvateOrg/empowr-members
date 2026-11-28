// POST /api/admin/occurrences/[id]/cancel — Empowr cancels a session. The work is in
// lib/occurrence-cancel.ts (shared with the AI tools).
import { NextResponse } from "next/server";
import { getAuthedAdmin } from "@/lib/admin";
import { cancelOccurrence } from "@/lib/occurrence-cancel";
import { createServiceClient } from "@/lib/supabase/service";
import { closureExposure, CLOSURE_BOOKING_COLUMNS } from "@/lib/cancellation-closure";
import { cancelOccurrenceSchema } from "@/lib/validation";

type Params = { params: Promise<{ id: string }> };

export async function POST(request: Request, { params }: Params) {
  const admin = await getAuthedAdmin();
  if (!admin) {
    return NextResponse.json({ error: "Not authorised" }, { status: 401 });
  }
  const { id } = await params;

  const parsed = cancelOccurrenceSchema.safeParse(
    await request.json().catch(() => null)
  );
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Choose refund, credit or closure and 4 or 5 sessions this month." },
      { status: 400 }
    );
  }
  return cancelOccurrence(id, parsed.data, admin.id);
}


/** Read-only, fresh safety summary shown before the closure confirmation. */
export async function GET(_request: Request, { params }: Params) {
  if (!(await getAuthedAdmin())) return NextResponse.json({ error: "Not authorised" }, { status: 401 });
  const { id } = await params;
  const { data, error } = await createServiceClient().from("mem_bookings")
    .select(CLOSURE_BOOKING_COLUMNS).eq("occurrence_id", id)
    .in("status", ["confirmed", "pending_payment"]);
  if (error) return NextResponse.json({ error: "Could not check bookings. Please try again." }, { status: 500 });
  return NextResponse.json(closureExposure(data ?? []), { headers: { "Cache-Control": "no-store" } });
}
