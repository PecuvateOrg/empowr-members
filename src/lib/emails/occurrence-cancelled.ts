// Empowr-cancels-the-session notice — sent from the Step 8 admin
// cancel-occurrence flow to every booking on a cancelled occurrence.
// The notice explains the outcome selected by the administrator.
import {
  emailLayout,
  detailRow,
  panel,
  ctaButton,
  esc,
  EMAIL_BRAND,
} from "@/lib/emails/shell";
import { formatPrice, formatDate } from "@/lib/format";
import { membersUrl } from "@/lib/links";
import type { BookingEmailSummary, BuiltEmail, CancellationOutcome } from "./types";

export type OccurrenceCancelledEmailData = Pick<
  BookingEmailSummary,
  "offeringTitle" | "when" | "participantNames"
> & {
  outcome: CancellationOutcome;
  /** Optional line from the admin, e.g. "due to the venue closure". */
  reason?: string;
  creditExplanations?: string[];
  /** Every place was free (subscriber gift or 100% code): no refund, no credit.
   *  Not inferred from a £0 total, which a subscription session also has. */
  freePlaces?: boolean;
};

export function buildOccurrenceCancelledEmail(
  data: OccurrenceCancelledEmailData
): BuiltEmail {
  const names = data.participantNames.map(esc).join(", ");
  const { outcome } = data;

  // A free gift/code place gets no money back. Closure notices also apply
  // to monthly subscriber reservations, so keep their wording explicit.
  const free = data.freePlaces === true;
  const outcomeLine = outcome.kind === "closure"
    ? "No refund or credit note will be issued for this session."
    : free
      ? `Nothing was charged for ${data.participantNames.length > 1 ? "these places" : "this place"}, so there's nothing to refund.`
      : outcome.kind === "refund"
      ? `We've submitted a card refund of <strong>${esc(
          formatPrice(outcome.amountPence)
        )}</strong> to your original payment method — no action needed. Card refunds usually land within 5–10 working days.${outcome.creditPence ? ` We have also returned ${esc(formatPrice(outcome.creditPence))} to your original credit notes, keeping their expiry dates.` : ""}`
      : `We've added <strong>${esc(
          formatPrice(outcome.amountPence)
        )}</strong> of account credit to cover it — use it towards any future booking. It expires on <strong>${esc(
          formatDate(outcome.expiresOn)
        )}</strong>.`;

  const reasonClause = data.reason ? ` ${esc(data.reason.trim())}` : "";

  const summaryRows = [
    detailRow("Session", esc(data.offeringTitle)),
    detailRow("Was booked", esc(data.when)),
    detailRow("Who", names),
    free || outcome.kind === "closure" ? "" : detailRow(
      outcome.kind === "refund" ? "Refunded" : "Credited",
      esc(formatPrice(outcome.amountPence))
    ),
  ].join("");

  const body = `
<p style="margin:0 0 16px 0;font-size:15px;line-height:1.6;color:${EMAIL_BRAND.mid};">
We're really sorry — we've had to cancel this session${reasonClause}. ${outcomeLine}
</p>
${(data.creditExplanations ?? []).map(line => `<p style="font-size:14px;line-height:1.6;">${esc(line)}</p>`).join("")}
${panel(`<table role="presentation" width="100%" cellpadding="0" cellspacing="0">${summaryRows}</table>`)}
<p style="margin:16px 0;font-size:14px;line-height:1.6;color:${EMAIL_BRAND.mid};">
We'd love to see ${data.participantNames.length > 1 ? "them" : "you"} at another session soon.
</p>
${ctaButton("Book another session", membersUrl("/sessions"))}
`;

  return {
    subject: `Session cancelled — ${data.offeringTitle}`,
    html: emailLayout(body, {
      preheader: `We've had to cancel ${data.offeringTitle} on ${data.when}${
        free || outcome.kind === "closure" ? "." : ` — you've been ${outcome.kind === "refund" ? "refunded" : "credited"}.`
      }`,
      heading: "We've had to cancel a session",
    }),
  };
}
