"use client";

// Participant selection + hold submission. Age eligibility is computed
// server-side (page) and re-enforced by the API; the waiver gate lives
// in the API — a stale "signed" state here just means a 409 with a
// waiver link. A 201 means the hold succeeded and carries the Stripe
// Checkout URL — the redirect is the final step; the webhook confirms.
//
// Departure consent (2026-08-10 decision) is asked fresh at every booking
// for minors, not signed once like the waiver — pre-filled from the
// participant's profile default, but the confirm_* checklist always
// starts unchecked. Submitting nothing for a minor just means they're
// collected in person as normal; it's optional, not a gate.
import { useState } from "react";
import Link from "next/link";
import { WaiverLink } from "@/components/waiver/WaiverLink";
import { WaiverForm } from "@/components/waiver/WaiverForm";
import { firstEmergencyContact } from "@/lib/ec-relationships";
import { ShoppingBasket } from "lucide-react";
import { Button, FormNotice } from "@/components/ui/form";
import { DepartureConsentFields } from "@/components/booking/DepartureConsentFields";
import {
  consentComplete,
  defaultConsentState,
  toDepartureConsentEntry,
  type DepartureConsentState,
} from "@/lib/departure-consent-form";
import { formatPrice } from "@/lib/format";
import { RollerEquipmentFields, completeEquipment, type EquipmentDraft } from "@/components/booking/RollerEquipmentFields";
import {
  basketPlaces,
  readBasket,
  targetKey,
  upsertBasketItem,
  type BookingBasketItem,
} from "@/lib/booking-basket";
import { BOOKING_FORM_SHOWS_PAY_NOW } from "@/lib/booking-payment";
import { BasketHandoff } from "@/components/booking/BasketHandoff";
import { SkateJamHireFields } from "@/components/booking/SkateJamHireFields";
import type { SkateJamSize, SkateJamAvailability } from "@/lib/skate-jam-hire";

export type BookingFormParticipant = {
  id: string;
  name: string;
  age: number;
  eligible: boolean;
  waiverSigned: boolean;
  isMinor: boolean;
  defaultTravelMethod: string | null;
  /** Name of the plan whose active Subscription already covers this session,
   *  or null. Covered participants cannot be selected — their place is
   *  already held and paying again would be a straight double charge. The
   *  API enforces the same rule; this only stops it being offered. */
  coveredByPlan: string | null;
  subscriberGift?: boolean;
  /** Pre-fills the inline waiver. */
  emergency_contact_name: string | null;
  emergency_contact_phone: string | null;
};

type UnsignedParticipant = { id: string; name: string };

/** The early bird tier for this date, when one is on offer and unsold.
 *  null covers every other case — no allocation set, or all of them gone —
 *  and the form then behaves exactly as it did before this existed. */
export type EarlyBirdOffer = {
  pricePence: number;
  /** Tickets left in the allocation. Advisory only: the authority is the
   *  count mem_hold_bookings() takes under its row lock, so this can be
   *  stale by the time someone submits — which is why `early_bird_gone`
   *  is handled below rather than treated as impossible. */
  remaining: number;
};

