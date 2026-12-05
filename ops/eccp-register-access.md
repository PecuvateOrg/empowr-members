# Coach register access

## Delivery state

This implements the Members side of the assigned-session register connection described in ECCP PR #128. It reuses the existing occurrence, course-date and private register screens, their check-in buttons, waiver/safety information, walk-in payments, private guest QR and private-door additions. No participant/booking copies, new Supabase project or coach Members account is introduced.

**Keep `MEMBERS_ECCP_REGISTERS_ENABLED=false`.** The EFN dashboard must implement the service endpoints below, the database maintainer must dry-run/apply `ops/sql/members-eccp-register-access.sql` to the existing database, and the complete flow must be tested before enabling. This repository cannot implement EFN's assignment storage, handoff issuance or school headcounts. The public EFN hub is not that backend.

## Runtime settings

- `MEMBERS_ECCP_REGISTERS_ENABLED=true` enables the scoped connection. Unset/false refuses coach grants while existing Members staff access remains unchanged.
- `MEMBERS_EFN_REGISTER_SECRET`: a new dedicated server-to-server secret (at least 32 characters), configured by maintainers on Members and EFN. Do not reuse a general EFN staff credential, put the secret in a browser or request a maintainer's credentials.
- ECCP's fixed form destination is `POST /api/integrations/eccp/register/open`. The existing `ECCP_REGISTERS_ENABLED` flag must remain off until both backends are ready.

## EFN dashboard contract required

Use `/api/members/v1/register-grants/{exchange|validate|revoke}` on the existing EFN dashboard origin. All are POST, require `Authorization: Bearer <MEMBERS_EFN_REGISTER_SECRET>`, return no-store responses, and refuse general coach/staff keys. Never log request bodies or token values.

### Exchange

Input `{ code, audience: "members-register" }`. The code comes from ECCP's existing proposed `/api/eccp/v1/shifts/:taskId/register/handoff` endpoint. It is random (at least 32 bytes), base64url, at most 512 characters, single-use and valid for no more than 60 seconds. Atomically consume it and recheck the accepted live coach assignment, cover status, source mapping and cancellation. Refuse a code intended for a different audience. On success return:

```json
{
  "schemaVersion": 1,
  "grantId": "<grant UUID>",
  "coachId": "<ECCP coach UUID>",
  "sourceKey": "occurrence:<Members occurrence UUID>",
  "expiresAt": "<fixed ISO timestamp, at most 12 hours from issuance>",
  "token": "<new random base64url session token, at least 32 bytes>"
}
```

Store only token hashes. Bind the grant to one assignment, exact source and date. Other source formats are `private-booking:<uuid>` and `course-run:<uuid>:<YYYY-MM-DD>`, exactly as in the existing schedule feed. Do not derive a source from a title/time/venue. Unknown/unmapped sources are unavailable, not count-only fallbacks.

Members accepts the handoff only from the exact ECCP origin and only as a form POST. It stores the returned token as `__Host-members_eccp_register` (HttpOnly, Secure, host-only, SameSite Lax, path `/`) and redirects to the clean `/coach-register` URL. No token is placed in a URL or browser-readable storage. It never establishes a broad Members or Supabase Auth session.

### Validate

Input `{ token, audience: "members-register" }`. Return the same envelope without `token` only while the grant is valid. Recheck the current coach assignment, accepted status, withdrawn/replaced cover, session status and source mapping every time. Never extend the original `expiresAt` during validation. Refuse expired, revoked, unknown, wrong-audience or no-longer-authorised grants. Bind the grant to the originating ECCP session or revoke its grants on ECCP logout; this backend/session binding is a release requirement, not implemented by the Members client.

Members validates on **every** register read, participant search, check-in and door-payment operation without authorization caching. It also verifies the authoritative Members source's current status, the specific booking/place belongs to it, and the exact course date. A backend failure fails closed. An existing Members staff login retains its existing permissions; a coach grant never changes `getAuthedAdmin`, `getAuthedCheckinStaff`, message sending or the allowlists.

### Revoke

