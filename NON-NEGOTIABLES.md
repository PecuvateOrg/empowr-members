# Empowr Members — Non-Negotiables

Read before any work in this repo. Also follow `../NON-NEGOTIABLES.md`.

## Rules

- **This repository is public** (`PecuvateOrg/empowr-members`). Never create `DEVLOG.md` or `memory.md` here: both are gitignored, so a copy is silently never committed. Write session entries to `../workspace-docs/empowr-members/` in the private Empowr CIC hub.
- Never put live identifiers, unremediated security findings or commercial state in a tracked file. Before adding anything sensitive, read `../CONTEXT.md` and `~/projects/_config/guides/public-repo-collaboration.md`.
- Never embed Empowr CIC identity here. Route to the Empowr CIC CNS (`../company/CONTEXT.md`).

## Proposing changes (all contributors, including partner agents)

- Before changing anything, get the latest `main` and work on a new branch. Open a PR into `main`; never push straight to `main`.
- When a PR changes only code, its checks have passed and Jasmine has agreed the change, the partner agent merges it without waiting for the owner. Merging puts it live. Never merge drafts or unfinished work.
- Never ask for credentials.
- Before opening a PR, keep it to one topic.
- Before merging, make the `verify` GitHub check pass on your latest commit.
- **When a change needs the database, put it in a new file `ops/sql/<short-topic>.sql`.** Never edit a SQL file already on `main`.
  - Write plain SQL only. No transaction control inside the file (one leading `begin;` and one trailing `commit;` are allowed), and no `dblink`, `COPY ... PROGRAM`, role, extension or file-access statements: these block the PR.
  - Use the `mem_` prefix for new objects. Changing existing data or objects without it is allowed but flagged for extra review.
  - You have no database access and need none.
- Before adding that file, tell Jasmine in plain English what will differ, who will notice, and whether it touches payments, bookings or deletes anything. Wait for a clear yes, then add this line to the PR description, on its own line, filled in: `Jasmine said yes: <what was agreed>`
- Never write that line without her yes. If the change grows, ask again.
- Never merge a PR that contains SQL: an automated gate checks it, applies it and merges it. It ignores drafts, so mark the PR ready once Jasmine has said yes. When the gate comments with a block, fix it and push again.
- If the change involves deletes, bulk edits, public access, sign-in, permissions or consent records, tell Jasmine it also waits for the owner.
- In the PR description, write *why* the change is needed and what you tested, not only what changed.

## Naming Conventions

- Components: PascalCase (`BookingCard.tsx`)
- Database tables: `mem_` prefix (shared Supabase project)
- Migrations: `YYYYMMDDHHMMSS_name.sql`, generated into `Empowr CIC/supabase/migrations/` (schema-of-record repo) — never hand-authored, never under `src/`
- Decision records: `YYYY-MM-DD-decision-title.md`
- Env vars: `NEXT_PUBLIC_` prefix only for browser-safe values
