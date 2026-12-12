// Request shapes for the staff messaging routes. Kept apart from message-core so zod never reaches a
// client bundle (the composer imports message-core for limits).
import { z } from "zod";
import { BODY_MAX, BOOKING_STATUSES, SUBJECT_MAX } from "@/lib/message-core";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-31.");
const ids = z.array(z.string().uuid()).max(50);

/** Mirrors the keys mem_message_custom_audience reads; unknown keys are refused so a typo never
 *  silently widens a group. */
export const customFiltersSchema = z
  .object({
    offering_ids: ids.optional(),
    venue_ids: ids.optional(),
    from: day.optional(),
    to: day.optional(),
    statuses: z.array(z.enum(BOOKING_STATUSES)).min(1, "Choose at least one booking status.").optional(),
    membership: z.enum(["any", "active", "none"]).optional(),
    has_credit: z.boolean().optional(),
    emergency_contact_missing: z.boolean().optional(),
    not_booked_since: day.optional(),
    exclude_message_ids: ids.optional(),
  })
  .strict()
  .refine((f) => !f.from || !f.to || f.from <= f.to, "The end date is before the start date.");

export const audienceSchema = z.union([
  z.object({ type: z.enum(["occurrence", "offering", "account", "segment"]), id: z.string().uuid() }),
  z.object({ type: z.literal("custom"), filters: customFiltersSchema }),
]);

// Control characters other than newline/tab have no place in a subject or body (and a CR/LF in a
// subject is how header injection starts).
const noControls = (s: string) => !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(s);

export const previewSchema = z.object({ audience: audienceSchema });

export const sendSchema = z.object({
  audience: audienceSchema,
  subject: z
    .string()
    .trim()
    .min(1, "Add a subject.")
    .max(SUBJECT_MAX, `Keep the subject to ${SUBJECT_MAX} characters.`)
    .refine((s) => !/[\r\n]/.test(s) && noControls(s), "The subject must be a single line of plain text."),
  body: z
    .string()
    .trim()
    .min(1, "Write a message.")
    .max(BODY_MAX, `Keep the message to ${BODY_MAX} characters.`)
    .refine(noControls, "The message contains characters that cannot be sent."),
  urgent: z.boolean(),
  /** Minted by the composer when the preview is shown; makes a double click or a retry send once. */
  request_id: z.string().uuid(),
  /** How many families the staff member saw in the preview. If the server now counts a different
   *  number (a booking changed in between) it refuses and asks for a fresh preview. */
  expected_count: z.number().int().min(0),
});