export function BookingForm({
  target,
  participants: participantsProp,
  pricePence,
  earlyBird,
  ageLabel,
  requiresRollerEquipment = false,
  skateJamHire = false,
  skateJamAvailability = null,
  skateHireForCourse = false,
  accountId,
  basketDetails,
}: {
  target: { occurrence_id?: string; course_run_id?: string };
  participants: BookingFormParticipant[];
  pricePence: number;
  earlyBird?: EarlyBirdOffer | null;
  ageLabel: string;
  requiresRollerEquipment?: boolean;
  skateJamHire?: boolean;
  skateJamAvailability?: SkateJamAvailability | null;
  skateHireForCourse?: boolean;
  accountId: string;
  basketDetails: {
    offeringTitle: string;
    when: string;
    venue: string | null;
    bookingPath: string;
  };
}) {
  // Signed inline on this page: counted at once rather than waiting for the
  // router.refresh() that brings the server's view of it.
  const [signedNow, setSignedNow] = useState<string[]>([]);
  const [signing, setSigning] = useState(false);
  const participants = participantsProp.map((p) =>
    signedNow.includes(p.id) ? { ...p, waiverSigned: true } : p
  );
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [equipment, setEquipment] = useState<Record<string, EquipmentDraft>>({});
  const equipmentIncomplete = requiresRollerEquipment && [...selected].some(id => !completeEquipment(equipment[id]));
  const [jamSizes, setJamSizes] = useState<Record<string, SkateJamSize | null>>({});
  const jamIncomplete = skateJamHire && [...selected].some(id => {
    const size = jamSizes[id];
    if (size === undefined) return true;
    if (size === null) return false;
    const requested = [...selected].filter(other => jamSizes[other] === size).length;
    return requested > (skateJamAvailability?.find(row => row.size === size)?.available ?? 0);
  });
  // Pre-selected when it is on offer: an early bird ticket is cheaper and
  // first-come, so defaulting to the standard price would charge people more
  // for not noticing a radio button.
  const [tier, setTier] = useState<"early_bird" | "standard">(
    earlyBird ? "early_bird" : "standard"
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unsigned, setUnsigned] = useState<UnsignedParticipant[]>([]);
  const [redirecting, setRedirecting] = useState(false);
  // WHETHER to hand off, not what to say. BasketHandoff reads the basket's
  // running totals live off the same events the nav badge uses — this only
  // records that the member has pressed the button, so the panel appears.
  // Counts kept here instead would freeze: remove a card in a second tab and
  // this block and the badge beside it would disagree, at a checkout.
  const [addedToBasket, setAddedToBasket] = useState(false);
  const [departure, setDeparture] = useState<Record<string, DepartureConsentState>>(() =>
    Object.fromEntries(
      participants
        .filter((p) => p.isMinor)
        .map((p) => [p.id, defaultConsentState(p.defaultTravelMethod)])
    )
  );

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function patchDeparture(id: string, patch: Partial<DepartureConsentState>) {
    setDeparture((prev) => ({ ...prev, [id]: { ...prev[id], ...patch } }));
  }

  const selectedMinorsIncomplete = [...selected].some((id) => {
    const state = departure[id];
    return state && !consentComplete(state);
  });

  // The allocation is per BOOKING, not per person: three people on one
  // booking need three of the ten tickets, and mem_hold_bookings() refuses
  // the whole hold if they do not all fit. So the option is only usable
  // while enough tickets remain for everyone currently selected — otherwise
  // the form would offer a price the server is certain to reject.
  const earlyBirdUsable =
    earlyBird != null &&
    selected.size > 0 &&
    selected.size <= earlyBird.remaining;
  const hasSelectedGift = [...selected].some(id => participants.find(p => p.id === id)?.subscriberGift);
  const usingEarlyBird = tier === "early_bird" && earlyBirdUsable && !hasSelectedGift;
  const unitPence =
    usingEarlyBird && earlyBird ? earlyBird.pricePence : pricePence;

  function bookingPayload() {
    const departure_consents = [...selected]
      .map((id) => {
        const state = departure[id];
        return state ? toDepartureConsentEntry(id, state) : null;
      })
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null);

    return {
      ...target,
      participant_ids: [...selected],
      departure_consents,
      skate_jam_hire: skateJamHire ? [...selected].map(id => ({ participant_id: id, size: jamSizes[id] })) : undefined,
      roller_equipment: requiresRollerEquipment
        ? [...selected].map((id) => ({
            participant_id: id,
            equipment: completeEquipment(equipment[id])!,
          }))
        : [],
      early_bird: usingEarlyBird,
      subscriber_gift_ids: [...selected].filter(id => participants.find(p => p.id === id)?.subscriberGift),
    };
  }

  function addToBasket() {
    if (jamIncomplete) { setError("Choose own skates or an available free hire size for each participant."); return; }
    if (equipmentIncomplete) {
      setError("Choose skates and protective gear for each child before continuing to payment.");
      return;
    }
    setError(null);
    setUnsigned([]);
    setAddedToBasket(false);

    const payload = bookingPayload();
    const item: BookingBasketItem = {
      ...payload,
      key: targetKey(target),
      offeringTitle: basketDetails.offeringTitle,
      when: basketDetails.when,
      venue: basketDetails.venue,
      participantNames: payload.participant_ids.map(
        (id) => participants.find((participant) => participant.id === id)?.name ?? "Participant"
      ),
      unitPricePence: unitPence,
      bookingPath: basketDetails.bookingPath,
    };
    const existing = readBasket(accountId).filter((entry) => entry.key !== item.key);
    if (basketPlaces([...existing, item]) > 10) {
      setError("Your basket can contain up to 10 places. Remove a place before adding this booking.");
      return;
    }
    upsertBasketItem(accountId, item);
    setAddedToBasket(true);
  }

  async function submit() {
    if (jamIncomplete) { setError("Choose own skates or an available free hire size for each participant."); return; }
    if (equipmentIncomplete) {
      setError("Choose skates and protective gear for each child before continuing to payment.");
      return;
    }
    setSubmitting(true);
    setError(null);
    setUnsigned([]);
    setAddedToBasket(false);
    try {
      const response = await fetch("/api/bookings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // Only the choices travel. Prices are resolved server-side.
        body: JSON.stringify(bookingPayload()),
      });
      const body = await response.json().catch(() => ({}));

      if (response.status === 201 && typeof body.checkout_url === "string") {
        // Keep the button disabled while the browser navigates away.
        setRedirecting(true);
        window.location.assign(body.checkout_url);
        return;
      }
      if (body.error === "waiver_required") {
        setUnsigned(body.unsigned ?? []);
        return;
      }
      if (body.error === "already_covered") {
        const names = (body.covered ?? [])
          .map((c: { name: string }) => c.name)
          .filter(Boolean)
          .join(", ");
        setError(
          `${names || "Someone on this booking"} is already covered by a ` +
            `subscription for this session — their place is held, so there is ` +
            `nothing to pay. Deselect them to book anyone else.`
        );
        return;
      }
      if (body.error === "capacity") {
        setError("Not enough spaces left on this session.");
        return;
      }
      // Someone took the last early bird tickets between this page rendering
      // and this request. Drop to the standard price and say so, rather than
      // dead-ending them: the session itself almost certainly still has
      // places, and they only need to press the button again.
      if (body.error === "early_bird_gone") {
        setTier("standard");
        setError(
          typeof body.message === "string"
            ? body.message
            : "The early bird tickets have just sold out. You can still book at the standard price."
        );
        return;
      }
      if (body.error === "duplicate") {
        setError(
          "One of these participants is already booked on this session."
        );
        return;
      }
      setError(
        typeof body.error === "string" && body.error
          ? body.error
          : "Something went wrong — please try again."
      );
    } catch {
      setError("Something went wrong — please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  if (participants.length === 0) {
    return (
      <div className="rounded-xl bg-blue-pale px-4 py-4 text-sm font-semibold text-blue-dark">
        Add the people in your household who take part before booking.{" "}
        <Link href="/account" className="underline">
          Go to your account
        </Link>
      </div>
    );
  }

  const total = unitPence * [...selected].filter(id => !participants.find(p => p.id === id)?.subscriberGift).length;

  // Named up front, before anyone fills the form in. Until 2026-10-04 the
  // only pre-submit hint was grey text after a name, and the real message
  // arrived as a 409 at the bottom of the form — customers missed it.
  const needWaiver = participants.filter(
    (p) => p.eligible && !p.coveredByPlan && !p.waiverSigned
  );

  return (
    <div className="space-y-4">
      {needWaiver.length > 0 && (
        <div
          role="status"
          className="rounded-xl border-2 border-red bg-red-soft px-4 py-4 text-red-dark"
        >
          <p className="font-extrabold">
            Waiver needed before booking
          </p>
          <p className="mt-1 text-sm font-semibold">
            {needWaiver.map((p) => p.name).join(", ")}{" "}
            {needWaiver.length === 1 ? "needs" : "need"} a signed waiver before
            they can be booked. It takes a couple of minutes and lasts a
            year.
          </p>
          {!signing && (
            <Button type="button" className="mt-3" onClick={() => setSigning(true)}>
              Sign the waiver now
            </Button>
          )}
        </div>
      )}

      {signing && needWaiver.length > 0 && (
        <div className="rounded-xl border border-line p-4 sm:p-6">
          <WaiverForm
            participants={needWaiver.map((p) => ({
              id: p.id,
              name: p.name,
              age: p.age,
              alreadySigned: false,
            }))}
            defaultEmergencyContact={firstEmergencyContact(participantsProp)}
            onSigned={(ids) => {
              setSignedNow((list) => [...list, ...ids]);
              setSigning(false);
            }}
          />
        </div>
      )}

      <ul className="divide-y divide-line">
        {participants.map((participant) => {
          const isSelected = selected.has(participant.id);
          const state = departure[participant.id];
          return (
            <li key={participant.id} className="py-3">
              <label
                className={`flex items-center gap-3 ${
                  participant.eligible && !participant.coveredByPlan
                    ? "cursor-pointer"
                    : "opacity-50"
                }`}
              >
                <input
                  type="checkbox"
                  className="h-5 w-5 accent-[var(--color-blue)]"
                  checked={isSelected}
                  disabled={
                    !participant.eligible ||
                    participant.coveredByPlan !== null ||
                    submitting ||
                    redirecting
                  }
                  onChange={() => toggle(participant.id)}
                />
                <span className="flex-1">
                  <span className="block font-bold text-black">
                    {participant.name}
                  </span>
                  <span className="block text-sm font-semibold text-muted">
                    Age {participant.age}
                    {participant.subscriberGift && " — Free entry: subscriber gift"}
                    {!participant.eligible && ` — this session is ${ageLabel}`}
                    {participant.eligible &&
                      participant.coveredByPlan &&
                      ` — already covered by ${participant.coveredByPlan}`}
                  </span>
                  {participant.eligible && !participant.coveredByPlan && (
                    participant.waiverSigned ? (
                      <span className="mt-1 inline-block rounded-full bg-blue-pale px-2.5 py-0.5 text-xs font-bold text-blue-dark">
                        ✓ Waiver signed
                      </span>
                    ) : (
                      <span className="mt-1 inline-block rounded-full bg-red-soft px-2.5 py-0.5 text-xs font-bold text-red-dark">
                        Waiver needed
                      </span>
                    )
                  )}
                </span>
              </label>

              {isSelected && requiresRollerEquipment && <RollerEquipmentFields
                participantId={participant.id}
                name={participant.name}
                value={equipment[participant.id] ?? {}}
                disabled={submitting || redirecting}
                onChange={value => setEquipment(previous => ({ ...previous, [participant.id]: value }))}
              />}
              {isSelected && skateJamHire && <SkateJamHireFields
                participantId={participant.id} name={participant.name} value={jamSizes[participant.id]}
                availability={skateJamAvailability?.map(row => ({ ...row, available: Math.max(0, row.available - [...selected].filter(id => id !== participant.id && jamSizes[id] === row.size).length) })) ?? null}
                disabled={submitting || redirecting} onChange={size => setJamSizes(previous => ({ ...previous, [participant.id]: size }))}
                forCourse={skateHireForCourse}
              />}

              {isSelected && participant.isMinor && state && (
                <div className="ml-8 mt-3 rounded-xl border border-line p-4">
                  <label className="flex items-start gap-2.5 text-sm font-semibold text-mid">
                    <input
                      type="checkbox"
                      className="mt-0.5 h-4 w-4 accent-blue"
                      checked={state.enabled}
                      disabled={submitting || redirecting}
                      onChange={(e) =>
                        patchDeparture(participant.id, { enabled: e.target.checked })
                      }
                    />
                    <span>
                      <span className="block font-bold text-black">
                        Leaving unaccompanied after this session
                      </span>
                      By default they&apos;re collected in person. Only turn
                      this on if they have permission to leave by themselves
                      this time.
                    </span>
                  </label>

                  {state.enabled && (
                    <DepartureConsentFields
                      state={state}
                      disabled={submitting || redirecting}
                      onChange={(patch) => patchDeparture(participant.id, patch)}
                    />
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>

      {unsigned.length > 0 && (
        <FormNotice tone="error">
          <span className="block">
            {unsigned.map((p) => p.name).join(", ")}{" "}
            {unsigned.length === 1 ? "needs" : "need"} a signed waiver before
            booking.
          </span>
          <WaiverLink className="mt-1 inline-flex underline">
            Complete the waiver
          </WaiverLink>{" "}
          <span>— then try again below.</span>
        </FormNotice>
      )}

      {selectedMinorsIncomplete && (
        <FormNotice tone="error">
          Finish the departure consent checklist above, or turn it off, before
          booking.
        </FormNotice>
      )}

      {/* The ticket choice. Rendered only when this date actually has an
          unsold early bird allocation — every other session has one price
          and a radio group with a single option would be noise. */}
      {earlyBird && hasSelectedGift && <p className="text-sm font-semibold text-muted">Subscriber places are free. Other selected skaters pay the standard price. To buy early-bird tickets, add paid skaters separately.</p>}
      {earlyBird && !hasSelectedGift && (
        <fieldset className="rounded-2xl border border-line p-4">
          <legend className="px-1 text-sm font-bold uppercase tracking-wide text-muted">
            Choose your ticket
          </legend>
          <div className="mt-1 space-y-2">
            <label
              className={`flex items-center gap-3 rounded-xl px-3 py-2 ${
                earlyBirdUsable
                  ? "cursor-pointer hover:bg-blue-pale/50"
                  : "cursor-not-allowed opacity-50"
              }`}
            >
              <input
                type="radio"
                name="ticket-tier"
                checked={usingEarlyBird}
                disabled={!earlyBirdUsable}
                onChange={() => setTier("early_bird")}
                className="h-4 w-4 accent-blue"
              />
              <span className="flex-1 font-bold text-black">
                Early bird{" "}
                <span className="text-blue">
                  {formatPrice(earlyBird.pricePence)}
                </span>
              </span>
            </label>

            <label className="flex cursor-pointer items-center gap-3 rounded-xl px-3 py-2 hover:bg-blue-pale/50">
              <input
                type="radio"
                name="ticket-tier"
                checked={!usingEarlyBird}
                onChange={() => setTier("standard")}
                className="h-4 w-4 accent-blue"
              />
              <span className="flex-1 font-bold text-black">
                Standard{" "}
                <span className="text-blue">{formatPrice(pricePence)}</span>
              </span>
            </label>
          </div>

          {/* Why the cheaper option is greyed out. Without this the form
              silently refuses the price it is still advertising. */}
          {!earlyBirdUsable && selected.size > earlyBird.remaining && (
            <p className="mt-2 px-3 text-sm font-semibold text-mid">
              Only {earlyBird.remaining} early bird{" "}
              {earlyBird.remaining === 1 ? "ticket" : "tickets"} left — not
              enough for {selected.size} people on one booking. You can
              continue at the standard price.
            </p>
          )}
        </fieldset>
      )}

      {equipmentIncomplete && <FormNotice tone="error">Choose skates and protective gear for each child before continuing to payment.</FormNotice>}
      {jamIncomplete && <FormNotice tone="error">Choose own skates or an available free hire size for each participant.</FormNotice>}
      {addedToBasket && <BasketHandoff accountId={accountId} />}
      {error && <FormNotice tone="error">{error}</FormNotice>}

      <div className="flex flex-wrap items-center justify-between gap-4 border-t border-line pt-4">
        <p className="font-black text-black">
          Total{" "}
          <span className="text-blue">{formatPrice(total)}</span>
          {selected.size > 0 && (
            <span className="ml-1 text-sm font-semibold text-muted">
              ({selected.size} {selected.size === 1 ? "place" : "places"})
            </span>
          )}
        </p>
        <div className="flex flex-wrap justify-end gap-2">
          {/* PRIMARY, and since 2026-09-16 normally the only one. It was the
              secondary of a pair until "Book and pay now" sat beside it
              looking like the way to finish — which it was not, for anyone
              with something already in their basket. */}
          <Button
            onClick={addToBasket}
            disabled={
              selected.size === 0 ||
              submitting ||
              redirecting ||
              selectedMinorsIncomplete ||
              equipmentIncomplete || jamIncomplete
            }
            className="inline-flex items-center gap-2"
          >
            <ShoppingBasket className="h-4 w-4" aria-hidden />
            Add to basket
          </Button>
          {/* Off. Kept whole rather than deleted so the rollback is one
              constant and not a rewrite of the payment path — the reasoning,
              and what it used to do to a basket, is in booking-payment.ts. */}
          {BOOKING_FORM_SHOWS_PAY_NOW && (
            <Button
              variant="secondary"
              onClick={submit}
              disabled={
                selected.size === 0 ||
                submitting ||
                redirecting ||
                selectedMinorsIncomplete ||
                equipmentIncomplete || jamIncomplete
              }
            >
              {redirecting
                ? "Taking you to payment…"
                : submitting
                  ? "Holding your space…"
                  : "Book and pay now"}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
