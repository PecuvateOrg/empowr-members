import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuthedAdmin } from "@/lib/admin";
import { createServiceClient } from "@/lib/supabase/service";
import { discountSchema } from "@/lib/discounts";

export async function GET(request: Request) {
  if (!(await getAuthedAdmin())) return NextResponse.json({ error: "Not authorised" }, { status: 401 });
  const service = createServiceClient();
  const offering = new URL(request.url).searchParams.get("offering");
  if (offering !== null) {
    if (!z.string().uuid().safeParse(offering).success) return NextResponse.json({ error: "Invalid session type." }, { status: 400 });
    const session = await service.from("mem_offerings").select("id").eq("id", offering)
      .eq("active", true).eq("enrolment_scope", "per_occurrence").maybeSingle();
    if (session.error) return NextResponse.json({ error: "Could not check the session type." }, { status: 500 });
    if (!session.data) return NextResponse.json({ error: "Choose a session booked by date." }, { status: 400 });
    const { data, error } = await service.from("mem_occurrences").select("id,starts_at")
      .eq("offering_id", offering).eq("status", "scheduled").gt("starts_at", new Date().toISOString())
      .order("starts_at").order("id");
    if (error) return NextResponse.json({ error: "Could not load dates." }, { status: 500 });
    return NextResponse.json({ dates: data });
  }
  const [codes, offerings] = await Promise.all([
    service.from("mem_discount_codes").select("id,code,kind,value,offering_id,occurrence_ids,expires_at,active,created_at").order("created_at", { ascending: false }),
    service.from("mem_offerings").select("id,title,active,enrolment_scope").order("title"),
  ]);
  if (codes.error || offerings.error) {
    console.error("discount admin read failed", codes.error ?? offerings.error);
    return NextResponse.json({ error: "Could not load discount codes. Please try again." }, { status: 500 });
  }
  return NextResponse.json({ discounts: codes.data, offerings: offerings.data });
}

export async function POST(request: Request) {
  if (!(await getAuthedAdmin())) return NextResponse.json({ error: "Not authorised" }, { status: 401 });
  const parsed = discountSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, { status: 400 });
  const service = createServiceClient();
  if (parsed.data.offering_id) {
    const { data, error } = await service.from("mem_offerings").select("id,enrolment_scope").eq("id", parsed.data.offering_id).eq("active", true).maybeSingle();
    if (error) return NextResponse.json({ error: "Could not check the session type." }, { status: 500 });
    if (!data) return NextResponse.json({ error: "Choose an active session type." }, { status: 400 });
    if (parsed.data.occurrence_ids && data.enrolment_scope !== "per_occurrence") {
      return NextResponse.json({ error: "Choose a session booked by date. Courses are booked as a whole." }, { status: 400 });
    }
  }
  const ids = parsed.data.occurrence_ids;
  if (ids) {
    const { data, error } = await service.from("mem_occurrences").select("id")
      .eq("offering_id", parsed.data.offering_id!).eq("status", "scheduled")
      .gt("starts_at", new Date().toISOString()).in("id", ids);
    if (error) return NextResponse.json({ error: "Could not verify dates." }, { status: 500 });
    if (data.length !== ids.length) return NextResponse.json({ error: "Choose upcoming dates of the selected session type." }, { status: 400 });
  }
  const { data, error } = await service.from("mem_discount_codes").insert(parsed.data).select().single();
  if (error) {
    if (error.code === "23505") return NextResponse.json({ error: "That discount code already exists." }, { status: 409 });
    console.error("discount create failed", error);
    return NextResponse.json({ error: "Could not create the discount code." }, { status: 500 });
  }
  return NextResponse.json({ discount: data }, { status: 201 });
}

export async function PATCH(request: Request) {
  if (!(await getAuthedAdmin())) return NextResponse.json({ error: "Not authorised" }, { status: 401 });
  const parsed = z.object({ id: z.string().uuid(), active: z.boolean() }).strict().safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid discount update" }, { status: 400 });
  const { data, error } = await createServiceClient().from("mem_discount_codes")
    .update({ active: parsed.data.active }).eq("id", parsed.data.id).select().maybeSingle();
  if (error) return NextResponse.json({ error: "Could not update the discount code." }, { status: 500 });
  if (!data) return NextResponse.json({ error: "Discount code not found." }, { status: 404 });
  return NextResponse.json({ discount: data });
}
