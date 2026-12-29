"use client";

// The five-face satisfaction check-in, shown in the page on /bookings and /account. The server
// decides whether to ask (GET /api/checkin); anything that goes wrong there means no card.
import { useEffect, useState } from "react";
import { Angry, Frown, Laugh, Meh, Smile, X } from "lucide-react";
import { Button, Label, Textarea } from "@/components/ui/form";
import { ErrorNote } from "@/components/feedback/ErrorNote";
import { CHECKIN_COMMENT_MAX, CHECKIN_FACES, CHECKIN_QUESTION } from "@/lib/checkin-rules";

const ICONS = { 1: Angry, 2: Frown, 3: Meh, 4: Smile, 5: Laugh } as const;

export function CheckinCard() {
  const [state, setState] = useState<"hidden" | "asking" | "done">("hidden");
  const [score, setScore] = useState<number | null>(null);
  const [comment, setComment] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(false);

  useEffect(() => {
    let active = true;
    fetch("/api/checkin")
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { ask?: boolean } | null) => {
        if (active && body?.ask) setState("asking");
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  async function post(body: object): Promise<boolean> {
    const res = await fetch("/api/checkin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).catch(() => null);
    return Boolean(res?.ok);
  }

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!score) return;
    setSending(true);
    setError(false);
    if (await post({ action: "answer", score, comment })) setState("done");
    else setError(true);
    setSending(false);
  }

  function close() {
    setState("hidden");
    // If this fails they are simply asked again another time.
    void post({ action: "close" });
  }

  if (state === "hidden") return null;

  return (
    // ph-no-capture: scores and comments never go to analytics.
    // Never while a waiver is being signed on the same page.
    <section
      aria-labelledby="checkin-heading"
      className="ph-no-capture rounded-2xl bg-card p-6 shadow-sm [body:has([data-signing-waiver])_&]:hidden"
    >
      {state === "done" ? (
        <p role="status" className="font-extrabold text-black">
          Thank you for telling us.
        </p>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="flex items-start justify-between gap-3">
            <h2 id="checkin-heading" className="text-xl font-extrabold text-black">
              {CHECKIN_QUESTION}
            </h2>
            <button
              type="button"
              onClick={close}
              aria-label="Close this question"
              className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-mid hover:text-blue"
            >
              <X className="h-5 w-5" aria-hidden />
            </button>
          </div>
          <p className="text-sm text-mid">This is about the website and app, not our sessions.</p>
          <fieldset className="grid grid-cols-5 gap-1 sm:gap-2">
            <legend className="sr-only">{CHECKIN_QUESTION}</legend>
            {CHECKIN_FACES.map((face) => {
              const Icon = ICONS[face.score];
              return (
                <label
                  key={face.score}
                  className={`flex cursor-pointer flex-col items-center gap-1 rounded-xl border-2 px-1 py-3 text-center text-xs font-bold text-black has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-blue ${
                    score === face.score ? "border-blue bg-blue-pale" : "border-transparent hover:bg-blue-pale"
                  }`}
                >
                  <input
                    type="radio"
                    name="checkin-score"
                    value={face.score}
                    checked={score === face.score}
                    onChange={() => setScore(face.score)}
                    className="sr-only"
                  />
                  <Icon className="h-8 w-8 text-blue" aria-hidden />
                  {face.label}
                </label>
              );
            })}
          </fieldset>
          {score !== null && (
            <>
              <div>
                <Label htmlFor="checkin-comment">Anything to add about the website or app? (optional)</Label>
                <Textarea
                  id="checkin-comment"
                  rows={3}
                  maxLength={CHECKIN_COMMENT_MAX}
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                  className="mt-1 border-muted"
                />
              </div>
              {error && <ErrorNote>We couldn&apos;t save that. Please try again.</ErrorNote>}
              <Button type="submit" disabled={sending}>
                {sending ? "Sending…" : "Send"}
              </Button>
            </>
          )}
        </form>
      )}
    </section>
  );
}
