// Member messaging - the pure rules (spec: planning/spec/member-messaging.md).
//
// No server-only, no database, no network: client components and the verify suites import this
// directly. Anything that decides WHO may send to WHOM, or what a sender looks like to a family, is
// here so it can be tested without a request.
import { formatInTimeZone, fromZonedTime } from "date-fns-tz";
import { TIMEZONE } from "@/lib/business-rules";
import { links } from "@/lib/links";

export const SUBJECT_MAX = 120;
export const BODY_MAX = 2000;
/** A coach may message a session starting from the beginning of today, up to and including this many
 *  days ahead (London calendar days). */
export const COACH_WINDOW_DAYS = 7;
/** Resend's batch endpoint takes at most 100 emails per call. */
export const EMAIL_BATCH_SIZE = 100;

export type SenderRole = "admin" | "coach";
export type AudienceType = "occurrence" | "offering" | "account" | "segment" | "custom";

export const BOOKING_STATUSES = ["confirmed", "attended", "no_show", "cancelled", "credited", "refunded"] as const;
export type BookingStatus = (typeof BOOKING_STATUSES)[number];

/** A custom audience: families with a booking matching the booking filters, narrowed by the account
 *  filters. Resolved by mem_message_custom_audience (ops/sql/members-message-custom-audience.sql).
 *  Every key is optional; dates are London calendar days (yyyy-mm-dd), inclusive. */
export type AudienceFilters = {
  offering_ids?: string[];
  venue_ids?: string[];
  from?: string;
  to?: string;
  statuses?: BookingStatus[];
  membership?: "any" | "active" | "none";
  has_credit?: boolean;
  emergency_contact_missing?: boolean;
  not_booked_since?: string;
  exclude_message_ids?: string[];
};

export type Audience =
  | { type: Exclude<AudienceType, "custom">; id: string }
  | { type: "custom"; filters: AudienceFilters };

const STATUS_WORDS: Record<BookingStatus, string> = {
  confirmed: "booked",
  attended: "attended",
  no_show: "no-show",
  cancelled: "cancelled",
  credited: "credited",
  refunded: "refunded",
};

const ukDate = (d: string) => {
  const [y, m, day] = d.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, day)).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
};

/** A plain-English label for a custom audience, for the preview, the sent log and the email footer.
 *  `names` maps offering/venue ids to their titles. */
export function describeFilters(f: AudienceFilters, names: Record<string, string> = {}): string {
  const list = (ids: string[] | undefined) => (ids ?? []).map((id) => names[id] ?? "unknown").join(" or ");
  const statuses = f.statuses ?? ["confirmed", "attended"];
  const parts = [`Families ${statuses.map((s) => STATUS_WORDS[s]).join(" or ")}`];
  parts.push(f.offering_ids?.length ? `on ${list(f.offering_ids)}` : "on any session");
  if (f.venue_ids?.length) parts.push(`at ${list(f.venue_ids)}`);
  if (f.from && f.to) parts.push(`from ${ukDate(f.from)} to ${ukDate(f.to)}`);
  else if (f.from) parts.push(`from ${ukDate(f.from)}`);
  else if (f.to) parts.push(`up to ${ukDate(f.to)}`);
  const extra: string[] = [];
  if (f.not_booked_since) extra.push(`nothing booked since ${ukDate(f.not_booked_since)}`);
  if (f.membership === "active") extra.push("active members");
  if (f.membership === "none") extra.push("not members");
  if (f.has_credit) extra.push("holding credit");
  if (f.emergency_contact_missing) extra.push("emergency contact missing");
  if (f.exclude_message_ids?.length) extra.push(`not already sent ${f.exclude_message_ids.length === 1 ? "an earlier message" : `${f.exclude_message_ids.length} earlier messages`}`);
  return `${parts.join(" ")}${extra.length ? `; ${extra.join(", ")}` : ""}`;
}

/** Admin-only groups worked out by mem_message_audience('segment', id). The ids are fixed and must
 *  match ops/sql/members-message-segments.sql. */
export const SEGMENTS = [
  {
    id: "00000000-0000-4000-8000-0000000000e1",
    label: "Emergency contact relationship still missing",
  },
  {
    id: "00000000-0000-4000-8000-0000000000e2",
    label: "Emergency contact relationship filled in from their waiver (1 Nov 2026)",
  },
  {
    id: "00000000-0000-4000-8000-0000000000e3",
    label: "Members who signed in with a password (passwords removed 17 Nov 2026)",
  },
] as const;

export type SessionOption = { id: string; label: string };
export type OfferingOption = { id: string; title: string };

export type RecipientPreview = {
  accountId: string;
  accountName: string;
  participantNames: string[];
};

// --- Who may send what ----------------------------------------------------------------------------

