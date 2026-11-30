import { formatPrice } from "@/lib/format";

export type ClosureBooking = {
  status: string;
  price_paid_pence: number | null;
  credit_applied_pence?: number | null;
  stripe_payment_intent_id?: string | null;
};

/** Pending card payments must be protected too: they may settle while the
 * administrator is cancelling. A £0 subscriber reservation carries no tender. */
export function closureExposure(bookings: ClosureBooking[]) {
  const exposed = bookings.filter(b =>
    b.status === "pending_payment" || (b.status === "confirmed" &&
    ((b.price_paid_pence ?? 0) > 0 || (b.credit_applied_pence ?? 0) > 0 || !!b.stripe_payment_intent_id))
  );
  return {
    protected_bookings: exposed.length,
    protected_value_pence: exposed.reduce((sum, b) => sum + Math.max(b.price_paid_pence ?? 0, b.credit_applied_pence ?? 0), 0),
    confirmed_bookings: bookings.filter(b => b.status === "confirmed").length,
    pending_payments: exposed.filter(b => b.status === "pending_payment").length,
  };
}

export function closureRefusal(summary: ReturnType<typeof closureExposure>): string | null {
  return summary.protected_bookings > 0
    ? `This session has ${summary.protected_bookings} paid or payment-pending booking(s), with a booking value of ${formatPrice(summary.protected_value_pence)}. Transfer paid bookings to an agreed alternative session or resolve them individually, and resolve any pending payments before cancelling without compensation.`
    : null;
}

export const CLOSURE_BOOKING_COLUMNS = "status, price_paid_pence, credit_applied_pence, stripe_payment_intent_id";
