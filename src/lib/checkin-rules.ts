// The satisfaction check-in: what is asked and when. Pure: no imports from the app, and "now" is
// always passed in.

export const CHECKIN_QUESTION = "How are you finding the Empowr Members website and app so far?";

export const CHECKIN_FACES = [
  { score: 1, label: "Very unhappy" },
  { score: 2, label: "Unhappy" },
  { score: 3, label: "Okay" },
  { score: 4, label: "Happy" },
  { score: 5, label: "Very happy" },
] as const;

export const MIN_ACCOUNT_AGE_DAYS = 14;
export const ANSWERED_WAIT_DAYS = 90;
export const CLOSED_WAIT_DAYS = 30;
export const CHECKIN_COMMENT_MAX = 1000;

/** The same domains /admin/analytics leaves out of its member figures. */
const STAFF_DOMAINS = ["empowrcic.org", "pecuvate.com"];

export function hasStaffDomain(email: string): boolean {
  return STAFF_DOMAINS.includes(email.slice(email.lastIndexOf("@") + 1).toLowerCase());
}

export type CheckinFacts = {
  now: Date;
  accountCreatedAt: string;
  hasQualifyingBooking: boolean;
  isStaff: boolean;
  lastAnsweredAt: string | null;
  lastClosedAt: string | null;
};

const DAY_MS = 24 * 60 * 60 * 1000;

/** False for a date that cannot be read, so bad data never prompts anyone. */
function daysPassed(since: string, days: number, now: Date): boolean {
  return now.getTime() - new Date(since).getTime() >= days * DAY_MS;
}

export function shouldAsk(f: CheckinFacts): boolean {
  if (f.isStaff || !f.hasQualifyingBooking) return false;
  if (!daysPassed(f.accountCreatedAt, MIN_ACCOUNT_AGE_DAYS, f.now)) return false;
  if (f.lastAnsweredAt && !daysPassed(f.lastAnsweredAt, ANSWERED_WAIT_DAYS, f.now)) return false;
  if (f.lastClosedAt && !daysPassed(f.lastClosedAt, CLOSED_WAIT_DAYS, f.now)) return false;
  return true;
}
