// Both transfer POST handlers re-list targets before calling their service-only RPC.
// Price is retained, so only the original code's dates can be offered.
export type TransferDiscount = {
  discount_code_id: string | null;
  discount: { occurrence_ids: string[] | null } | null;
};

export function transferDiscountDates(row: TransferDiscount): string[] | null {
  if (row.discount_code_id === null) return null;
  if (row.discount?.occurrence_ids === undefined) throw new Error("Missing transfer discount");
  return row.discount.occurrence_ids;
}
