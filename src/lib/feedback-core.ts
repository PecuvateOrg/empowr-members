// Feedback wording and the pure helpers, shared by the form, the route and the admin Inbox.
// Feedback is about the platform only (the website and app), never about sessions (owner, 2026-12-29).
import { cleanText } from "@/lib/analytics-clean";

export const FEEDBACK_KINDS = ["problem", "idea"] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];
export type MessageKind = FeedbackKind | "contact";

export const KIND_LABEL: Record<MessageKind, string> = {
  contact: "Contact form",
  problem: "Problem",
  idea: "Idea",
};

export const FEEDBACK_CHOICES: Record<FeedbackKind, { choice: string; question: string }> = {
  problem: { choice: "Something on the website or app isn't working", question: "What were you trying to do, and what happened?" },
  idea: { choice: "I have an idea for the website or app", question: "What would you like the website or app to do, and how would it help?" },
};

export const FEEDBACK_SUBJECT_PREFIX = "Members suggestion:";
export const FEEDBACK_MAX = 4000;
export const FEEDBACK_PER_HOUR = 5;

/** The page someone came from, safe to store: a path on this site only, with no query string and no
 *  record IDs or invitation tokens. Null when there is nothing usable. */
export function cleanPagePath(raw: string | null | undefined): string | null {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//")) return null;
  const path = raw
    .split(/[?#]/)[0]
    // Whatever follows these is a key to someone's booking.
    .replace(/\/(join|offer|ticket)\/[^/]+/g, "/$1/[hidden]");
  if (!/^\/[A-Za-z0-9\-_./[\]]*$/.test(path)) return null;
  return cleanText(path).slice(0, 200);
}

/** Link to the form, remembering which page it was opened from. */
export function feedbackHref(from: string, kind?: FeedbackKind): string {
  const params = new URLSearchParams();
  if (kind) params.set("type", kind);
  const path = cleanPagePath(from);
  if (path && path !== "/feedback") params.set("from", path);
  const query = params.toString();
  return query ? `/feedback?${query}` : "/feedback";
}

/** "iPhone, Safari" from a User-Agent string. Coarse on purpose. */
export function describeDevice(userAgent: string | null | undefined): string {
  const ua = userAgent ?? "";
  const system =
    /iPhone/.test(ua) ? "iPhone"
    : /iPad/.test(ua) ? "iPad"
    : /Android/.test(ua) ? "Android"
    : /Windows/.test(ua) ? "Windows"
    : /Macintosh/.test(ua) ? "Mac"
    : /Linux/.test(ua) ? "Linux"
    : "Unknown device";
  const browser =
    /Edg(A|iOS)?\//.test(ua) ? "Edge"
    : /SamsungBrowser\//.test(ua) ? "Samsung Internet"
    : /Firefox\/|FxiOS\//.test(ua) ? "Firefox"
    : /Chrome\/|CriOS\//.test(ua) ? "Chrome"
    : /Safari\//.test(ua) ? "Safari"
    : "unknown browser";
  return `${system}, ${browser}`;
}