/** [from, until): start of today (London) to the start of the day AFTER the last allowed day. */
export function coachWindow(now: Date): { from: Date; until: Date } {
  const today = formatInTimeZone(now, TIMEZONE, "yyyy-MM-dd");
  const last = new Date(`${today}T00:00:00Z`);
  last.setUTCDate(last.getUTCDate() + COACH_WINDOW_DAYS + 1);
  const untilDay = last.toISOString().slice(0, 10);
  return {
    from: fromZonedTime(`${today}T00:00:00`, TIMEZONE),
    until: fromZonedTime(`${untilDay}T00:00:00`, TIMEZONE),
  };
}

export type Gate = { ok: true } | { ok: false; status: 403; error: string };

/** The one place the audience rules live. `startsAt` is the occurrence's start for an occurrence
 *  audience (null when it could not be found). Admin may message any audience; a coach only a single
 *  session in the window. */
export function authoriseAudience(
  role: SenderRole,
  audience: Audience,
  startsAt: string | null,
  now: Date = new Date()
): Gate {
  if (role === "admin") return { ok: true };
  if (audience.type !== "occurrence") {
    return { ok: false, status: 403, error: "Coaches can message the families booked on one session only." };
  }
  if (!startsAt) return { ok: false, status: 403, error: "That session could not be found." };
  const { from, until } = coachWindow(now);
  const t = new Date(startsAt).getTime();
  if (t < from.getTime() || t >= until.getTime()) {
    return {
      ok: false,
      status: 403,
      error: `Coaches can message sessions from today to ${COACH_WINDOW_DAYS} days ahead. Ask an administrator for anything else.`,
    };
  }
  return { ok: true };
}

// --- Sender identity ------------------------------------------------------------------------------

export const ADMIN_SENDER_NAME = "Empowr CIC";

/** First word of a name, stripped of anything that could break out of a From header. */
export function firstName(name: string | null | undefined): string {
  const word = (name ?? "").trim().split(/\s+/)[0] ?? "";
  return word.replace(/["<>,;:\\\r\n()[\]@]/g, "").slice(0, 40);
}

export type SenderIdentity =
  | { ok: true; senderName: string; from: string; signOff: string | null }
  | { ok: false; error: string };

/** Decided server-side from the role gate, never typed by the sender. Coach: "<first> at Empowr CIC".
 *  Admin: "Empowr CIC". Both send from the bookings@ address. */
export function senderIdentity(role: SenderRole, accountName: string | null | undefined): SenderIdentity {
  const address = links.bookingsEmail;
  if (role === "admin") {
    return { ok: true, senderName: ADMIN_SENDER_NAME, from: `"${ADMIN_SENDER_NAME}" <${address}>`, signOff: null };
  }
  const first = firstName(accountName);
  if (!first || first === "Deleted") {
    return {
      ok: false,
      error: "Your account has no name yet. Add your name on your account page before sending a message.",
    };
  }
  return {
    ok: true,
    senderName: first,
    from: `"${first} at ${ADMIN_SENDER_NAME}" <${address}>`,
    signOff: `${first}, ${ADMIN_SENDER_NAME}`,
  };
}

// --- Message text ---------------------------------------------------------------------------------

/** "URGENT: " goes in the email subject and the push title; the stored subject is as written. */
export function displaySubject(subject: string, urgent: boolean): string {
  return urgent ? `URGENT: ${subject}` : subject;
}

/** The push body: the first non-empty line, cut short. */
export function firstLine(body: string, max = 140): string {
  const line = body.split(/\r?\n/).find((l) => l.trim().length > 0)?.trim() ?? "";
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

export type PushPayload = { title: string; body: string; url: string; urgent: boolean };

export function pushPayload(message: { id: string; subject: string; body: string; urgent: boolean }): PushPayload {
  return {
    title: displaySubject(message.subject, message.urgent),
    body: firstLine(message.body),
    url: `/messages/${message.id}`,
    urgent: message.urgent,
  };
}

/** "6 families, 7 children" - what staff confirm before sending. */
export function describeRecipients(recipients: RecipientPreview[], audienceType: AudienceType): string {
  const families = recipients.length;
  const familyWord = `${families} ${families === 1 ? "family" : "families"}`;
  if (audienceType === "account") return families === 1 ? "1 member" : `${families} members`;
  const children = new Set(recipients.flatMap((r) => r.participantNames.map((n) => `${r.accountId}:${n}`))).size;
  if (audienceType === "segment" || audienceType === "custom") return `${familyWord}, ${children} ${children === 1 ? "skater" : "skaters"}`;
  return `${familyWord}, ${children} ${children === 1 ? "child" : "children"}`;
}

export function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Run `fn` over `items` at most `limit` at a time, results in input order. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (const group of chunk(items, limit)) out.push(...(await Promise.all(group.map(fn))));
  return out;
}

/** Resend idempotency key for batch `index`. The first batch uses the bare message id (the spec's key);
 *  later batches carry different payloads, so they need distinct keys or Resend rejects them. */
export function batchIdempotencyKey(messageId: string, index: number): string {
  return index === 0 ? messageId : `${messageId}-${index}`;
}
