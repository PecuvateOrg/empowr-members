import { SuggestedProducts } from "@/components/catalogue/SuggestedProducts";
import { links } from "@/lib/links";

// Existing community feedback on EELA's adult programme pages. These
// reviews are of other Empowr sessions, not of this masterclass.
const feedback = [
  { quote: "Lovely staff, lovely environment! Had a great time.", date: "May 2026" },
  { quote: "Fabulous community spirit and you learn so much at your own pace", date: "May 2026" },
];

const faqs = [
  { question: "What level do I need to be?", answer: "Check the theme and skill guidance at the top of this page before booking. For Backward Dips, you should already be comfortable rolling backwards." },
  { question: "Do I need to book more than one date?", answer: "No. Each masterclass is a standalone session. Book the date and skill you want to work on." },
  { question: "What should I bring?", answer: "Bring your own quad skates, protective gear and water. Inline skates are not permitted." },
];

export function MasterclassDetails() {
  return (
    <>
      <section className="rounded-2xl bg-card p-5 shadow-sm sm:p-6" aria-labelledby="masterclass-feedback">
        <h2 id="masterclass-feedback" className="text-xl font-extrabold text-black">What our community says</h2>
        <p className="mt-1 text-sm text-mid">Feedback from skaters at other Empowr sessions.</p>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          {feedback.map(({ quote, date }) => (
            <figure key={quote} className="rounded-xl border border-line p-4">
              <blockquote className="text-sm leading-relaxed text-mid">“{quote}”</blockquote>
              <figcaption className="mt-2 text-xs font-bold text-muted">Empowr skater · {date}</figcaption>
            </figure>
          ))}
        </div>
      </section>
      <section className="rounded-2xl bg-card p-5 shadow-sm sm:p-6" aria-labelledby="masterclass-faq">
        <h2 id="masterclass-faq" className="text-xl font-extrabold text-black">Frequently asked questions</h2>
        <div className="mt-3 divide-y divide-line">
          {faqs.map(({ question, answer }) => (
            <details key={question} className="py-3">
              <summary className="cursor-pointer text-sm font-bold text-black">{question}</summary>
              <p className="mt-2 text-sm leading-relaxed text-mid">{answer}</p>
            </details>
          ))}
        </div>
      </section>
      <div className="flow-root min-w-0 rounded-2xl bg-card px-5 pb-5 shadow-sm sm:px-6 sm:pb-6">
        <SuggestedProducts masterclass />
        <a className="mt-3 inline-block text-sm font-bold text-blue-dark underline underline-offset-4" href={links.shop}>Visit the Empowr Shop</a>
      </div>
    </>
  );
}
