// Report a problem with the website or app, or share an idea for it. Not for sessions. Signed-in
// members only; it goes to the admin Inbox (POST /api/feedback).
import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getAuthedAccount } from "@/lib/auth";
import { FeedbackForm } from "@/components/feedback/FeedbackForm";
import { cleanPagePath, describeDevice, FEEDBACK_KINDS } from "@/lib/feedback-core";
import { links } from "@/lib/links";

export const metadata: Metadata = { title: "Problems and ideas — Empowr Members" };
export const dynamic = "force-dynamic";

export default async function FeedbackPage({
  searchParams,
}: {
  searchParams: Promise<{ type?: string; from?: string }>;
}) {
  const authed = await getAuthedAccount();
  if (!authed) redirect("/login");
  const { type, from: rawFrom } = await searchParams;
  const from = cleanPagePath(rawFrom);
  const device = describeDevice((await headers()).get("user-agent"));

  return (
    <main className="mx-auto w-full max-w-2xl space-y-6 px-4 py-10">
      <div>
        <h1 className="text-3xl font-black text-black">Problems and ideas</h1>
        <p className="mt-1 text-mid">Tell us what isn&apos;t working on the Empowr Members website or app, or what would make it better.</p>
      </div>

      <div className="space-y-2 rounded-2xl bg-blue-pale p-5 text-sm text-black">
        <p>
          <strong>This page is only for the website and app, not our sessions.</strong> For anything about a session,
          a coach or a venue, please{" "}
          <Link href="/contact" className="font-bold underline">
            contact us
          </Link>{" "}
          instead.
        </p>
        <p>
          <strong>To change or cancel a booking, or ask for a refund,</strong> go to{" "}
          <Link href="/bookings" className="font-bold underline">
            Your bookings
          </Link>
          . Sending a message here does not cancel a place.
        </p>
        <p>
          <strong>For an injury, a safeguarding worry or a complaint about a person,</strong> please don&apos;t use
          this form. Tell a session leader or email{" "}
          <a href={`mailto:${links.contactEmail}`} className="font-bold underline">
            {links.contactEmail}
          </a>
          . In an emergency, call 999.
        </p>
      </div>

      <FeedbackForm
        initialKind={FEEDBACK_KINDS.find((k) => k === type) ?? null}
        from={from}
      />

      <dl className="grid gap-x-4 gap-y-1 rounded-2xl border border-line bg-card p-5 text-sm text-mid sm:grid-cols-[auto_1fr]">
        <dt className="col-span-full mb-1 font-extrabold text-black">We also send</dt>
        <dt className="font-bold">Your name</dt>
        <dd>{authed.account.name}</dd>
        <dt className="font-bold">Your email</dt>
        <dd className="break-all">{authed.user.email}</dd>
        <dt className="font-bold">The page you came from</dt>
        <dd className="break-all">{from ?? "Not known"}</dd>
        <dt className="font-bold">Your phone or browser</dt>
        <dd>{device}</dd>
      </dl>
    </main>
  );
}
