import { FoundationRegisterView } from "@/components/admin/FoundationRegisterView";
import { foundationSessionDates } from "@/lib/course-attendance";
import { londonToday } from "@/lib/catalogue-filters";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getCourseRunRegister } from "@/lib/admin-data";
import { CourseRollView } from "@/components/admin/CourseRollView";

export const metadata: Metadata = { title: "Course roll — Members Admin" };
export const dynamic = "force-dynamic";

export default async function CourseRunRegisterPage({
  params,
  searchParams,
}: {
  params: Promise<{ runId: string }>;
  searchParams: Promise<{ date?: string }>;
}) {
  const { runId } = await params;
  const run = await getCourseRunRegister(runId);
  if (!run) notFound();
  const { date } = await searchParams;
  const dates = foundationSessionDates(run);
  if (date && !dates.includes(date)) notFound();
  const selected = date ?? dates.find((day) => day >= londonToday()) ?? dates.at(-1);
  if (run.offeringSlug === "beginners-foundation" && selected) {
    return <FoundationRegisterView runId={runId} date={selected} backHref="/admin/checkin" allowWalkIns />;
  }
  return <CourseRollView key={selected} run={run} dates={dates} selected={selected} backHref="/admin/checkin" />;
}
