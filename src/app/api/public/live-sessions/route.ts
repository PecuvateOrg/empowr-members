// GET /api/public/live-sessions
//
// Live state for every active offering — next dates, places left, whether
// each can be booked now, and where to book it — for EELA's session pages and
// agent map (agent navigation Phase 2). Public and read-only: counts and
// dates only, nothing about who booked. No query params, so Netlify's CDN
// cache key (which ignores query strings) cannot mix responses.
//
// ALL OR NOTHING. Any failed read returns 503 for the whole response, never a
// partial one: a missing offering reads to EELA as "Members dropped it", and a
// null capacity reads as "unlimited" — both false claims (see
// lib/catalogue-read.ts for the outage that rule came from).
//
// "Bookable" mirrors mem_hold_bookings(), which is what actually refuses a
// sale: an occurrence while scheduled, not yet started and not full; a course
// run until its last day (runs already under way still sell) and not full.
import { NextResponse } from "next/server";
import { formatInTimeZone, fromZonedTime } from "date-fns-tz";
import { TIMEZONE } from "@/lib/business-rules";
import {
  courseRunCapacities,
  listCourseRuns,
  listOfferings,
  listUpcomingOccurrences,
  occurrenceCapacities,
  type CapacityInfo,
  type CatalogueOffering,
  type Venue,
} from "@/lib/catalogue";
import { membersUrl } from "@/lib/links";
import { listActivePlans } from "@/lib/membership";
import { listPrivateTypes } from "@/lib/private-bookings-server";

export const dynamic = "force-dynamic";

// Kidz alone has ~47 upcoming dates; nobody reading a page needs more.
const MAX_DATES = 12;

const headers = {
  "Access-Control-Allow-Origin": "*",
  // Places left change with every booking — keep it short.
  "Cache-Control": "public, max-age=60, s-maxage=60",
};

type LiveDate = {
  starts_at: string;
  ends_at: string | null;
  label: string | null; // course run label or date-specific masterclass theme
  venue: string | null;
  places_left: number | null; // null = no limit set
  bookable: boolean;
  book_url: string;
};

// Themes are entered on their own line in the public masterclass description,
// e.g. "Saturday 9 January: Backward Dips". Match the occurrence's local date
// so a later booking never inherits an earlier class's theme.
function masterclassTheme(description: string | null, startsAt: string): string | null {
  if (!description) return null;
  const dayMonth = formatInTimeZone(startsAt, TIMEZONE, "d MMMM").toLowerCase();
  const year = formatInTimeZone(startsAt, TIMEZONE, "yyyy");
  const matches: string[] = [];
  for (const line of description.split(/\r?\n/)) {
    const match = line.trim().replace(/\*\*/g, "").match(
      /^(?:(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\s+)?(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]+)(?:\s+(\d{4}))?\s*:\s*(.{1,100})$/i
    );
    if (!match) continue;
    const [, day, month, lineYear, theme] = match;
    if (Number(day) + " " + month.toLowerCase() === dayMonth && (!lineYear || lineYear === year)) {
      matches.push(theme.trim());
    }
  }
  return matches.length === 1 ? matches[0] || null : null;
}

const venueText = (v: Venue | null) =>
  v ? [v.name, v.address, v.postcode].filter(Boolean).join(", ") : null;

const placesLeft = (c: CapacityInfo | undefined) =>
  c && c.capacity !== null ? Math.max(0, c.capacity - c.booked) : null;

async function liveDates(offering: CatalogueOffering): Promise<LiveDate[]> {
  if (offering.enrolment_scope === "per_run") {
    const today = formatInTimeZone(new Date(), TIMEZONE, "yyyy-MM-dd");
    const runs = (await listCourseRuns(offering.id))
      .filter((r) => r.public_visible !== false && r.starts_on && (r.ends_on === null || r.ends_on >= today) && (offering.slug !== "beginners-foundation" || r.starts_on >= today))
      .slice(0, MAX_DATES);
    const caps = await courseRunCapacities(runs.map((r) => r.id));
    return runs.map((r) => {
      // A run holds a DATE plus a local wall-clock time; combine them in
      // London time, never UTC (BST ends 25 Oct).
      const at = (date: string, time: string | null) =>
        fromZonedTime(`${date}T${time ?? "00:00:00"}`, TIMEZONE).toISOString();
      const left = placesLeft(caps.get(r.id));
      return {
        starts_at: at(r.starts_on!, r.starts_at_local),
        ends_at: r.ends_on ? at(r.ends_on, r.ends_at_local) : null,
        label: r.label,
        venue: venueText(r.venue ?? offering.venue),
        places_left: left,
        bookable: left !== 0,
        book_url: membersUrl(`/book/run/${r.id}`),
      };
    });
  }

  const now = Date.now();
  const occurrences = (await listUpcomingOccurrences(offering.id, MAX_DATES, true)).filter(
    (o) => new Date(o.starts_at).getTime() > now
  );
  const caps = await occurrenceCapacities(occurrences.map((o) => o.id));
  return occurrences.map((o) => {
    const left = placesLeft(caps.get(o.id));
    return {
      starts_at: o.starts_at,
      ends_at: o.ends_at,
      label: offering.slug === "skate-school-masterclass"\n        ? masterclassTheme(offering.description, o.starts_at)\n        : null,
      venue: venueText(o.venue ?? offering.venue),
      places_left: left,
      bookable: left !== 0,
      book_url: membersUrl(`/book/${o.id}`),
    };
  });
}

export async function GET() {
  try {
    const [offerings, plans, privateTypes] = await Promise.all([
      listOfferings({}),
      listActivePlans(),
      listPrivateTypes(),
    ]);
    // Absent tables would read as "no private bookings" — a false claim, so
    // all-or-nothing applies here too.
    if (privateTypes === null) throw new Error("private booking tables missing");
    // Cheapest active Subscription covering the offering; null when none.
    const monthlyPence = (offeringId: string) => {
      const prices = plans
        .filter((p) => p.slots.some((s) => s.offering_id === offeringId))
        .map((p) => p.price_pence);
      return prices.length ? Math.min(...prices) : null;
    };
    const live = await Promise.all(
      offerings.map(async (o) => {
        const dates = await liveDates(o);
        return {
          slug: o.slug,
          title: o.title,
          scope: o.enrolment_scope,
          // Members owns price (owner 2026-10-29): EELA renders these, and
          // the KB is expected to follow them.
          price_pence: o.price_pence,
          walk_in_price_pence: o.walk_in_price_pence,
          early_bird_price_pence: o.early_bird_price_pence,
          monthly_price_pence: monthlyPence(o.id),
          age_min: o.age_min,
          age_max: o.age_max,
          bookable: dates.some((d) => d.bookable),
          session_url: membersUrl(`/sessions/${o.slug}`),
          dates,
        };
      })
    );
    return NextResponse.json(
      {
        generated_at: new Date().toISOString(),
        timezone: TIMEZONE,
        offerings: live,
        // Private bookings (owner 2026-10-29: Members owns these prices too).
        // Inactive types are listed with active=false; custom has no price.
        private_bookings: privateTypes.map((t) => ({
          kind: t.kind,
          title: t.title,
          active: t.active,
          price_pence: t.unit_price_pence,
          hire_price_pence: t.hire_price_pence,
          min_places: t.min_places,
          max_places: t.max_places,
        })),
      },
      { headers }
    );
  } catch (err) {
    console.error("[live-sessions]", err);
    return NextResponse.json({ error: "Live sessions are unavailable right now" }, { status: 503, headers });
  }
}
