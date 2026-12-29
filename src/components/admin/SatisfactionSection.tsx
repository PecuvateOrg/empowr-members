// The satisfaction check-in figures on /admin/analytics. ph-no-capture: scores and comments never
// go to analytics.
import { formatInTimeZone } from "date-fns-tz";
import { TIMEZONE } from "@/lib/business-rules";
import { CHECKIN_FACES, CHECKIN_QUESTION } from "@/lib/checkin-rules";
import type { CheckinSummary } from "@/lib/checkin";

const faceLabel = (score: number) => CHECKIN_FACES.find((f) => f.score === score)?.label ?? String(score);

const monthLabel = (month: string) =>
  new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });

export function SatisfactionSection({ summary }: { summary: CheckinSummary | null }) {
  return (
    <section className="ph-no-capture rounded-2xl bg-card p-5 shadow-sm sm:p-6">
      <h2 className="text-xl font-extrabold text-black">Satisfaction</h2>
      <p className="mt-1 text-sm text-mid">
        Answers to &ldquo;{CHECKIN_QUESTION}&rdquo;, scored 1 to 5. Staff are not asked or counted.
      </p>
      {!summary ? (
        <p className="mt-4 rounded-xl bg-red-soft px-4 py-3 text-sm font-semibold text-black">
          Could not load the satisfaction figures. Nothing is shown rather than a number that might be wrong.
        </p>
      ) : summary.count === 0 ? (
        <p className="mt-4 rounded-xl bg-blue-pale px-4 py-3 text-sm font-semibold text-blue-dark">No answers yet.</p>
      ) : (
        <div className="mt-4 space-y-6">
          <p className="text-mid">
            <span className="text-3xl font-black text-black">{Number(summary.average).toFixed(1)}</span> out of 5, from{" "}
            {summary.count} {summary.count === 1 ? "answer" : "answers"}
          </p>
          <ul className="space-y-2">
            {summary.faces.map((face) => {
              const pct = Math.round((face.count / summary.count) * 100);
              return (
                <li key={face.score} className="grid grid-cols-[7rem_1fr_4.5rem] items-center gap-3 text-sm">
                  <span className="font-bold text-black">{faceLabel(face.score)}</span>
                  <span className="h-2.5 overflow-hidden rounded-full bg-blue-pale" aria-hidden>
                    <span className="block h-full rounded-full bg-blue" style={{ width: `${pct}%` }} />
                  </span>
                  <span className="text-right text-mid">
                    {pct}% ({face.count})
                  </span>
                </li>
              );
            })}
          </ul>
          <div>
            <h3 className="font-extrabold text-black">By month</h3>
            <table className="mt-2 w-full text-left text-sm">
              <thead className="text-mid">
                <tr>
                  <th className="py-1">Month</th>
                  <th className="py-1 text-right">Average</th>
                  <th className="py-1 text-right">Answers</th>
                </tr>
              </thead>
              <tbody className="text-black">
                {summary.months.map((m) => (
                  <tr key={m.month} className="border-t border-line">
                    <td className="py-1">{monthLabel(m.month)}</td>
                    <td className="py-1 text-right">{Number(m.average).toFixed(1)}</td>
                    <td className="py-1 text-right">{m.count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div>
            <h3 className="font-extrabold text-black">Latest comments</h3>
            {summary.comments.length === 0 ? (
              <p className="mt-2 text-sm text-mid">No comments yet.</p>
            ) : (
              <ul className="mt-2 divide-y divide-line">
                {summary.comments.map((c) => (
                  <li key={`${c.created_at}-${c.comment}`} className="py-3">
                    <p className="text-xs font-bold text-mid">
                      {faceLabel(c.score)} · {formatInTimeZone(c.created_at, TIMEZONE, "d MMM yyyy")}
                    </p>
                    <p className="whitespace-pre-wrap text-black">{c.comment}</p>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
