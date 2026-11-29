# ECCP schedule integration — draft v1

GET /api/integrations/eccp/schedule requires a dedicated server-side Bearer credential (MEMBERS_ECCP_SCHEDULE_SECRET, minimum 32 characters). Never expose it to browsers or logs. Responses are no-store and contain no member records.

Start at offset 0. Collect pages using next_offset and the original snapshot_version. Validate schema_version, total, offsets, unique source keys and identical snapshot_version on every page. A complete response means the final page, not that previous pages were collected or that the database was read transactionally. Reject all pages on any error, inconsistent metadata, duplicate key, 409 or 503; retain last known good state. Do not apply partial pages.

Occurrence keys are occurrence:<id>; course keys are course-run:<id>:<YYYY-MM-DD>. Course dates use the existing weekly attendance expansion and Europe/London conversion. A changed occurrence time retains its key. A changed course date may have a new key. Active offerings only; ended sessions are omitted.

ECCP must upsert only source-owned sessions, retain assignments and audit history, mark explicit cancellations without deleting records, and flag changed times/venues for management review and coach notification. Missing keys are not proof of cancellation: they may be elapsed, deleted, deactivated or affected by concurrent database changes. Flag future missing sessions for management review only after repeated complete successful snapshots; never automatically delete assignments or historical records. Never infer a replacement course date or transfer assignments without approval.

The current feed uses separate paginated reads, not transactionally isolated snapshots. Cross-page content hashing detects changed payloads but cannot prove database-wide atomicity. Automated destructive reconciliation is prohibited. Future horizon, exclusion handling, deployment credentials, downstream verification and end-to-end testing remain release gates. Keep both integrations disabled in production until approved.

## Private bookings

`MEMBERS_ECCP_PRIVATE_BOOKINGS_ENABLED=true` adds private bookings to the same authenticated snapshot. Leave it unset until the EFN dashboard consumer is verified in staging. The `private-booking:<id>` prefix identifies this source. The booking UUID stays stable across reschedules and also fills the v1 `offering_id` field for this source. EFN must treat each booking as its own series and must skip any catalogue lookup for this field.

Confirmed birthday parties and private coaching bookings of either size appear as scheduled, regardless of how they were booked. Blocks, pending payments and unsupported booking kinds are excluded. Titles are fixed by booking kind. The feed selects only the booking ID, kind, status, times and venue.

A cancelled row is a cancellation marker for an existing key. EFN must ignore unmatched private cancellation markers, since Members also gives expired or abandoned payment holds the cancelled status. Reconcile matched cancellations in place so active work is withdrawn and staffing history remains available. Apply time and venue changes to the same key and use EFN's existing review and notification workflow for staffed sessions.

Before enabling, verify that EFN accepts the new prefix, backfills and replays without duplicates, keeps assignments on reschedule, ignores unmatched cancellations, and preserves state on invalid or incomplete snapshots. Check unassigned sessions and cancelled history through the existing ECCP Staffing view. No Members migration is needed for this feed change. Any EFN schema change requires maintainer approval before merge.
