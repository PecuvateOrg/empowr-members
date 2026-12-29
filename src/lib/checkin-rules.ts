// The satisfaction check-in: our wording and staff domains. When to ask is decided by
// @pecuvate/analytics-engine, with its default waits (14, 90 and 30 days).
import {
  DEFAULT_CHECKIN_RULES,
  isInternal,
  shouldAsk as shouldAskUser,
  type CheckinFacts as EngineFacts,
} from "@pecuvate/analytics-engine";

export { CHECKIN_FACES } from "@pecuvate/analytics-engine";

/** Here, a real user is someone with a confirmed or attended booking. */
export type CheckinFacts = Omit<EngineFacts, "hasQualifyingUse"> & { hasQualifyingBooking: boolean };

export function shouldAsk({ hasQualifyingBooking, ...facts }: CheckinFacts): boolean {
  return shouldAskUser({ ...facts, hasQualifyingUse: hasQualifyingBooking });
}

export const CHECKIN_QUESTION = "How are you finding the Empowr Members website and app so far?";

export const CHECKIN_COMMENT_MAX = DEFAULT_CHECKIN_RULES.commentMax;

/** The same domains /admin/analytics leaves out of its member figures. */
const STAFF_DOMAINS = ["empowrcic.org", "pecuvate.com"];

export function hasStaffDomain(email: string): boolean {
  return isInternal(email, STAFF_DOMAINS);
}
