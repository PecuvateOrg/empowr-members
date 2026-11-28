// Adding and editing session dates. Called by /api/admin/occurrences(/[id]) and the AI tools
// (lib/mcp/tools.ts); returns the HTTP response the screen has always had.
import "server-only";
import { NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { revalidateCatalogue } from "@/lib/revalidate";
import type { OccurrenceInput } from "@/lib/validation";
import { privateClashRefusal } from "@/lib/private-bookings-server";

// Free subscriber entry is for event dates only. An unknown offering is a
// validation error, not a server error.
async function subscriberGiftRefusal(
  service: ReturnType<typeof createServiceClient>, data: OccurrenceInput
): Promise<NextResponse | null> {
  if (!data.free_for_subscribers) return null;
  const { data: offering, error } = await service.from("mem_offerings").select("type").eq("id", data.offering_id).maybeSingle();
  if (error) return NextResponse.json({ error: "Could not check the event type." }, { status: 500 });
  if (!offering) return NextResponse.json({ error: "That session type no longer exists." }, { status: 400 });
  if (offering.type !== "event" || data.course_run_id) return NextResponse.json({ error: "Free subscriber entry is available for event dates only." }, { status: 400 });
  return null;
}

export async function createOccurrence(input: OccurrenceInput): Promise<NextResponse> {
  const parsed = { data: input };
  if (new Date(parsed.data.ends_at) <= new Date(parsed.data.starts_at)) {
    return NextResponse.json(
      { error: "End time must be after the start time." },
      { status: 400 }
    );
  }

  const service = createServiceClient();
  const giftRefusal = await subscriberGiftRefusal(service, parsed.data);
  if (giftRefusal) return giftRefusal;
  const clash = await privateClashRefusal(service, parsed.data);
  if (clash) return NextResponse.json({ error: clash.error }, { status: clash.status });

  const { data, error } = await service
    .from("mem_occurrences")
    .insert({ ...parsed.data, course_run_id: parsed.data.course_run_id ?? null })
    .select()
    .single();
  if (error) {
    console.error("admin occurrence create failed", error);
    return NextResponse.json(
      { error: "Could not create the date — please try again." },
      { status: 500 }
    );
  }

  await revalidateCatalogue("occurrence created");
  return NextResponse.json({ occurrence: data }, { status: 201 });
}

export async function updateOccurrence(id: string, input: OccurrenceInput): Promise<NextResponse> {
  const parsed = { data: input };
  if (new Date(parsed.data.ends_at) <= new Date(parsed.data.starts_at)) {
    return NextResponse.json(
      { error: "End time must be after the start time." },
      { status: 400 }
    );
  }

  const service = createServiceClient();
  const giftRefusal = await subscriberGiftRefusal(service, parsed.data);
  if (giftRefusal) return giftRefusal;
  const clash = await privateClashRefusal(service, parsed.data);
  if (clash) return NextResponse.json({ error: clash.error }, { status: clash.status });

  const { data, error } = await service
    .from("mem_occurrences")
    .update({
      ...parsed.data,
      course_run_id: parsed.data.course_run_id ?? null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", id)
    .select()
    .maybeSingle();
  if (error) {
    console.error("admin occurrence update failed", id, error);
    return NextResponse.json(
      { error: "Could not save this date — please try again." },
      { status: 500 }
    );
  }
  if (!data) {
    return NextResponse.json({ error: "Occurrence not found" }, { status: 404 });
  }

  await revalidateCatalogue("occurrence updated");
  return NextResponse.json({ occurrence: data });
}
