"use client";

import { useState } from "react";
import Link from "next/link";
import { Button, FormNotice, Label, Textarea } from "@/components/ui/form";
import { ErrorNote } from "@/components/feedback/ErrorNote";
import { FEEDBACK_CHOICES, FEEDBACK_KINDS, FEEDBACK_MAX, type FeedbackKind } from "@/lib/feedback-core";
import { links } from "@/lib/links";

export function FeedbackForm({
  initialKind,
  from,
  bookings,
}: {
  initialKind: FeedbackKind | null;
  from: string | null;
  /** null = the list could not be loaded. */
  bookings: { id: string; label: string }[] | null;
}) {
  const [kind, setKind] = useState<FeedbackKind | null>(initialKind);
  const [bookingId, setBookingId] = useState("");
  const [message, setMessage] = useState("");
  const [replyWanted, setReplyWanted] = useState(false);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!kind) return;
    setSending(true);
    setError(null);
    try {
      const res = await fetch("/api/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind, message, replyWanted, from, bookingId: kind === "session" ? bookingId : null }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        setError(body?.error ?? "Your message could not be sent. Please try again.");
      } else setSent(true);
    } catch {
      setError("Your message could not be sent. Please try again.");
    }
    setSending(false);
  }

  if (sent) {
    return (
      <div className="space-y-4">
        <FormNotice tone="success">
          Thank you, we&apos;ve got it.{replyWanted ? " We'll reply to you." : ""}
        </FormNotice>
        <Link
          href="/bookings"
          className="inline-block rounded-full bg-blue px-6 py-2.5 font-extrabold text-white shadow-blue transition-colors hover:bg-blue-dark"
        >
          Back to your bookings
        </Link>
      </div>
    );
  }

  const noSessions = bookings !== null && bookings.length === 0;

  return (
    // ph-no-capture: nothing typed or chosen here goes to analytics.
    <form onSubmit={handleSubmit} className="ph-no-capture space-y-5">
      <fieldset className="space-y-2">
        <legend className="mb-2 text-sm font-bold text-black">What would you like to tell us?</legend>
        {FEEDBACK_KINDS.map((k) => (
          <label
            key={k}
            className={`flex min-h-11 cursor-pointer items-center gap-3 rounded-xl border px-4 py-2.5 font-bold text-black ${
              kind === k ? "border-blue bg-blue-pale" : "border-muted bg-card"
            }`}
          >
            <input type="radio" name="kind" value={k} required checked={kind === k} onChange={() => setKind(k)} />
            {FEEDBACK_CHOICES[k].choice}
          </label>
        ))}
      </fieldset>

      {kind === "session" && (
        <div>
          <Label htmlFor="feedback-session">Which session?</Label>
          {bookings === null ? (
            <ErrorNote>We couldn&apos;t load your sessions just now. Please try again in a moment.</ErrorNote>
          ) : noSessions ? (
            <p className="mt-1 text-sm text-mid">You have no sessions from the last 90 days to choose.</p>
          ) : (
            <select
              id="feedback-session"
              required
              value={bookingId}
              onChange={(e) => setBookingId(e.target.value)}
              className="mt-1 w-full rounded-xl border border-muted bg-card px-4 py-2.5 text-black focus:border-blue focus:outline-none focus:ring-2 focus:ring-blue-soft"
            >
              <option value="" disabled>Choose one</option>
              {bookings.map((b) => (
                <option key={b.id} value={b.id}>{b.label}</option>
              ))}
            </select>
          )}
        </div>
      )}

      {kind && (
        <>
          <div>
            <Label htmlFor="feedback-message">{FEEDBACK_CHOICES[kind].question}</Label>
            <Textarea
              id="feedback-message"
              rows={6}
              required
              maxLength={FEEDBACK_MAX}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              className="mt-1 border-muted"
            />
          </div>
          <label className="flex min-h-11 cursor-pointer items-center gap-3 font-bold text-black">
            <input type="checkbox" checked={replyWanted} onChange={(e) => setReplyWanted(e.target.checked)} />
            I&apos;d like a reply
          </label>
        </>
      )}

      {error && <ErrorNote>{error}</ErrorNote>}

      <p className="text-sm text-mid">
        See our{" "}
        <a href={links.privacyPolicy} target="_blank" rel="noopener noreferrer" className="font-bold underline">
          Privacy Policy
        </a>
        .
      </p>

      <Button type="submit" disabled={sending || !kind || (kind === "session" && !bookings?.length)}>
        {sending ? "Sending…" : "Send"}
      </Button>
    </form>
  );
}
