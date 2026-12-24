// GET /api/admin/participants/search?q=&occurrence_id= (or &course_run_id=
// &session_date= for a course) — name lookup for
// the door walk-in panel. Admin-gated like every /api/admin/* route: the
// service client bypasses RLS, so this check is the only thing standing
// between a query string and every participant's name and date of birth.
//
// Scoped to one occurrence on purpose. A bare name search would make staff
// eyeball age bounds and existing bookings themselves; scoping it means each
// result carries its own verdict, computed from the same isAgeEligible() the
// booking routes use.
import { NextResponse } from "next/server";
import { getCheckinAccess } from "@/lib/checkin-access";
import { searchWalkInCandidates, type WalkInTarget } from "@/lib/admin-data";

const json = (body: unknown, init: ResponseInit = {}) => NextResponse.json(body, {
  ...init, headers: { ...Object.fromEntries(new Headers(init.headers)), "Cache-Control": "no-store" },
});

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const query = (searchParams.get("q") ?? "").trim();
  const occurrenceId = searchParams.get("occurrence_id") ?? "";
  const courseRunId = searchParams.get("course_run_id") ?? "";
  const date = searchParams.get("session_date") ?? "";
  const target: WalkInTarget = courseRunId ? { courseRunId } : { occurrenceId };
  const staff = await getCheckinAccess(request, courseRunId ? { courseRunId, date } : { occurrenceId });
  // A coach grant covers one session's register, never the member directory or another
  // member's account and card: new arrivals book through the session's door QR instead.
  if (staff?.kind === "eccp-coach") return NextResponse.json({ error: "Walk-ins are added by Members staff. Ask the parent to book with the session QR." }, { status: 403, headers: { "Cache-Control": "no-store" } });
  if (!staff) return json({ error: "Not authorised" }, { status: 401 });

  // Two characters minimum — a one-character search returns most of the
  // database and is never what staff meant to type.
  if (query.length < 2 || !(courseRunId || occurrenceId)) {
    return json({ results: [] });
  }

  return json({
    results: await searchWalkInCandidates(query, target),
  });
}
