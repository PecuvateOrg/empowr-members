"use client";

// Client-side catalogue filtering.
//
// Filtering used to be server-side off searchParams, which meant every
// chip tap was a full server navigation with no visual feedback — the
// route reads searchParams, so it could never be prefetched or cached
// and the UI sat completely still for the round trip. The active set is
// single-digit rows, so filtering it in the browser is instant and lets
// /sessions render as a static page.
//
// The URL is still the shareable source of truth, updated through the
// native History API rather than router.push so it does NOT trigger a
// navigation — Next keeps usePathname/useSearchParams in sync with
// history.replaceState.

import { useEffect, useMemo, useState } from "react";
import type { CatalogueListingOffering } from "@/lib/catalogue";
import {
  OFFERING_TYPES,
  TYPE_LABELS,
  type OfferingType,
} from "@/lib/offering-types";
import { filterOfferings, parseAge } from "@/lib/catalogue-filters";
import { CatalogueCard, OfferingCard } from "@/components/catalogue/OfferingCard";

const PRIVATE_BOOKINGS = "private";
const PRIVATE_BOOKING_CARDS = [
  { href: "/private-bookings?type=one", title: "Private 1-to-1 Coaching" },
  { href: "/private-bookings?type=group", title: "Private Group Booking" },
  { href: "/private-bookings?type=party", title: "Private Birthday Party Booking" },
];

type CatalogueFilter = OfferingType | typeof PRIVATE_BOOKINGS;

function isCatalogueFilter(value: string | null): value is CatalogueFilter {
  return (
    value === PRIVATE_BOOKINGS ||
    (value !== null && (OFFERING_TYPES as readonly string[]).includes(value))
  );
}

function buildUrl(type: CatalogueFilter | undefined, age: string) {
  const params = new URLSearchParams();
  if (type) params.set("type", type);
  if (age && type !== PRIVATE_BOOKINGS) params.set("age", age);
  const qs = params.toString();
  return qs ? `/sessions?${qs}` : "/sessions";
}

