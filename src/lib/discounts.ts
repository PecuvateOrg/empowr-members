import { z } from "zod";

export const discountCodeSchema = z.string().trim().toUpperCase().min(3).max(40)
  .regex(/^[A-Z0-9_-]+$/, "Use letters, numbers, hyphens or underscores");

export const discountSchema = z.object({
  code: discountCodeSchema,
  kind: z.enum(["percentage", "fixed", "set_price"]),
  value: z.number().int().positive().max(100000000),
  offering_id: z.string().uuid().nullable(),
  occurrence_ids: z.array(z.string().uuid().toLowerCase()).min(1).max(100).nullable().optional(),
  expires_at: z.string().datetime({ offset: true }).nullable(),
}).superRefine((value, ctx) => {
  if (value.kind === "set_price" && !value.offering_id) {
    ctx.addIssue({ code: "custom", path: ["offering_id"], message: "Choose a session type for a set ticket price." });
  }
  const ids = value.occurrence_ids;
  if (ids && (!value.offering_id || new Set(ids).size !== ids.length)) {
    ctx.addIssue({ code: "custom", path: ["occurrence_ids"], message: "Choose distinct dates for one session type." });
  }
  if (value.kind === "percentage" && value.value > 100) {
    ctx.addIssue({ code: "custom", path: ["value"], message: "Percentage must be between 1 and 100" });
  }
  if (value.expires_at && Date.parse(value.expires_at) <= Date.now()) {
    ctx.addIssue({ code: "custom", path: ["expires_at"], message: "Expiry must be in the future" });
  }
});

export type Discount = z.infer<typeof discountSchema> & {
  id: string;
  active: boolean;
  created_at: string;
};

/** Fixed discounts apply per participant-place, never to unrelated items. */
export function discountForPlace(price: number, offeringId: string, discount: Pick<Discount, "kind" | "value" | "offering_id"> & { occurrence_ids: string[] | null }, occurrenceId: string | null | undefined): number {
  if (!Number.isSafeInteger(price) || price < 0) throw new Error("Invalid price");
  if (discount.offering_id && discount.offering_id !== offeringId) return 0;
  if (discount.occurrence_ids === undefined) throw new Error("Missing discount scope");
  if (discount.occurrence_ids && (!discount.offering_id || !occurrenceId || !discount.occurrence_ids.includes(occurrenceId.toLowerCase()))) return 0;
  if (discount.kind === "set_price") return Math.max(0, price - discount.value);
  return Math.min(price, discount.kind === "percentage"
    ? Math.floor((price * discount.value + 50) / 100)
    : discount.value);
}

export type DiscountQuote = { code: string; subtotal_pence: number; discount_pence: number; total_pence: number };
