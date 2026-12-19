import type {
  CatalogueCourseRun,
  CatalogueOccurrence,
  CatalogueOffering,
  OfferingType,
  Venue,
} from "@/lib/catalogue";
import { districts, placeFor } from "@/lib/venue-place";

// schema.org Event markup for one session page's upcoming dates, so search
// engines and AI answers can read what is on, when, where and for how much
// (Agent Readiness Standard U2). Built only from the same rows the page
// renders: nothing here is typed by hand. Places left are left out on
// purpose, because a count up to five minutes old would be a false claim.

const SCHEMA_TYPE: Record<OfferingType, string> = {
  drop_in: "SportsEvent",
  lesson: "EducationEvent",
  course: "EducationEvent",
  camp: "Event",
  event: "Event",
};

const MAX_EVENTS = 6;

export async function SessionJsonLd({
  offering,
  occurrences,
  courseRuns,
  url,
}: {
  offering: CatalogueOffering;
  occurrences: CatalogueOccurrence[];
  courseRuns: CatalogueCourseRun[];
  url: string;
}) {
  const now = Date.now();
  const base = {
    "@type": SCHEMA_TYPE[offering.type],
    url,
    eventStatus: "https://schema.org/EventScheduled",
    eventAttendanceMode: "https://schema.org/OfflineEventAttendanceMode",
    organizer: { "@type": "Organization", name: "Empowr CIC", url: "https://empowrcic.org" },
  };
  const offer = (pence: number) => ({
    "@type": "Offer",
    price: (pence / 100).toFixed(2),
    priceCurrency: "GBP",
    url,
  });

  const today = new Date(now).toISOString().slice(0, 10);
  const runs = courseRuns.filter((run) => run.starts_on && run.starts_on >= today).slice(0, MAX_EVENTS);
  const dates = occurrences.filter((o) => Date.parse(o.starts_at) > now).slice(0, MAX_EVENTS);
  const venues: (Venue | null)[] =
    offering.enrolment_scope === "per_run"
      ? runs.map((r) => r.venue ?? offering.venue)
      : dates.map((o) => o.venue ?? offering.venue);
  const area = await districts(venues.map((v) => v?.postcode ?? null));
  const place = (venue: Venue | null) => (venue ? placeFor(venue, area) : undefined);

  const events =
    offering.enrolment_scope === "per_run"
      ? runs
          .map((run) => ({
            ...base,
            name: `${offering.title} — ${run.label}`,
            startDate: run.starts_at_local ? `${run.starts_on}T${run.starts_at_local.slice(0, 5)}` : run.starts_on,
            ...(run.ends_on ? { endDate: run.ends_on } : {}),
            location: place(run.venue ?? offering.venue),
            offers: offer(run.price_pence ?? offering.price_pence),
          }))
      : dates
          .map((o) => ({
            ...base,
            name: offering.title,
            startDate: o.starts_at,
            endDate: o.ends_at,
            location: place(o.venue ?? offering.venue),
            offers: offer(offering.price_pence),
          }));

  // An Event without a location is invalid markup; leave those out.
  const valid = events.filter((e) => e.location);
  if (valid.length === 0) return null;
  return (
    <script
      type="application/ld+json"
      // "<" is escaped so no value can close the script tag.
      dangerouslySetInnerHTML={{
        __html: JSON.stringify({ "@context": "https://schema.org", "@graph": valid }).replace(/</g, "\\u003c"),
      }}
    />
  );
}
