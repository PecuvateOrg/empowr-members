import { NextResponse } from "next/server";
import { getAuthedAccount } from "@/lib/auth";
import { createServiceClient } from "@/lib/supabase/service";
import { bookingBasketSchema } from "@/lib/validation";
import { discountForPlace, type Discount } from "@/lib/discounts";

type Target = { free_for_subscribers?: boolean; price_pence?: number | null; offering: {
  id: string; type: string; price_pence: number; early_bird_price_pence: number | null; active: boolean;
} };

export async function POST(request: Request) {
  const authed = await getAuthedAccount();
  if (!authed) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const parsed = bookingBasketSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success || !parsed.data.discount_code) return NextResponse.json({ error: "Enter a discount code and add a session to your basket." }, { status: 400 });
  const service = createServiceClient();
  const { data, error } = await service.from("mem_discount_codes").select("id,code,kind,value,offering_id,occurrence_ids,expires_at,active")
    .eq("code", parsed.data.discount_code).maybeSingle();
  if (error) return NextResponse.json({ error: "Could not check this code. Please try again." }, { status: 500 });
  const discount = data as Required<Discount> | null;
  if (!discount || !discount.active || (discount.expires_at && Date.parse(discount.expires_at) <= Date.now())) {
    return NextResponse.json({ error: "This code is invalid, paused or expired." }, { status: 400 });
  }
  let subtotal = 0;
  let savings = 0;
  for (const item of parsed.data.items) {
    const occurrence = !!item.occurrence_id;
    const { data: row, error: targetError } = await service.from(occurrence ? "mem_occurrences" : "mem_course_runs")
      .select(`${occurrence ? "free_for_subscribers," : "price_pence,"}offering:mem_offerings(id,type,price_pence,early_bird_price_pence,active)`)
      .eq("id", (item.occurrence_id ?? item.course_run_id)!).maybeSingle();
    if (targetError) return NextResponse.json({ error: "Could not check session prices. Please try again." }, { status: 500 });
    const target = row as unknown as Target | null;
    if (!target?.offering?.active) return NextResponse.json({ error: "A session in your basket is no longer available." }, { status: 409 });
    const price = item.early_bird ? target.offering.early_bird_price_pence : target.price_pence ?? target.offering.price_pence;
    if (price === null) return NextResponse.json({ error: "Choose a standard ticket before applying this code." }, { status: 409 });
    let subscribed = new Set<string>();
    if (occurrence && target.free_for_subscribers && target.offering.type === "event") {
      const { data: memberships, error: membershipError } = await service.from("mem_memberships")
        .select("participant_id").eq("account_id", authed.account.id).eq("status", "active");
      if (membershipError) return NextResponse.json({ error: "Could not check subscriber tickets. Please try again." }, { status: 500 });
      subscribed = new Set((memberships ?? []).map(m => m.participant_id as string));
    }
    const gifts = item.participant_ids.filter(id => occurrence && target.free_for_subscribers && target.offering.type === "event" && subscribed.has(id));
    const expected = item.subscriber_gift_ids ?? [];
    if (gifts.length !== expected.length || gifts.some(id => !expected.includes(id))) {
      return NextResponse.json({ error: "Subscriber eligibility has changed. Edit this session in your basket first." }, { status: 409 });
    }
    if (gifts.length && item.early_bird) {
      return NextResponse.json({ error: "Subscriber places are free, so they can't use an early-bird ticket. Choose a standard ticket for them." }, { status: 409 });
    }
    const paidPlaces = item.participant_ids.length - gifts.length;
    subtotal += price * paidPlaces;
    savings += discountForPlace(price, target.offering.id, discount, item.occurrence_id) * paidPlaces;
  }
  if (!savings) return NextResponse.json({ error: "This code does not apply to the sessions in your basket." }, { status: 400 });
  const total = subtotal - savings;
  if (total > 0 && total < 30) return NextResponse.json({ error: "This code leaves less than the 30p minimum payment. Add another place or remove the code." }, { status: 400 });
  return NextResponse.json({ code: discount.code, subtotal_pence: subtotal, discount_pence: savings, total_pence: total });
}
