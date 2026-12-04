// Internal staff alert: an Empowr-initiated session cancellation that did not
// finish. Either some bookings failed to refund/credit/cancel (the date is
// already cancelled, so "Finish cancelling" on the admin Sessions screen
// retries only what is left), or a refused closure could not reopen the date.
//
// A LOG IS NOT A NOTIFICATION: see staff-stranded-hold-alert.ts.
import { emailLayout, detailRow, panel, esc } from "@/lib/emails/shell";
import type { BuiltEmail } from "./types";

export type StaffCancellationAlertData =
  | { reason: "bookings_failed"; occurrenceId: string; session: string; outcome: string; failed: number; bookingIds: string[] }
  | { reason: "reopen_failed"; occurrenceId: string; session: string; detail: string };

export function buildStaffCancellationAlertEmail(data: StaffCancellationAlertData): BuiltEmail {
  const headline = data.reason === "bookings_failed"
    ? "Session cancellation did not finish"
    : "Cancelled date could not be reopened";
  const instruction = data.reason === "bookings_failed"
    ? `The date is cancelled, but ${data.failed} booking(s) could not be processed (${data.outcome}). ` +
      "Open the session in Members admin and press Finish cancelling: it retries only the bookings still open. " +
      "Members already processed are not charged, refunded or credited twice."
    : "A cancellation without compensation was stopped because a paid booking arrived, " +
      "but the date could not be put back on sale. It shows as cancelled with its bookings untouched. " +
      "Check the session and either reopen it or cancel it with Refund everyone or Credit everyone.";
  const rows = [
    detailRow("Session", esc(data.session)),
    detailRow("Session id", esc(data.occurrenceId)),
    data.reason === "bookings_failed"
      ? detailRow("Bookings", esc(data.bookingIds.join(", ")))
      : detailRow("Detail", esc(data.detail)),
  ].join("");
  const body = `
<p style="margin:0 0 16px 0;font-size:15px;line-height:1.6;">${esc(instruction)}</p>
${panel(`<table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows}</table>`)}
<p style="margin:0;font-size:13px;line-height:1.6;color:#666;">This alert is sent once, when it happens. Please action it rather than leaving it read.</p>
`;
  return {
    subject: `⚠️ ${headline}: action needed`,
    html: emailLayout(body, { preheader: `${headline} · ${data.session}`, heading: headline }),
  };
}
