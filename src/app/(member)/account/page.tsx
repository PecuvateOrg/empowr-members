import { shopOrdersEnabled } from "@/lib/shop-orders-server";
import { redirect } from "next/navigation";
import type { Metadata } from "next";
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { getAuthedAccount } from "@/lib/auth";
import { pendingPartyInvite } from "@/lib/party-invite-server";
import { ContactRelationshipBanner } from "@/components/account/ContactRelationshipBanner";
import { checkWaivers, suggestEmergencyContact } from "@/lib/waivers";
import type { Participant } from "@/lib/types";
import { ProfileForm } from "@/components/account/ProfileForm";
import { HouseholdManager } from "@/components/account/HouseholdManager";
import { FormNotice } from "@/components/ui/form";
import { PasskeyNudge } from "@/components/account/PasskeyNudge";
import { PasskeyManager } from "@/components/account/PasskeyManager";
import { passkeysEnabled } from "@/lib/auth-providers";
import { InstallAppCard } from "@/components/messaging/InstallAppCard";
import { CheckinCard } from "@/components/feedback/CheckinCard";
import { ALERTS_HEADLINE, PushAlerts } from "@/components/messaging/PushAlerts";

export const metadata: Metadata = { title: "Your account — Empowr Members" };

export default async function AccountPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const authed = await getAuthedAccount();
  if (!authed) redirect("/login");

  // Middleware forwards an auth error here when it bounces an already
  // signed-in member off /login — typically a dead or already-used email link.
  // Without this the page renders normally and the failure is invisible.
  const { error } = await searchParams;

  const supabase = await createClient();
  // A genuinely empty household renders the "add someone" prompt. A failed
  // read would render the same thing, so it has to throw rather than make
  // a member's children look deleted.
  const { data: participants, error: householdError } = await supabase
    .from("mem_participants")
    .select("*")
    .eq("account_id", authed.account.id)
    .order("created_at", { ascending: true });
  if (householdError) {
    console.error("household read failed", authed.account.id, householdError);
    throw new Error("household_read_failed");
  }
  const household = (participants ?? []) as Participant[];

  // Who still needs a waiver, via the same checkWaivers() every gate uses.
  // Surfaced here because the account page is where a household is built,
  // and until 2026-09-03 the waiver was only ever mentioned at the point it
  // blocked something — so the first a member heard of it was a refusal.
  const waiverStatuses = await checkWaivers(
    authed.user.email ?? "",
    household
  );
  const unsignedParticipantIds = waiverStatuses
    .filter((s) => !s.signed)
    .map((s) => s.participantId);

  // Offered as a default when the account holder adds THEMSELVES. Null
  // whenever there is nothing safe to suggest — see suggestEmergencyContact,
  // which refuses to hand back the account holder's own details.
  const partyInvite = await pendingPartyInvite(authed.account.id);

  const suggestedContact = await suggestEmergencyContact({
    email: authed.user.email ?? "",
    name: authed.account.name,
    phone: authed.account.phone,
  });

  return (
    <main className="mx-auto max-w-4xl space-y-8 px-4 py-10 sm:px-6">
      <ContactRelationshipBanner />
      <div>
        <h1 className="text-3xl font-black tracking-tight text-black">
          Your account
        </h1>
        <p className="mt-1 text-mid">
          Your details and the people in your household who take part.
        </p>
      </div>

      {partyInvite && (
        <section className="rounded-2xl border-2 border-blue bg-card p-6 shadow-sm">
          <h2 className="text-xl font-extrabold text-black">Finish your party registration</h2>
          <p className="mt-1 text-sm text-mid">
            You opened {partyInvite.hostFirstName}&apos;s party invitation ({partyInvite.when}), but
            nobody from your account is registered for it yet. Adding a skater here does not register
            them for the party.
          </p>
          <Link
            href={partyInvite.href}
            className="mt-4 inline-block rounded-full bg-blue px-6 py-3 font-extrabold text-white"
          >
            Back to the party invitation
          </Link>
        </section>
      )}

      {/* Not while they are part-way through registering for a party. */}
      {!partyInvite && <CheckinCard />}

      {passkeysEnabled && <PasskeyNudge />}

      {error && (
        <FormNotice tone="error">
          {error} You are still signed in with the account shown below.
        </FormNotice>
      )}

      <section id="household" className="rounded-2xl bg-card p-6 shadow-sm sm:p-8">
        <h2 className="text-xl font-extrabold text-black">Your household</h2>
        <p className="mt-1 text-sm text-mid">
          Add the people who take part in sessions — you&apos;ll pick from
          this list when booking. Age eligibility is worked out from date of
          birth.
        </p>
        <div className="mt-5">
          <HouseholdManager
            initialParticipants={household}
            initialUnsignedIds={unsignedParticipantIds}
            accountName={authed.account.name}
            accountPhone={authed.account.phone}
            suggestedContact={suggestedContact}
          />
        </div>
      </section>

      {shopOrdersEnabled() && <section className="rounded-2xl bg-card p-6 shadow-sm sm:p-8">
        <h2 className="text-xl font-extrabold text-black">Your shop purchases</h2>
        <p className="mt-1 text-sm text-mid">See the items you’ve bought from the Empowr shop and their order status.</p>
        <Link href="/account/shop-orders" className="mt-4 inline-block font-bold text-blue">My shop orders</Link>
      </section>}

      <section className="rounded-2xl bg-card p-6 shadow-sm sm:p-8">
        <h2 className="text-xl font-extrabold text-black">Your details</h2>
        <p className="mt-1 text-sm text-mid">
          Signed in as <strong>{authed.user.email}</strong>
        </p>
        <div className="mt-5">
          <ProfileForm account={authed.account} />
        </div>
      </section>

      {passkeysEnabled && (
        <section id="passkeys" className="rounded-2xl bg-card p-6 shadow-sm sm:p-8">
          <h2 className="text-xl font-extrabold text-black">Passkeys</h2>
          <p className="mt-1 text-sm text-mid">
            Sign in with your face, fingerprint or device PIN instead of an
            emailed code. A passkey stays on your device and can&apos;t be phished.
          </p>
          <div className="mt-5">
            <PasskeyManager />
          </div>
        </section>
      )}

      <section id="install" className="rounded-2xl bg-card p-6 shadow-sm sm:p-8">
        <h2 className="text-xl font-extrabold text-black">Get the Empowr app</h2>
        <p className="mt-1 text-sm text-mid">
          Put Empowr on your home screen: your bookings and tickets one tap away.
        </p>
        <div className="mt-5">
          <InstallAppCard />
        </div>
      </section>

      <section id="alerts"className="rounded-2xl bg-card p-6 shadow-sm sm:p-8">
        <h2 className="text-xl font-extrabold text-black">{ALERTS_HEADLINE}</h2>
        <div className="mt-3">
          <PushAlerts />
        </div>
        <p className="mt-4 text-sm text-mid">
          Updates from us about your bookings are always in your{" "}
          <Link href="/messages" className="font-bold text-black underline underline-offset-2 hover:text-blue">
            Notifications
          </Link>{" "}
          and in your email.
        </p>
      </section>

      <section
        id="delete"
        aria-labelledby="danger-zone-heading"
        className="rounded-2xl border-2 border-red bg-card p-6 shadow-sm sm:p-8"
      >
        <h2 id="danger-zone-heading" className="text-xl font-extrabold text-red-dark">
          Danger zone
        </h2>
        <p className="mt-1 text-sm text-mid">
          Deleting your account is permanent and cannot be undone. You&apos;ll
          see exactly what it would mean before you decide — nothing changes
          until you confirm.
        </p>
        <Link
          href="/account/delete"
          className="mt-4 inline-flex min-h-11 items-center rounded-lg bg-red-soft px-4 font-bold text-red-dark hover:bg-red hover:text-white"
        >
          Delete my account
        </Link>
      </section>
    </main>
  );
}
