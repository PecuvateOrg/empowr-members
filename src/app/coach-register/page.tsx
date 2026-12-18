import Link from "next/link";
import { CheckInGuide } from "@/components/guides/CheckInGuide";
import { currentEccpRegister } from "@/lib/eccp-register";
import { ECCP_ORIGIN } from "@/lib/eccp-register-rules";
import { getRegister } from "@/lib/admin-data";
import { HafRegisterShortcut } from "@/components/admin/HafRegisterShortcut";
import { getHafRegisterUrlForOccurrence } from "@/lib/haf-register";
import { RegisterView } from "@/components/admin/RegisterView";
import { FoundationRegisterView } from "@/components/admin/FoundationRegisterView";
import { PrivateRegisterView } from "@/components/admin/PrivateRegisterView";

export const dynamic = "force-dynamic";
export const metadata = { title: "Session register — Empowr", robots: { index: false, follow: false }, referrer: "no-referrer" as const };
export default async function CoachRegisterPage({ searchParams }: { searchParams: Promise<{ guide?: string }> }) {
  const grant = await currentEccpRegister();
  const back = `${ECCP_ORIGIN}/my-shifts`;
  if (!grant) return <main className="mx-auto max-w-3xl space-y-4 px-4 py-8">
    <h1 className="text-2xl font-black">Register unavailable</h1>
    <p>Open the register again from your assigned session in the coach platform.</p>
    <Link href={back} className="font-bold text-blue underline">Back to My Shifts</Link>
  </main>;
  if ((await searchParams).guide === "1") return <CheckInGuide backHref="/coach-register" backLabel="Session register" />;
  const source = grant.source;
  return <div className="ph-no-capture">
    <div className="mx-auto flex w-full max-w-4xl flex-wrap items-center justify-between gap-3 px-4 pt-6">
      <Link href={back} className="font-bold text-blue underline">Back to My Shifts</Link>
      <form action="/api/integrations/eccp/register/signout" method="post"><button type="submit" className="min-h-11 font-bold text-blue underline">Close register access</button></form>
    </div>
    {source.kind === "private-booking" ? <PrivateRegisterView id={source.id} allowAdminActions={false} notesCoachSource={source} />
      : source.kind === "course-run" ? <FoundationRegisterView runId={source.id} date={source.date} fixedDate backHref={back} notesCoachSource={source} />
        : await occurrenceView(source, back)}
  </div>;
}
// Coaches see internal notes (safeguarding, no photo or video) read-only, scoped to the grant's session.
async function occurrenceView(source: { kind: "occurrence"; id: string }, back: string) {
  const register = await getRegister(source.id);
  const hafUrl = register ? getHafRegisterUrlForOccurrence(source.id) : null;
  return register ? <>
    {hafUrl && <div className="mx-auto w-full max-w-4xl px-4 pt-4"><HafRegisterShortcut url={hafUrl} /></div>}
    <RegisterView canReleaseHolds={false} allowWalkIns={false} register={register} backHref={back} backLabel="My Shifts" guideHref="/coach-register?guide=1" notesCoachSource={source} />
    </> : <p role="alert" className="p-6">The register is unavailable. Return to My Shifts and try again.</p>;
}
