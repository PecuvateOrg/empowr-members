import { createHash } from "node:crypto";
import { z } from "zod";
import { logCalendarFailure, syncEvent, type CalendarEvent, type CalendarTransport } from "./private-calendar";

const SOURCE = "efn-manual-staffing-v1";
const occurrenceId = z.string().min(1).max(128);
const occurrence = z.discriminatedUnion("status", [
  z.object({
    id: occurrenceId,
    status: z.literal("scheduled"),
    title: z.string().trim().min(1).max(250),
    startsAt: z.iso.datetime({ offset: true }),
    endsAt: z.iso.datetime({ offset: true }),
    venue: z.string().max(500).nullable(),
  }),
  z.object({ id: occurrenceId, status: z.literal("cancelled") }),
]);
const pageSchema = z.object({
  version: z.literal(1),
  occurrences: z.array(occurrence).max(250),
  nextCursor: z.string().min(1).max(2048).nullable(),
});

export async function syncManualStaffingCalendar(
  configuredUrl: string,
  token: string,
  transport: CalendarTransport,
  now = new Date(),
  fetchPage = fetch,
): Promise<{ synced: number; failed: number }> {
  const url = new URL(configuredUrl);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new Error("manual_staffing_calendar_invalid_url");
  }

  const desired = new Map<string, CalendarEvent | null>();
  const cursors = new Set<string>();
  let cursor: string | null = null;
  do {
    if (cursor) url.searchParams.set("cursor", cursor);
    const response = await fetchPage(url, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error("manual_staffing_calendar_feed_failed");
    const result = pageSchema.safeParse(await response.json());
    if (!result.success) throw new Error("manual_staffing_calendar_invalid_page");
    for (const row of result.data.occurrences) {
      const id = `efn${createHash("sha256").update(row.id).digest("hex")}`;
      if (desired.has(id)) throw new Error("manual_staffing_calendar_duplicate_id");
      if (row.status === "cancelled") {
        desired.set(id, null);
        continue;
      }
      const start = new Date(row.startsAt);
      const end = new Date(row.endsAt);
      if (!(end > start)) throw new Error("manual_staffing_calendar_invalid_times");
      desired.set(id, {
        id,
        status: "confirmed",
        summary: row.title,
        description: "Manage this session in ECCP Staffing.",
        location: row.venue ?? "",
        start: { dateTime: start.toISOString(), timeZone: "Europe/London" },
        end: { dateTime: end.toISOString(), timeZone: "Europe/London" },
        reminders: { useDefault: false },
        extendedProperties: { private: { source: SOURCE } },
      });
    }
    cursor = result.data.nextCursor;
    if (cursor) {
      if (cursors.has(cursor) || cursors.size >= 99) throw new Error("manual_staffing_calendar_invalid_cursor");
      cursors.add(cursor);
    }
  } while (cursor);

  // Apply only after the complete feed validates. Missing rows never imply cancellations.
  const work = [...desired];
  const offset = work.length ? Math.floor(now.getTime() / 300_000) % work.length : 0;
  const ordered = [...work.slice(offset), ...work.slice(0, offset)];
  let index = 0;
  let synced = 0;
  let failed = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (index < ordered.length) {
      const [id, event] = ordered[index++];
      try {
        await syncEvent(id, SOURCE, event, transport);
        synced++;
      } catch (error) {
        failed++;
        logCalendarFailure(id, error);
      }
    }
  }));
  return { synced, failed };
}