Input `{ token, audience: "members-register" }`. Revoke the grant, idempotently, and return `{ ok: true }`. The Close register access action requests this and clears the local cookie. If the backend is unavailable, local closure still clears the cookie; remote revocation must be verified before release. Assignment revocation must make subsequent validations fail independently of this logout call.

## Walk-ins (decided 2026-12-05)

Coaches cannot add walk-ins. The walk-in panel searches every member's name and date of birth and charges the chosen member's account, which is wider than one session's register. On the coach register the panel is hidden, and `participants/search` and `walk-ins` refuse a coach grant with 403. New arrivals book through the session's door QR, or Members staff add them. On private bookings, the door search returns nothing for a coach, and a coach may add paid places only on the host's own account (the birthday QR flow), never another family's skaters. `mem_eccp_hold_walk_in` stays in the database unused.

## Reuse and attribution

- Private check-in page content is factored into `PrivateRegisterView`, used by the existing door route and coach route. Admin-only guest reconciliation is disabled in the coach view.
- Occurrences reuse `RegisterView`. Coaches cannot release payment holds, replace attendees, transfer bookings or undo ordinary/course check-ins; those remain under their existing staff/admin gates. Private-place undo remains part of the existing door process, with coach scope and audit attribution.
- Run-based offerings reuse `FoundationRegisterView`, fixed to the grant date with no navigation to other dates. The shared SQL course check-in function is generalised to the same weekly `per_run` schedule already emitted by the integration feed; no alternate enrolment or attendance table is created.
- Walk-in and private door payments use the existing pricing, capacity, waiver, departure-consent, Stripe and webhook pipeline. The existing private QR distinguishes joining already-paid guest places from paying for extra places. Payment success does not automatically mark someone attended. Refresh the original register and check the confirmed booking in.
- `mem_eccp_record_checkin` writes the original attendance/place records and audit row together. `mem_eccp_hold_private_topup` delegates to the original holding/pricing RPC and atomically attributes its coach. `mem_eccp_hold_walk_in` delegates to the existing occurrence door hold and records the coach and grant for every held booking in the same transaction. ECCP coach UUIDs are stored in explicit coach columns/audit records, not left in Members auth-user columns. General Members staff attribution is unchanged.
- The source/target boundary is enforced both in application access checks and the attendance RPC. These RPCs are service-role-only; anon and authenticated users cannot invoke them directly.
- School/external expected and actual counts remain EFN-owned, as specified in ECCP PR #128. This change does not create another named register or implement that unavailable backend.

## Validation and release

Local suites added: `verify:eccp-register-access`, `verify:eccp-register-server`, `verify:eccp-register-routes`, `verify:eccp-register-sql`. They exercise handoff origin/schema/expiry, live assignment revalidation, exact source/date/place boundaries, cancellations, fail-closed outages, staff compatibility, waiver gates, idempotent attendance, audit attribution, existing private-topup delegation and database permissions. SQL tests use a reduced fixture, not the private production schema ledger; maintainer dry-run against the full schema remains required.

The code stays disabled until:

1. EFN implements both the ECCP API contract in PR #128 and the Members grant endpoints above, including issuance, atomic one-time exchange, live checks, expiry, logout/session binding and audit.
2. The database maintainer dry-runs and applies the proposed SQL through the existing migration workflow, checking existing attendance/top-up constraints and permissions. Do not apply this SQL manually from a coach account.
3. GitHub verification passes with the repository's private booking-package access. A local install without that package cannot substantiate a full production build.
4. Run browser/end-to-end checks for assigned head/assistant/cover coaches, every supported booking kind and course/camp schedule, guest QR, successful/failed/full-capacity door payment, wrong session/place/date, revoked assignment, cancelled session, expired/replayed grant, logout, backend outage and normal Members staff workflows. Confirm there is no cross-session data or action access.
5. Separately verify school term count persistence, revisions, zero versus unrecorded and expected/actual term totals in EFN/ECCP, then enable the flags together.

Ticket-QR lookup under the existing `/checkin/:bookingId` route remains available to the normal Members door team. The ECCP coach entry point is the assigned session's register; do not describe this change as adding a new ticket-scanning login bridge.
