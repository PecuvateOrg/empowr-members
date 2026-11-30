# Empowr Members — Non-Negotiables

Read before any work in this repo. Also follow `../NON-NEGOTIABLES.md`.

## Rules

- **This repository is public** (`PecuvateOrg/empowr-members`). Never create `DEVLOG.md` or `memory.md` here: both are gitignored, so a copy is silently never committed. Write session entries to `../workspace-docs/empowr-members/` in the private Empowr CIC hub.
- Never put live identifiers, unremediated security findings or commercial state in a tracked file. Before adding anything sensitive, read `../CONTEXT.md` and `~/projects/_config/guides/public-repo-collaboration.md`.
- Never embed Empowr CIC identity here. Route to the Empowr CIC CNS (`../company/CONTEXT.md`).

## Proposing changes (all contributors, including partner agents)

- Before opening a PR, branch from `main` and open the PR into `main`. One topic per PR.
- Before asking for review, make the `verify` GitHub check pass on your latest commit.
- **When a change needs the database, put it in a new file `ops/sql/<short-topic>.sql`.** You have no database access and need none. Never edit a SQL file already on `main`: applied SQL is never re-run.
  - Write plain SQL only. No transaction control inside the file (one leading `begin;` and one trailing `commit;` are allowed), and no `dblink`, `COPY ... PROGRAM`, role, extension or file-access statements: these block the PR.
  - Use the `mem_` prefix for new objects. Changing existing data or objects without it is allowed but flagged for extra review.
  - Never ask for credentials. The maintainers dry-run the file, apply it and merge the PR.
- When an automated PR comment lists reasons the PR is blocked, fix them and push again. Each push is checked afresh.
- In the PR description, write *why* the change is needed and what you tested, not only what changed.

## Naming Conventions

- Components: PascalCase (`BookingCard.tsx`)
- Database tables: `mem_` prefix (shared Supabase project)
- Migrations: `YYYYMMDDHHMMSS_name.sql`, generated into `Empowr CIC/supabase/migrations/` (schema-of-record repo) — never hand-authored, never under `src/`
- Decision records: `YYYY-MM-DD-decision-title.md`
- Env vars: `NEXT_PUBLIC_` prefix only for browser-safe values