export function SessionsCatalogue({
  offerings,
}: {
  offerings: CatalogueListingOffering[];
}) {
  // Deliberately NOT useSearchParams(): calling it during render is a
  // dynamic API, so Next skips prerendering this subtree and emits the
  // Suspense fallback as the page's static HTML. That shipped once — the
  // public catalogue's HTML was a loading skeleton, with the offerings
  // present only in the RSC payload, so a cold load flashed a skeleton
  // and crawlers saw no sessions at all.
  //
  // Starting from the unfiltered state means the full catalogue
  // prerenders, and the URL is read after mount instead. The only cost
  // is that a deep link like ?type=lesson paints the whole list for one
  // frame before narrowing it.
  const [type, setType] = useState<CatalogueFilter | undefined>(undefined);
  const [ageInput, setAgeInput] = useState("");

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const rawType = params.get("type");
    if (isCatalogueFilter(rawType)) setType(rawType);
    const rawAge = params.get("age");
    if (rawAge) setAgeInput(rawAge);
  }, []);

  const age = parseAge(ageInput);

  const visible = useMemo(
    () => type === PRIVATE_BOOKINGS ? [] : filterOfferings(offerings, { type, age }),
    [offerings, type, age]
  );

  const showPrivate = type === undefined || type === PRIVATE_BOOKINGS;
  const resultCount = visible.length + (showPrivate ? PRIVATE_BOOKING_CARDS.length : 0);

  function syncUrl(nextType: CatalogueFilter | undefined, nextAge: string) {
    window.history.replaceState(null, "", buildUrl(nextType, nextAge));
  }

  function chooseType(next: CatalogueFilter | undefined) {
    setType(next);
    syncUrl(next, ageInput);
  }

  function changeAge(next: string) {
    setAgeInput(next);
    syncUrl(type, next);
  }

  // Two different questions, deliberately not one flag.
  //
  // `ageActive` gates the Clear button, which belongs to the age field and
  // nothing else: the type chips already carry their own reset in the "All"
  // chip, so having Clear light up on a chip tap gave the type filter a
  // second, redundant reset — and one that would also have silently
  // discarded a typed age. Clear now appears only when there is an age to
  // clear, and clears only that.
  //
  // `filtersActive` still asks the broader question, because the empty
  // state has to distinguish "your filters excluded everything" from
  // "there is genuinely nothing on".
  const ageActive = ageInput !== "";
  const filtersActive = type !== undefined || ageActive;
  const noAgeMatches = type === undefined && age !== undefined && visible.length === 0;

  return (
    <>
      <div className="mt-6 flex flex-wrap items-center gap-2">
        <FilterChip
          label="All"
          active={!type}
          onClick={() => chooseType(undefined)}
        />
        {OFFERING_TYPES.map((value) => (
          <FilterChip
            key={value}
            label={TYPE_LABELS[value]}
            active={type === value}
            onClick={() => chooseType(value)}
          />
        ))}

        <FilterChip
          label="Private Bookings"
          active={type === PRIVATE_BOOKINGS}
          onClick={() => chooseType(PRIVATE_BOOKINGS)}
        />

        <div className={type === PRIVATE_BOOKINGS ? "hidden" : "flex w-full items-center gap-2 sm:ml-auto sm:w-auto"}>
          <label htmlFor="age-filter" className="text-sm font-bold text-mid">
            Age
          </label>
          <input
            id="age-filter"
            name="age"
            type="number"
            inputMode="numeric"
            min={0}
            max={120}
            value={ageInput}
            onChange={(event) => changeAge(event.target.value)}
            placeholder="any"
            aria-describedby={type === undefined && ageActive && !noAgeMatches ? "session-age-help" : undefined}
            className="w-20 rounded-full border border-line bg-card px-3 py-2.5 text-sm font-semibold text-black focus:border-blue focus:outline-none focus:ring-2 focus:ring-blue-soft"
          />
          {/* Always in the DOM, hidden rather than removed when there is
              nothing to clear. Mounting it on the first use changed the
              width of this group, which on a narrow viewport re-wrapped the
              whole filter row and pushed the grid down. `invisible` keeps
              the space reserved; disabled + aria-hidden + tabIndex -1 keep
              it out of the tab order and off the accessibility tree while it
              is inert. */}
          <button
            type="button"
            onClick={() => changeAge("")}
            disabled={!ageActive}
            aria-hidden={!ageActive}
            aria-label="Clear age filter"
            tabIndex={ageActive ? undefined : -1}
            // focus-visible, not focus: on an input the two coincide, but on a
            // button `focus:` also fires on a mouse click, so every tap of
            // Clear would leave a ring behind it.
            //
            // ring-blue, NOT the ring-blue-soft the inputs above use. That
            // token is rgba(74,112,194,0.1) — 10% alpha — and it works there
            // only because it is paired with `focus:border-blue`: the BORDER
            // going solid blue is the signal, the soft ring only a halo round
            // it. This button has no border, so borrowing just the halo gives
            // a 2px ring at 10% opacity — fainter than the browser default it
            // replaces. That would have made focus WORSE while looking like a
            // fix, which is the whole reason this was measured and not eyeballed.
            className={`rounded-full px-3 py-2.5 text-sm font-bold text-mid transition-colors hover:text-blue focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue ${
              ageActive ? "" : "invisible"
            }`}
          >
            Clear
          </button>
        </div>
      </div>

      {type === undefined && ageActive && !noAgeMatches && (
        <p id="session-age-help" className="mt-2 text-sm text-mid">
          Age filters scheduled sessions. Private bookings are also shown.
        </p>
      )}

      {/* Announce result changes: filtering no longer reloads the page, so
          a screen reader would otherwise get no signal that the list moved. */}
      <p role="status" className={noAgeMatches ? "mt-8 text-sm font-semibold text-mid" : "sr-only"}>
        {noAgeMatches
          ? "No scheduled sessions match that age. You can still browse private bookings."
          : `${resultCount} result${resultCount === 1 ? "" : "s"} shown`}
      </p>

      {resultCount === 0 ? (
        <p className="mt-8 rounded-2xl bg-card p-8 text-center font-semibold text-mid shadow-sm">
          {filtersActive
            ? "No sessions match those filters — try widening them."
            : "Our session timetable is being finalised — check back soon."}
        </p>
      ) : (
        <div className={`grid gap-5 sm:grid-cols-2 ${noAgeMatches ? "mt-4" : "mt-8"}`}>
          {visible.map((offering) => (
            <OfferingCard key={offering.id} offering={offering} />
          ))}
          {showPrivate && PRIVATE_BOOKING_CARDS.map(({ href, title }) => (
            <CatalogueCard
              key={href}
              href={href}
              label="Private booking"
              title={title}
              price="View availability and pricing"
            />
          ))}
        </div>
      )}
    </>
  );
}

function FilterChip({
  label,
  active,
  onClick,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`rounded-full px-4 py-2.5 text-sm font-bold transition-colors ${
        active ? "bg-blue text-white" : "bg-card text-mid hover:text-blue"
      }`}
    >
      {label}
    </button>
  );
}
