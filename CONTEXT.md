# Empowr Members — Context (Layer 1)

## What This Project Does

Empowr Members is the transactional platform for Empowr CIC participants: account creation, household management (parents + children), session booking with payment, monthly memberships, credits, and self-serve cancellation. It replaces the legacy Wix booking/subscription system (empowrcic.wixsite.com — account URLs broken; rebuild decided over repair). Planned domain: **members.empowrcic.org**.

For Empowr CIC's identity, mission, programmes, and session details — read the KB, do not embed here:
`~/projects/vaults/EMPOWR CIC/` (vault root — no `KNOWLEDGE BASE/` subfolder as of the v3.0 migration) → `entities/sessions.md`, `entities/eela-programme.md`.

## Workspace Map

| Workspace | Purpose |
|---|---|
| `planning/spec/` | Product spec — scope, offering types, business rules, phases, open questions |
| `planning/architecture/` | System design — stack, data model, Supabase access patterns, Stripe flows |
| `planning/decisions/` | ADR log |
| `src/` | Next.js project root — all application code, config, and migrations; npm commands run from here |
| `ops/` | Environment variables, build config, SQL, integration contracts |

## External Services

| Service | Role | Reference |
|---|---|---|
| Supabase (`empowr-cic`, `qrdlheqnnzpasbnayalm`) | Database + Auth; `mem_` tables; shares project with waiver + EFN tables | `_config/registry/supabase.md` |
| Stripe | One-off payments (Checkout) + per-session Subscriptions (Billing). **Account `acct_1TBhN2CpJGJ55gu5` is SHARED with Empowr Heroes** — legal entity verified 2026-08-26 as Empowr CIC. Stripe fans every event to every endpoint on it, so this app positively identifies its own objects at dispatch. | `planning/architecture/`, `_config/registry/third-party-services.md` |
| Resend | Transactional email (confirmations, cancellations) | — |
| AWS Amplify (London) | Hosting, members.empowrcic.org | § Deployment |

## System Boundaries (Empowr estate)

- **EELA** (eela.empowrcic.org) — discovery/marketing layer; its session pages link into Members booking pages. This project fulfils EELA's planned "Phase 2 members backend"; EELA stays content-only.
- **Empowr Waivers** (waiver.empowrcic.org) — waiver capture. Same Supabase project: Members reads `people` / `waiver_responses` directly to gate first bookings.
- **Empowr Main Site** — nav account icon (parked branch `feat/my-account-nav`) activates at cutover.
- **Heroes** — shares the Stripe account only; no data coupling.

## Known Quirks

- The Supabase project is shared — never modify non-`mem_` tables from this project (waiver and EFN tables belong to their own apps)
- Roller Quad Camp and the All Ages Roller Disco are strictly non-refundable — enforced by the per-offering `refund_policy` flag, not global logic. **Every other active offering is `standard` as of 2026-09-02**, meaning a member can cancel it themselves up to 48h out for a card refund (Programme Policies v1.2). ⚠️ This line was briefly WRONG rather than merely imprecise: on 2026-09-01 all 10 offerings were set `non_refundable`, so the carve-out it describes did not exist for a day. Re-read the flags before trusting it
- Transfer (moving a booking to another date) is **BUILT as of 2026-09-17** — `mem_transfer_booking()` plus `POST /api/bookings/[id]/transfer`, gated on `mem_offerings.transferable`. Same offering, different date, **once per booking**, outside the same 48h window as cancellation; `per_run` courses are excluded. ⚠️ The flag is per-offering and member-facing copy is gated on it (`PolicyNotice` takes it as a prop), so a session only advertises a move when it actually allows one — re-read the flags before trusting any statement about which do. ⚠️ **Departure consent does NOT move with the booking**: those rows are keyed on `session_date` and the register reads them narrowed to the date, so the old consent is inert on the new date and the door correctly falls back to "collected in person". The member is told to give it again. Do not "fix" this by copying the consent across
- HAF-funded camp places stay external (app.holidayactivities.com) — link out, never book natively
- Child participant data (DOB, medical notes) is sensitive — privacy policy update via LegalHub is a launch gate

## Cross-Workspace Flows

- **Schedule → staffing pipeline (one pipeline, three repos):** Members `/api/integrations/eccp/schedule` (the feed) → EFN dashboard `schedule-sync` (applies the rules and writes `efn_staffing_sessions`; maintainer-owned repo) → ECCP Staffing (displays and assigns). A new kind of session in the feed needs a matching EFN change merged **before** its flag is enabled: EFN rejects the whole feed on any key it does not recognise. Contract: `ops/eccp-schedule-contract.md`.
- New feature: planning/spec/ → planning/architecture/ (if schema changes) → src/ → ops/ (if env vars or build config change)
- Schema change (outside contributors): new `ops/sql/*.sql` file in the PR — see `NON-NEGOTIABLES.md` § Proposing changes; an automated gate applies it and merges the PR
- Schema change (maintainers): apply via the Management API (see `_config/registry/supabase.md` reference), then regenerate `Empowr CIC/projects/supabase/migrations/` with `dump-ledger.mjs` — **not** `src/supabase/migrations/`, which stopped existing here 2026-08-06 (this DB is shared with Waivers and the EFN dashboard; see registry) → update `_config/registry/supabase.md`
- Go-live: src/ → /pre-deploy-security → /pre-build-check → PR into `main` (the merge deploys)

## File Placement

- Application code, config, migrations → src/
- Specs and scope docs → planning/spec/
- Design and data-model docs → planning/architecture/
- ADRs → planning/decisions/
- Deployment and env documentation → ops/

## Deployment

- Platform: AWS Amplify, London (eu-west-2), since 2026-10-30. The old Netlify site is deleted
- Nightly jobs: AWS Lambda via EventBridge Scheduler (`src/jobs/`, entry `lambda.ts`), redeployed on merge by `.github/workflows/deploy-jobs.yml`
- Domain: members.empowrcic.org
- Branch: main
- Base directory: src/
