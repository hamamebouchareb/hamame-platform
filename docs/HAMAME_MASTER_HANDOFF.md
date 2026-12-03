# Hamame — Master Handoff (Full History → End of This Session)

**Read this entire document before doing anything else in a new chat.** This
consolidates: the original project handoff, the API contract, database schema notes,
deletion policy doc, and everything built, tested, and fixed across sessions —
including full V1 backlog closure, the V2 features (Sections 4.1–4.14), and the
most recent session's work: **git initialization (first version control this
project has ever had), the Task 6b profile-editing pass, the full Task 8
responsive/accessibility pass with tool-verified contrast ratios, the
`GET /api/progress/qcm-stats` endpoint, the profile badge shelf,
`POST /api/auth/change-password`, the heavy-content test account, a
re-verification of the authoring/review workflow, and — most recently —
the **activation-code redemption feature** (`activation_codes` table,
`POST /api/admin/activation-codes`, `POST /api/activation-codes/redeem`),
fully built and independently verified via curl + direct Supabase SQL,
with two accepted spec deviations documented in Section 2A below, the
**session-builder refinements + study-timer presets** (Section 2B), the
**frontend design-system P0 pass** which also caught and fixed a real
navigation-consistency bug via `web/src/lib/nav.ts` (Section 2C), and —
most recently — **Hamame Drive / Resources built from scratch and
independently verified** (Section 2D; an earlier claim that its backend
already existed was found to be false during verify-first). A final
re-verification pass on Resources (also Section 2D) additionally surfaced a
**new, unresolved, app-wide encoding bug** (accented French characters
corrupted across seed output, API responses, and live rendered DOM) that is
not specific to Resources and needs its own investigation.** Where this document conflicts
with an older doc, **trust this one** — every claim below was re-checked against
the live codebase, database, or a real API call during the update pass unless
explicitly marked "carried forward unverified."

---

## 0. Critical environment facts — read this first

- **Working directory is `C:\dev\hamame1`** (backend) and `C:\dev\hamame1\web`
  (frontend). The Desktop copy is stale and abandoned — never use it.
- **Git is now installed and initialized (NEW — this session).** Baseline commit
  `7912c78` ("Initial commit: baseline snapshot of Hamame codebase"), **175
  tracked files**, clean tree at creation. Git for Windows 2.55.0.3, installed
  via winget; identity `Hamame <hamame@dev.local>`; `core.autocrlf false`
  (deliberate — byte-faithful diffs). `.gitignore` covers `.env`, `.env.local`,
  `.env.*.local`, `node_modules/`, `dist/`, `.next/`, `*.log`, `tmp-*` scripts,
  session debris, and `docs/Hermes-Setup.exe` (7.9 MB binary, on disk, untracked).
  **Workflow from now on: commit before starting a session, commit after each
  completed task.** The baseline already saved the project once — see the file
  loss incident below.
- **The filesystem has recurring slow/corruption episodes (NEW — observed this
  session).** Next.js itself prints "Slow filesystem detected." Twice this
  session, shell commands silently hung; once, `web/src/app/profile/page.tsx`
  was found **zero-filled (14 KB of NULs)** and had to be reconstructed from
  earlier reads. Five committed docs files also vanished from disk and were
  restored with `git checkout -- docs/`. **Lesson: when commands hang with no
  output, retry before debugging; when a file reads as binary/garbage, check
  `git status` before assuming code is broken.**
- **Tooling: OpenCode** (this and prior sessions). Whether the Cursor Pro
  subscription has returned could **not** be verified from this machine — the old
  doc's "expected back within about a week" is **carried forward unverified**.
  The old doc's warnings about OpenCode's model picker silently reverting, and
  about independently re-verifying every "done/verified" claim, were **re-confirmed
  as valid this session** (the old handoff doc itself turned out to be stale in
  six places — see the ⚠️ flags throughout Section 2, 7, and 9).
- **Recurring problem: orphaned `node.exe` processes holding port 3000** →
  `EADDRINUSE` or unexplained `INTERNAL_ERROR` on every request. Check
  `netstat -ano | findstr :3000` before debugging anything else. (Did not recur
  this session, but the pattern stands.) Note the inverse also happens: a dev
  server started as a hidden background process **can die silently between
  sessions** — this session the API was found down (`ECONNREFUSED`) and needed a
  restart. Always check both servers are actually up before debugging endpoints.
- **Transient Supabase pooler errors: P1001 *and* P1017 (UPDATED).** Beyond the
  known P1001 concurrency ceiling (~10 simultaneous Prisma queries → switch
  `Promise.all` to sequential `await`), this session caught a **P1017 "Server has
  closed the connection"** mid-session on a plain two-query endpoint that had
  worked minutes earlier — free-tier pooler dropping an idle connection. It
  presented as a 500 `INTERNAL_ERROR` on `GET /api/progress/qcm-stats` for one
  account while another account's call succeeded seconds later. **A single
  P1017/P1001 with a clean code path is noise: retry before investigating.**
- **Shell confusion is a recurring failure mode** (PowerShell vs cmd.exe; `$VAR`
  syntax only works in PowerShell). Re-confirmed this session. Variables do not
  carry across terminals.
- **PowerShell + curl `-d` gotcha, re-confirmed twice this session:** inline JSON
  gets mangled (a body containing a space gets split mid-JSON — the server logged
  `body: '{"fullName":"Ahmed'`). Always write JSON to a file and send with
  `curl.exe --data-binary "@file.json"`.
- **`tsx watch` auto-reloads on save** — re-confirmed. Manual restart still
  required only after `prisma generate`/`migrate deploy`.
- **Two servers, three terminals:** backend (`:3000`), frontend (`:3001`), plus
  one for commands. There is **no `/api/health` route** — probe e.g.
  `GET /api/plans` (public) to check the API is up.

---

## 1. Tech stack & infrastructure

- **Backend:** Node/Express + TypeScript, Prisma ORM (client 6.19.3), zod 3.24
- **Frontend:** Next.js **16.2.10** (Turbopack) + React 19.2.4, Tailwind v4 —
  note `web/AGENTS.md`: this Next.js version has breaking changes; read
  `web/node_modules/next/dist/docs/` before writing frontend code
- **Database:** Supabase PostgreSQL, project `drjlelyuxgqdzsgwqtgv` (`eu-west-1`)
  - **Only the Session pooler works for Prisma:**
    `aws-0-eu-west-1.pooler.supabase.com`, port **5432** (not 6543)
  - Free tier can auto-pause / drop idle connections (see P1001/P1017 above)
- **Migrations:** `prisma migrate diff` (offline SQL) + `prisma migrate deploy`.
  **`prisma migrate dev` does NOT work here** — no shadow database on this
  pooler. Never use it.
  - **⚠️ Old-doc claim corrected:** `npx prisma migrate status` **works now** —
    re-run this session, output: "16 migrations found… Database schema is up to
    date!" The old "fails with P1001, CLI-specific" note is stale and removed.

## 2. Full migration history (18 total — ⚠️ older doc said "16"; rows 17–18
added with activation codes + session result_sort/show_stats. Confirm applied
via `prisma migrate status` when touching migrations.)

| # | Migration | What it did |
|---|---|---|
| 1 | `20260101000000_init` | Initial schema |
| 2 | `20260101000001_add_cascade_deletes` | 16 `onDelete: Cascade` relations |
| 3 | `20260101000002_make_email_university_wilaya_nullable` | Nullability fix |
| 4 | `20260101000003_add_review_comment` | `reviewComment` on Question/LessonVersion |
| 5 | `20260101000004_add_progress_unique_constraint` | `@@unique([userId, lessonId])` on Progress |
| 6 | `20260101000005_add_password_reset_fields` | Reset token hash + expiry on User |
| 7 | `20260101000006_add_verification_fields` | Verification token hash + expiry on User |
| 8 | `20260101000007_add_suspended_until` | `suspendedUntil` on User |
| 9 | `20260101000008_add_instructor_applications` | `instructor_applications` table |
| 10 | `20260101000009_add_promo_code_redemptions` | `promo_code_redemptions` table |
| 11 | `20260101000010_add_flashcards` | Flashcards infrastructure (⚠️ **missing from the old doc's table entirely** — the same "undocumented flashcards work" gap called out in old Section 9) |
| 12 | `20260101000011_add_daily_goal_minutes` | `Streak.dailyGoalMinutes` (default 20) |
| 13 | `20260101000012_add_review_queue_and_flashcard_unique_constraints` | Four unique indexes closing the enqueue race |
| 14 | `20260101000013_add_university_scoping` | University table + nullable `university_id` columns (`Restrict` on content FKs) |
| 15 | `20260101000014_add_push_notifications` | Push subscription tables/columns |
| 16 | `20260101000015_make_full_name_nullable` | `fullName` nullable (supports null-clearing on PUT /users/me) |
| 17 | `20260101000016_add_activation_codes` | Activation codes table (FR-65) — see Section 2A |
| 18 | `20260101000017_add_session_result_sort_and_show_stats` | `study_sessions.result_sort` + `show_stats` (FR-15/16 session-builder) — see Section 2B |

---

## 2B. Session-builder refinements (sort / examMode / showStats) + study-timer — DONE

**Status: done** (Part 1 closeable). Verified 2026-08-27 with raw HTTP + SQL evidence,
not paraphrases.

| Piece | Where | Evidence |
|---|---|---|
| `sort`: `by_year` / `by_course` / `random` | `POST /api/sessions` (`src/routes/sessions.routes.ts`); persisted as `resultSort` | `docs/verification/sort-by-year-raw-1787854047420.log` — 3 ephemeral accounts × 3 sorts, all 201; SQL `presented_order` proves multi-year `by_year` (temporary Year 2 fixture seeded then cleaned — post-cleanup counts in that session’s closeout) |
| `examMode` boolean | same; **explicit `examMode` overrides `mode`** (`mode:"practice"+examMode:true` → `exam`; `mode:"exam"+examMode:false` → `practice`) | same log, examMode override section |
| `showStats` | persisted + echoed on session/results payloads | same log (`showStats:true` echoes) |
| Study-timer presets / pause behavior | frontend session timer | `docs/verification/opencode-shots/timer-pause-*.png` (copied from `%TEMP%\opencode\shots`) |
| UI builder options | `web/src/components/SessionBuilder.tsx` | `docs/verification/opencode-shots/builder-*.png` |

Re-run harness: `npx tsx src/scripts/verify-sort-by-year-raw.ts` (requires API on `:3000`).

**Not fixed by this work (but since resolved separately):** `hamamebouchareb@gmail.com` login 401 was still open as of this session's `by_year` matrix, which used ephemeral `register`+`login` accounts as a **test workaround only**. It has since been fixed and verified — see Section 7 and Section 9 for the current (closed) status.

---

## 2A. Activation codes — built and verified (NEW — this session)

Implements FR-65/BR-18 (`docs/hamame_prd_updated.md`), added after cross-referencing
a MedSparkDZ competitor audit. New `activation_codes` table (see
`docs/hamame_database_schema.md` for the exact columns; confirm the migration
filename in `prisma/migrations/` — not re-checked by name here). Endpoints:
`POST /api/admin/activation-codes` (issue, `support_agent`/`admin`-gated),
`GET /api/admin/activation-codes` (list), `POST /api/activation-codes/redeem`
(student-facing).

**Verified via curl + direct Supabase SQL this session:** issuance (201, opaque
code), role gate (403 for non-admin), year/faculty mismatch (400
`YEAR_FACULTY_MISMATCH`), successful redemption grants premium, re-redemption
of the same code is blocked (409 `ACTIVATION_CODE_ALREADY_REDEEMED`), expired
codes are rejected before any write (409 `ACTIVATION_CODE_EXPIRED`).

**⚠️ Two accepted spec deviations (documented, not bugs to fix — see the
`docs/hamame_prd_updated.md` FR-65/BR-18 ⚠️ notes for full reasoning):**
1. Redemption grants the *same blanket platform-wide premium* every other
   `Subscription` grants — it does **not** scope access to just the purchased
   faculty-year. `Subscription` has no faculty/year column anywhere in the
   schema; the chosen faculty-year is preserved only as audit/display metadata
   on the `activation_codes` row. Fixing this properly means adding scoping to
   `Subscription` and every gating check that reads it (`src/lib/ai/credits.ts`,
   `/api/subscriptions/me`, content gates) — out of scope unless per-faculty
   pricing becomes a real business requirement.
2. A new zero-amount `payment` row (`method: 'manual_assisted'`) is
   auto-created **at redemption time**, not linked from a payment that already
   existed at issuance — because no endpoint exists yet for an admin to record
   a manual payment before issuing a code. Still produces a complete audit
   trail, just a different sequencing than the original wording implied.

**Test-account side effect:** `heavy@hamame.dz` now holds a live `active`
premium `Subscription` (Medicine/Year 1 metadata, `currentPeriodEnd`
2026‑09‑24) as a direct result of this session's redemption test. If a future
session finds `heavy@hamame.dz` unexpectedly premium and doesn't know why,
this is why — not a leak or a seeding bug.

---

## 2C. Frontend design-system P0 pass + nav-consolidation bug fix — DONE

**Status: done.** This targeted the P0 ("expérience de base") priorities from the
MedSparkDZ Frontend/UX/UI audit — dashboard primary-action clarity, actionable
empty states, accessible icon labels, responsive breakpoints, stabilized
QCM/Bibliothèque/Suivi/Révision routes, and reliable Profile/Settings form
success/error states.

**Audit-first, build-second discipline was followed deliberately** because most
of this ground had already been covered by the Task 8 pass (Section 4.16) and
the earlier tokens.css/dashboard-restructure work — the goal was to find real
gaps, not re-implement what already existed.

**Audit findings (already done, confirmed not re-touched):**
- `tokens.css` — single token source, Hamame's own volt-lime/navy palette
  (deliberately not a MedSpark-orange clone), no competing token system found.
  **⚠️ SUPERSEDED 2026-09-08 by the Phase 8 design pass (§9.0): palette is now
  Blue → Violet (`#2563EB → #5B54E8 → #7C3AED`), reversing this decision.**
- Dashboard primary action — `ResumeBar` already first-child with a clear
  "Reprendre l'étude" CTA; KPI row already capped at 3 metrics.
- Accessible icon labels — every icon-only/stateful control already carries an
  `aria-label` (hamburger, avatar menu, modal/toast close, study-timer FAB,
  notification switches, session-builder inline switches); nothing found
  missing.
- Responsive breakpoints — dashboard 2-col→1-col collapse, QCM tiles 4→2→1,
  Settings 2-card stack — all confirmed working at 1440×900/1024×768/390×844.
- Profile/Settings forms — field-level errors, preserved valid data, and real
  success toasts already present on Settings (Profile itself is read-only, no
  form there).

**Gaps found and fixed (only these were touched):**
- Empty states made actionable (previously passive/missing CTA) on: Notes
  library, Bibliothèque (`/faculties` + full curriculum drill-down:
  years/modules/units/lessons), and the profile `BadgeShelf`.
- Suivi/Révision — error + retry states added where missing.
- Settings — password-change field-level errors added; generic
  anti-enumeration error kept on the API side.
- Switch/toggle state labels (`{label} — activé / désactivé`) added on Settings
  notification switches and `SessionBuilder` inline switches.
- Mobile full-width CTAs on empty states, `ResumeBar`, and the Settings save
  button.
- QCM builder question-type tiles now grid `1→2→4` cols
  (`grid-cols-1 md:grid-cols-2 xl:grid-cols-4`) instead of a fixed 4-col grid.

**Hamame Drive / `/resources` — explicitly flagged, not fixed (at time of this
pass):** no `/resources` route exists anywhere in `web/src/app/`; the
dashboard's Spark-Drive-equivalent sidebar entry is a static link list, not a
data-driven empty state. **⚠️ Correction to an earlier claim in this same
document:** the note below (and in Section 9) that the backend "has existed
since the MedSparkDZ cross-reference work" was **wrong** — it described intent
from the docs, not actual code. A later verify-first check (Step 0 of the
Hamame Drive build) found **no route, no Prisma model, no migration, no git
history** for `resources` at all. See Section 2D — this has since been built
and independently verified end-to-end.

**Real bug found only because live-API re-verification was insisted on (not
accepted on mocked evidence):** the first verification pass captured
empty/error-state DOM against `fetch` mocks because the API wasn't reachable
from that session's shell. On redo against a live API + `norole@hamame.dz`,
the re-captured DOM did **not** match the mocked version structurally (mocked:
bare `<div>` wrapper, no icon; live: `<section>` wrapper with an icon circle
and `<h2>`) — proving the mock-based "evidence" from the first pass would have
been false confidence if accepted as-is. **Lesson reinforced: for this
project, mocked DOM is not evidence; only live-API captures count.**

**Second bug found the same way, this one real and previously invisible:**
comparing live DOM across `/notes`, `/revision`, and `/settings` showed the
primary header nav (`<nav aria-label="Navigation principale">`) rendering a
**different subset of links depending on the route** — not a shared,
consistent nav. Root cause: `AppHeader`'s `nav` prop defaulted to `[]` and
~15 individual page files each hand-rolled their own `HEADER_NAV` array,
so the link set silently drifted per route with no single source of truth.

**Fix:** new `web/src/lib/nav.ts` — `PRIMARY_NAV` (the audit's five tabs:
Tableau de bord, QCM, Bibliothèque, Suivi, Révision) and `SECONDARY_NAV`
(Notes, Abonnement, Mon profil, Paramètres — demoted to the avatar/secondary
menu, per the audit's IA, rather than hand-rolled into the primary nav on only
some routes). `AppHeader` now imports both, defaults to them, and computes
`aria-current` itself via `usePathname()` (fixing nested-route highlighting
for `/qcm/builder`, `/faculties/:id`, etc. as a side effect). All ~15 per-route
`HEADER_NAV`/`menuLinks` arrays removed — the nav list can no longer drift.

**Live-verified:** raw DOM captured across `/dashboard`, `/qcm`, `/suivi`,
`/revision`, `/notes`, `/settings` — the five primary-nav links are now
byte-identical on every route (only `aria-current` differs), and the avatar
menu (Notes/Abonnement/Mon profil/Paramètres/Déconnexion) is identical
everywhere.

---

## 2D. Hamame Drive / Resources — built and independently verified (NEW — this session)

**Status: DONE.** This closes the gap flagged in Section 2C. Verified via
`docs/verification/resources-verify-raw-1788203041714.log` — real terminal
output, full HTTP request/response bodies, live DOM captures. Meets the
project's standing verification bar (raw evidence only, no self-graded
"PASS" claims accepted at face value).

**Verify-first finding that corrected the record:** Step 0 of this build found
**no `resources` route, no Prisma model, no migration, and no git history** —
the earlier claim (Sections 2C/9) that this backend "existed since the
MedSparkDZ cross-reference work" was false; it was the docs' intent, not real
code. Full feature (backend + frontend) had to be built from scratch.

**Backend built:**
- `Resource` Prisma model (`prisma/schema.prisma`), migration
  `20260101000018_add_resources_table`, deployed.
- `GET /api/resources` — filters `faculty` / `year` / `type`. Confirmed live:
  faculty filter on seeded data returns 2/4 rows correctly; `type=official_drive`
  returns 1/4 correctly.
- `GET /api/resources/:id` — confirmed 200 with full shape; confirmed 404 shape
  `{"error":{"code":"RESOURCE_NOT_FOUND","message":"No resource exists with this id."}}`.
- Seed script confirmed **idempotent** via fixed-UUID upsert — reseeding twice
  produces identical 4 rows (`00000000-0000-0000-0000-000000000120/130/140/150`),
  no duplicates, verified by raw SQL row comparison before/after.

**Frontend built:**
- `/resources` — list page. Empty-state DOM confirmed (`Aucune ressource` +
  "Parcourir le programme" CTA → `/faculties`). Populated-state DOM confirmed:
  `CourseCard` grid, official resources visually distinguished (accent-primary
  border + "Officiel" badge) vs. reference/past_exam/other (accent-library border).
- `/resources/[id]` — detail page. Confirmed rendering type, source/attribution,
  and a working download link (`target="_blank" rel="noopener noreferrer"`,
  `href` = the real seeded `file_url`, not a placeholder).
- Dashboard "Ressources" card confirmed updated: "Voir toutes les ressources"
  CTA → `/resources`.
- Nav: confirmed via live DOM capture, not by reading `nav.ts` — `PRIMARY_NAV`
  still exactly 5 tabs (Tableau de bord, QCM, Bibliothèque, Suivi, Révision);
  `/resources` lives in `SECONDARY_NAV` (avatar menu). No drift introduced;
  `web/src/lib/nav.ts` remains the single source of truth per the Section 2C fix.

**Bugs hit and fixed during this build (disclosed, not hidden):** a UUID typo
in the verify script, an auth response shape mismatch (`token` →
`{token,user}`), a CORS origin config issue, and a Suspense/detail-hook issue
on the frontend.

**Cleanup confirmed:** all 4 seeded resources deleted by ID (raw `DELETE`
statements, 1 row affected each), final `SELECT count(*) FROM resources`
returns `0`.

**Final confirmatory re-verification (2026-09-02):** a follow-up pass was run
after the above to re-confirm end-to-end, this time reaching live rendered DOM
on the first fully-successful attempt only after working through infra
flakiness (Puppeteer nav timeout, then API server ECONNREFUSED, then frontend
ECONNREFUSED — each diagnosed and the relevant server restarted before
retrying; the silent-death pattern already noted elsewhere in this doc struck
twice in one session). Accepted log:
`docs/verification/resources-verify-raw-1788295689511.log`. This pass
additionally confirmed, via raw SQL + curl, the full reset→reseed cycle
(existing 4 rows → deleted to 0 → reseeded to 4, same fixed UUIDs, new
`created_at` values) and reconfirmed the faculty+year filter narrows 4→2 rows
correctly.

**⚠️ New bug found during this pass, not yet fixed — app-wide, not limited to
Resources:** accented French characters are corrupted (mojibake — e.g.
"RǸfǸrence" instead of "Référence", "Bibliothque" instead of "Bibliothèque",
missing apostrophes) across **three independent layers**: the seed script's
own console output, raw API JSON response bodies, and — critically — the
**live browser-rendered DOM** captured via Puppeteer on `/resources`,
`/resources/[id]`, and the dashboard nav. Because it appears in actual
rendered DOM (not just a terminal display artifact), this points to a real
encoding issue somewhere in the pipeline — likely DB column collation, a
missing/incorrect `charset=utf-8` on API responses, or corrupted source data —
not merely a Windows console codepage quirk. This affects every
French-language string app-wide and needs its own investigation; it is not
specific to the Resources feature and should not block Resources' own
closure, but should be tracked as a new, real, open bug.

**Standing note on verification quality:** two earlier acceptance reports for
this same feature were rejected before this one — both described component
source code and used conditional-tense claims ("would return 0", "renders as
X") instead of producing real terminal/HTTP/DOM output. This log is the
reference example of the bar going forward: raw SQL rows, real JSON bodies,
real DOM strings with matching hrefs/classes, explicit before/after counts.
Treat any future "complete" claim without an equivalent raw log as unverified.

---

## 3. V1 backend — status: 100% complete (re-verified where touched this session)

### Auth
- `POST /api/auth/register` / `login` / `forgot-password` / `reset-password` /
  `verify` — all real, all previously live-verified. Reset/verify tokens are
  sha256-hashed, single-use; raw tokens returned in responses **only when
  `NODE_ENV !== 'production'`** (no email/SMS provider — deliberate MVP workaround).
- **`POST /api/auth/change-password` — NEW this session** (Section 4.19).
- **`PUT /api/users/me/preferences` is still a 501 stub** — re-confirmed live this
  session (`{"error":{"code":"NOT_IMPLEMENTED",…}}`). The working notification
  preference center is `GET/PUT /api/push/preferences` (push channels), not this.

### Jobs / cron (`src/jobs/`, node-cron in `src/server.ts`, daily + boot run)
- `expireSubscriptions.ts`, `unsuspendUsers.ts`,
  `generateLeaderboardSnapshots.ts`, `generateContributorsLeaderboardSnapshots.ts`,
  `sendDailyPushReminders.ts`. Admin triggers:
  `POST /api/admin/jobs/expire-subscriptions | /unsuspend-users |
  /generate-leaderboard | /generate-contributors-leaderboard`.
- Boot cron runs confirmed live this session (server log: "Expired 0 /
  Unsuspended 0 / Generated 2 + 2 snapshot rows").

### Content authoring & review — **re-verified end-to-end functional this session**
(Section 4.20 — do not rebuild; full route/field inventory there.)

### Admin — role management
- `POST /api/admin/users/:id/roles` (idempotent), `DELETE …/roles/:roleName`
  (idempotent, self-lockout-guarded `400 CANNOT_SELF_REVOKE_ADMIN`). Carried
  forward; not re-tested this session.

### Instructor applications — carried forward (not re-tested)
- Apply / me / admin queue / approve (transactional role grant) / reject
  (mandatory `reviewComment`). Source confirmed present in `admin.routes.ts` this
  session.

### Data export
- `GET /api/users/me/export` — sequential awaits (P1001 fix), no
  passwordHash/token hashes. Carried forward; file re-read this session.

### CORS
- `CORS_ORIGIN` env var, comma-separated, defaults to `http://localhost:3001` —
  re-confirmed in `src/app.ts` this session.

---

## 4. V2 features — 4.1–4.14 as previously built; 4.15–4.21 new this session

### 4.1 Spaced repetition (`/api/reviews`) — carried forward, spot-verified
Settings upsert, manual idempotent enqueue, due list, SM-2-inspired complete
(quality <3 → +1 day, no ease change; ≥3 → verbatim ease formula, 180-day cap).
Honest limitation stands: no repetition-count field, so SM-2-*inspired*, not
byte-exact; **FSRS remains the PRD's target algorithm.** Auto-enqueue hook in
`finalizeSession` gated on `ReviewSettings.isEnabled`, using the shared
`enqueueReviewQueueItem` (`ON CONFLICT DO NOTHING` primitive). File re-read this
session; logic untouched.

### 4.2 Score leaderboard — carried forward
Monthly snapshots per (facultyId, yearId), delete+replace by `period:
'monthly'`; `GET /api/leaderboard?facultyId=&yearId=`. Boot job ran clean this
session. Ranking math not re-tested this session.

### 4.3 Badges — ⚠️ old doc's note here was stale even internally
The old Section 4.3 said "no automatic award-on-achievement trigger built yet"
while its own Section 4.10 documented building exactly that. **Current truth:
automatic triggers exist** (4.10), the catalog/`me`/admin endpoints exist, **and
a badge display UI now exists on the profile page** (Section 4.18 — the old doc
predates any badge UI). 5 badge rows in the catalog (3 from `seed-heavy.ts`, 2
`verify-push` test badges).

### 4.4 Friends/social — carried forward (not re-tested)
Directional sender/recipient convention; idempotent request/accept/delete; no
existence leak. Frontend `FriendsPanel` renders on the profile page.

### 4.5 Promo codes — carried forward; DB artifacts re-confirmed live
`WELCOME30` and `STACK15` both present, both expired (`expiresAt
2020-01-01`), one redemption each — exactly the deliberate artifacts the old doc
described. Grant/extend-from-`currentPeriodEnd` logic not re-tested this session.

### 4.6 Top Contributors leaderboard — carried forward
`period: 'monthly_contributors'`, ranks by completed-session count (not
score-gated). Boot job ran clean this session.

### 4.7 Daily study goals — carried forward; endpoint shape re-confirmed
`GET/PUT /api/streaks/goal` (5–300 min), `GET /api/streaks/today`,
`dailyGoal` block in `/api/progress/me` (confirmed in file this session). UTC
day-boundary limitation (Algeria UTC+1) and the untimed-session inflation gap
stand as documented.

### 4.8 Flashcards — carried forward
Distinct model (not a Question variant), auto-generation from wrong answers
(deduped per user+question, `ReviewSettings`-gated), idempotent
`from-question`, `409 FLASHCARD_ALREADY_EXISTS` on duplicate `sourceQuestionId`
via generic POST. Not re-tested this session.

### 4.9 `GET /api/progress/me` sequential-await fix — confirmed still in place
File re-read this session: sequential awaits with the pooler comment intact.

### 4.10 Automatic badge-award triggers — confirmed still in place
`awardBadgeIdempotent` (`INSERT … ON CONFLICT DO NOTHING`), zod-validated
criteria taxonomy (`streak`/`session_count`/`accuracy`), triggered from
`finalizeSession`. `seed-heavy.ts` writes badges using these exact criteria
shapes, and the heavy account holds 3 earned badges — the taxonomy is live.

### 4.11 Cosmetic cleanup pass — carried forward (comment-only; not re-verifiable)

### 4.12 AI-enhanced MCQ explanations — 🟡 still code-complete, execution still deferred
**Still blocked on a real `ANTHROPIC_API_KEY`:** the server log this session
printed `[review:approve] ANTHROPIC_API_KEY not set — skipped explanation
generation` — so the approval hook fires and degrades correctly with no key.
Everything else from the old doc (VERDICT_MISMATCH safety property, conditional
`DbNull` write, resumable backfill script) carried forward; the backfill script
was not re-run.

### 4.13 Per-university scoping — carried forward; artifacts confirmed live
Layered model (null = global), `Restrict` on content FKs, `optionalAuth` on the
public list routes. Both seeded universities confirmed in DB this session
(Université d'Alger 1 — Faculté de Médecine; Université Oran 1 Ahmed Ben Bella).
`PUT /api/users/me` validation (year-faculty consistency, university existence)
re-confirmed from file; the null-clearing extension is Section 4.15.

### 4.14 Contextual Hints — 🟡 still code-complete, live-model verification still deferred
Same blocker as 4.12 (no API key). `npm run verify:hints` (offline suite) and
`verify:hints:ai` scripts confirmed present in `package.json` this session.

### 4.15 `PUT /api/users/me` nullable field clearing (Task 6b fix) — ✅ this session
- **Problem:** `wilaya`/`fullName` (and the nullable FKs) used
  `z.string().min(1).optional()` — fields could be omitted but never explicitly
  cleared once set.
- **Fix (verified directly in `src/routes/users.routes.ts:69-77`):** all profile
  fields are now `.nullable().optional()`, and the Prisma update maps only keys
  present in the body (`!== undefined` spreads), so explicit `null` reaches the
  database as `NULL` and omission leaves the field untouched:
  `fullName, facultyId, yearId, university, universityId, wilaya,
  profilePhotoUrl`.
- **Live-verified end-to-end:** PUT real values → 200 persisted; PUT
  `{"wilaya":null,"fullName":null}` → 200, fields null in the response **and**
  in raw SQL (`SELECT full_name, wilaya FROM users` → both `null`); PUT
  `{"facultyId":null}` → FK cleared; omitted fields untouched throughout.
  `yearId` shares the identical code path.
- **Adjacent fix found while testing:** malformed JSON hit the 500 branch of
  `errorHandler.ts` even though body-parser classified it 400 — now mapped to
  `400 VALIDATION_ERROR "Request body is not valid JSON."` (live-verified).
- AGENTS.md's route table (which still claimed this endpoint was a 501 stub) was
  corrected as part of this fix.

### 4.16 Task 8 — responsive + accessibility pass — ✅ this session, tool-verified
Scope: Dashboard, QCM (list/builder/player), Bibliothèque, Suivi, Révision,
Profil, Paramètres, at 1280×800 and 375×812.

- **axe-core 4.10.2 (real runs, not estimates)** via puppeteer-core + system
  Chrome against Dashboard/Settings/QCM Player at both viewports: **final state
  0 violations across all six runs.** Violations found and fixed along the way:
  - `LoadingSkeleton` emitted `aria-label` on a roleless div → now `role="status"`
    when labeled, `aria-hidden` otherwise
  - `PrimaryTabs` emitted dangling `aria-controls="panel-*"` (no tabpanels exist
    anywhere) → attribute removed
  - `UserMenu` trigger had no accessible name on mobile (name hidden below `sm`)
    → `aria-label="Menu du compte — {fullName}"`
  - Dashboard/QCM Player had no `<h1>` → `ProfileHero` greeting promoted to h1 in
    every branch (including loading, sr-only); player got an sr-only h1
  - Toast wrapper's invalid `aria-label` removed; decorative `·` separators in
    the player made `aria-hidden`
- **Contrast, computed not estimated** (WCAG formula, `tmp-ratio.mjs`):
  old `#64709a` = **3.98:1** on background (the previously reported "~4.1:1" was
  wrong and optimistic); the interim proposal `#7280a6` = 4.92/4.42/4.46 on
  background/surface-1/player-header (still failing two surfaces); the shipped
  token **`#7a88b0` = 5.49 / 4.94 / 4.98** — passes everywhere the token is used
  on non-exempt text (confirmed in `tokens.css` this session). Residual axe
  "incomplete" contrast nodes were traced to the decorative `body` radial
  gradients; worst-case math at the glow center: text-secondary 5.41:1,
  text-primary 12.26:1 — safe.
- **Mobile drawer (AppHeader), driven by real key/mouse events in Chrome
  375×812:** Escape closes and returns focus to the trigger
  (`focusReturnedToTrigger: true`); 8 Tabs cycled only the 6 drawer links (no
  leak); backdrop click closes; `aria-expanded` toggles `false→true→false` read
  from the live DOM. **Nothing needed fixing.**
- **One real data-volume bug found and fixed:** on mobile QCM Results, the
  "Points à revoir" snippet was ellipsis-clipped with no access mechanism → the
  row is now a jump-anchor to the question's full detail card (`#result-{id}`)
  plus `title` tooltip. Re-tested: `[HAS-ACCESS]`.
- Full-page screenshots at both viewports across the audited pages showed no
  horizontal overflow (0px everywhere) and no clipped text without access.

### 4.17 `GET /api/progress/qcm-stats` — ✅ new this session
Runs on every profile-page load, so everything is a DB aggregation (counts via
Prisma, durations via one raw `SELECT MAX/AVG(EXTRACT(EPOCH FROM
completed_at - started_at))`), sequential awaits, no application-layer loops.

Returns: `sessionsCompleted, totalQuestionsAnswered, correctCount,
incorrectCount, accuracyRecent20, mockExamsCompleted,
longestSessionDurationSeconds, averageSessionDurationSeconds, streakRecord`.
`accuracyRecent20` uses the same auto-gradable gate as `/readiness` (QCM/QCS in
completed sessions only) so the surfaces can't disagree.

Current live values — `heavy@hamame.dz`:
```json
{"sessionsCompleted":50,"totalQuestionsAnswered":150,"correctCount":82,
 "incorrectCount":18,"accuracyRecent20":85,"mockExamsCompleted":0,
 "longestSessionDurationSeconds":840,"averageSessionDurationSeconds":840,
 "streakRecord":61}
```
(Math cross-checked: 82+18=100 graded = 2×50 sessions; 50 QROC correctly
excluded; 840s = seeded 14-min durations; recent-20 = 17/20 = 85%.) `norole@
hamame.dz` returns all zeros / `null` accuracy. Frontend: the profile page's
"Statistiques QCM" grid and the hero Précision card now consume this endpoint
instead of approximating from `/api/progress/me`; two new cards (Examens blancs,
Durée moyenne) surfaced.

### 4.18 Badge shelf on `/profile` — ✅ new this session
`web/src/components/BadgeShelf.tsx` — horizontal-scroll shelf (cannot reflow the
page at any collection size), per-criteria-type SVG icon, name, "Obtenu le …"
date, loading skeletons, empty state **"Aucun badge pour l'instant."** Wired to
`GET /api/badges/me` (earned only — the catalog endpoint also returns two
`verify-push` test badges that must not render on a profile). Browser-verified:
heavy account shows its 3 badges; `norole@hamame.dz` shows the empty state.
This closes the "badges exist but nothing displays them" gap.

### 4.19 `POST /api/auth/change-password` — ✅ new this session
In `auth.routes.ts` (per-route `requireAuth` — that router is otherwise
pre-auth). Body: `currentPassword` (min 1), `newPassword` (min 8 — same rule as
register/reset). bcrypt-verifies the current password; **every failure mode
returns the same generic `400 PASSWORD_CHANGE_FAILED`** (anti-enumeration,
mirroring login); malformed hash treated as mismatch, not a 500. Does **not**
invalidate existing tokens (unlike reset-password) — no forced re-login, verified
live: a pre-change token still authenticated `/api/users/me` after the change.
Settings page card re-enabled (was `opacity-60` "Bientôt disponible"): three
fields, client-side match/length checks, `role="alert"` error line, success
toast. **Full cycle re-verified live this session:** wrong current → generic
400; correct → 200; login with the new password → 200; original password
restored afterward → login 200. (A first browser test caught the form posting
`body` as an object through `apiFetch` — which takes a raw `RequestInit` —
sending `[object Object]`; fixed to `JSON.stringify`.)

### 4.20 Authoring/review workflow — re-verified complete and functional (this session)
No changes were needed; this was a from-source re-confirmation (the previous
session had already verified it). Route inventory, exactly as in the files:

- `POST /api/authoring/lessons` and `POST /api/authoring/questions` — drafts
  (`requireRole("instructor","academic_reviewer")`); question body: `unitId,
  type(QCM|QCS|QROC|CLINICAL_CASE), source(official_exam|hamame_authored|
  ai_generated), difficulty?, bodyRichtext, explanationRichtext,
  options[{bodyText,isCorrect,orderIndex}], clinicalCaseParts[…],
  universityId?`
- `POST /api/authoring/:type/:id/submit` — `draft|rejected → pending_review`,
  ownership-checked
- `PUT /api/authoring/:type/:id` — edit own `draft|rejected` → back to `draft`,
  clears `reviewComment`, options/parts replaced wholesale
- `GET /api/authoring/me/stats` — per-status counts (any authenticated user)
- `GET /api/review/queue?page=&limit=` — pending lessons+questions merged,
  `createdAt`-sorted, paginated, `requireRole("academic_reviewer","admin")`
- `POST /api/review/:type/:id/approve` — sets `reviewedBy/reviewedAt`, clears
  `reviewComment`; lessons also flip `currentVersionId` (go live); fires
  best-effort AI explanation generation
- `POST /api/review/:type/:id/reject` — requires `reviewComment: min(1)`
- Lifecycle: `draft → pending_review → approved | rejected`, rejected → edit →
  resubmit. BR-2 downstream enforcement unchanged (`question-filters.ts`).
- **Full lifecycle smoke-tested live this session** (create 201 → submit 200
  `pending_review` → queue contains it → reject 200 + comment → edit 200 back to
  `draft` + comment cleared → resubmit → approve 200 + `reviewedBy` set; test
  question deleted, DB restored).
- **Two minor gaps, re-confirmed still accurate this session (not since fixed):**
  1. No `GET` list of an author's own drafts — `router.get` in
     `authoring.routes.ts` matches only `/me/stats`; everything else is
     aggregate counts.
  2. No `submittedAt` column on `lesson_version`/`question` (0 grep matches in
     `prisma/schema.prisma`) — the queue sorts by `createdAt`, so a long-lived
     draft resubmitted long after creation sorts old.

### 4.21 Git initialized — ✅ new this session (first VCS this project has had)
See Section 0 for the full setup. Baseline: commit `7912c78`, 175 files,
`.gitignore` audited so no `.env`/credentials/node_modules/logs/tmp scripts are
tracked (`docs/Hermes-Setup.exe` deliberately excluded as a 7.9 MB binary; it
remains on disk untracked). Going forward: commit at session start, commit after
each completed task — future sessions can be diffed and reverted instead of
reconstructed from memory. The baseline has already paid for itself once (restored
five docs files that vanished from disk mid-session).

### 4.22 Heavy-content test account — ✅ new this session
`prisma/seed-heavy.ts` (run: `npx tsx prisma/seed-heavy.ts`; idempotent — wipes
and recreates only its own data). Creates `heavy@hamame.dz` / `testpass123`:
50 completed sessions (scores 28–100 over ~60 days), 150 session-questions with
150 attempts (2 gradable + 1 QROC per session), 45-day current / 61-day longest
streak, 3 earned badges (criteria shapes matching `badge-awards.ts`), 12 notes
including deliberately overlong titles, 1 progress row. Purpose: stress-testing
Dashboard/Profil/Results at realistic volume. Verified under load: no horizontal
overflow, no inaccessible truncation (after the Section 4.16 results-page fix),
activity feed capped at 5 items, all stat cards render correctly. Current DB
state re-confirmed this session (50/150/3/12/45/61 — see Section 7 table).

---

## 5. Frontend — role-awareness + current state

- Role-gated links ("Author Content", "Review Queue") tested in a real browser in
  an earlier session: elevated account sees both, no-role account sees neither,
  direct navigation to `/authoring` or `/review` as no-role renders a clean
  permission message. Backend `requireRole` remains the real boundary. Carried
  forward (not re-tested this session; nothing in the role middleware changed).
- **`http://localhost:3001/` is still the unmodified create-next-app scaffold
  page** — re-confirmed this session (Next.js logo/template markup in
  `web/src/app/page.tsx`). Real pages start at `/login`, `/dashboard`, etc.
- The old doc had a duplicated "Section 5" header (two consecutive
  `## 5. Frontend` sections — an editing artifact). Fixed here; content of both
  is preserved above and below.
- Post-Task-8 state: all primary pages pass axe with 0 violations at desktop and
  mobile widths; the design tokens live in `web/src/styles/tokens.css`
  (`--color-text-tertiary: #7a88b0`, axe-verified ≥4.5:1 on its surfaces).

---

## 6. PRD / MBset competitive analysis — carried forward

The MBset gap analysis (Section 6 of the old doc) and the `[MBset-inspired]` PRD
edits are unchanged. **Hamame was behind MBset in exactly one category — AI** —
and the AI infrastructure (4.12/4.14) is built but still paused on the API-key
decision. Spot-check this session: `docs/hamame_prd_updated.md` exists in the
repo; **`MBSET_GAP_ANALYSIS.md` does not** — the old doc references it (its
Section 10 lists it as part of the handoff bundle) but it is **not in the
repository** (probably lived only in the abandoned Desktop copy or an outputs
folder). If the analysis matters going forward, it needs to be recovered or
declared lost.

---

## 7. Test accounts & credentials (⚠️ several stale claims corrected)

> 🔐 **ROTATED 2026-09-12 — the passwords previously shown in this table
> (`NewTestPass123!`, `testpass123`) are burned: they appear in public
> GitHub history and no longer work (verified 401). New values were issued
> out-of-band to the owner and are NOT recorded anywhere in the repo.
> `seed-heavy.ts` still stamps `testpass123` on recreate — re-run it only
> in a fresh dev DB, or rotate again afterward.

| Account | Password | Roles (verified via DB this session) | Faculty / Year | Notes |
|---|---|---|---|---|
| `hamamebouchareb@gmail.com` | ~~`NewTestPass123!`~~ — **ROTATED 2026-09-12, see notice above.** (History of the old value: FIXED and verified 2026-09-01. Root cause was the dev-mode `forgot-password`→`reset-password` token-leak path; no source code changes were required. Verified via two independent raw logs: `docs/verification/auth-fix-verify-raw-1788269804195.log` and `docs/verification/auth-fix-verify-jwt-recheck-1788291898672.log`.) | student_free, **moderator**, instructor, admin, academic_reviewer (⚠️ old doc listed 3 roles; `moderator` has since been added) | Medicine / Year 1 | This is the real account. Login now works normally — no workaround needed. |
| `heavy@hamame.dz` | ~~`testpass123`~~ — **ROTATED 2026-09-12, see notice above.** | **none** (not even `student_free` — created directly by `seed-heavy.ts`) | Medicine / Year 1 | **NEW.** Heavy-content QA account: 50 completed sessions, 150 attempts, streak 45/61, 3 badges, 12 notes. Recreate anytime with `npx tsx prisma/seed-heavy.ts` (wipes + recreates only its own rows). Used for volume/performance testing. ⚠️ **Also now holds an active premium `Subscription`** (granted by this session's activation-code redemption test — see Section 2A). Re-running `seed-heavy.ts` may or may not clear this; not verified. |
| `norole@hamame.dz` | ~~`testpass123`~~ — **ROTATED 2026-09-12, see notice above.** | ⚠️ **`student_free` — no longer role-less** (old doc said "none (deliberately)"; drift predates this session) | Medicine (year null) | Still the negative-permission workhorse for role-gated endpoints, but it is no longer literally role-less — keep that in mind when testing "no role" paths. |
| `seed-author@hamame.dz` | (random — not loggable) | academic_reviewer, admin, instructor | none | Seed fixture; password is `crypto.randomBytes`, unknowable by design. |
| Test Student Two — `student2@hamame.dz` (`e6ec77e4-f56d-431d-b9b2-e3ba8f474601`) | n/a | student | Medicine / Year 1 | Leaderboard fixture; 1 completed session. Re-confirmed in DB this session. |

DB snapshot this session: 24 users; 9 questions (**8 approved + 1 pending** — the
old doc-era "5 questions" has grown from later testing); 7 lessons; 5 badge
catalog rows; both promo codes expired with 1 redemption each; exactly 2
universities. Known deliberate artifacts carried forward: heavy seed data, expired
promo codes + redemption rows, the two universities, faculty/year assignments on
test accounts.

---

## 8. Reference: earlier-session context (still accurate)

- **Soft-delete account policy:** `DELETE /api/users/me` → `status: 'deleted'`,
  PII scrubbed, password invalidated, row + FKs intact. Full reasoning in
  `docs/hamame-user-deletion-policy.md`.
- **API contract deviations:** authoring/review routes use the generic
  `:type` param pattern (`lesson | question`), not literal paths; reject body
  field is `reviewComment`, not `comment`. Re-confirmed from source this session.
- **`requireRole` is the security boundary** for authoring/review/moderation/
  admin groups — unchanged.
- **Only `planned` faculties are hidden;** university scoping is layered (null =
  global), never `{ in: [null, id] }` (NULL semantics match nothing) — see
  `src/lib/university-scope.ts`.

---

## 9. What's genuinely left (in priority order)

### 9.0 New tracked initiative (2026-09-02): MedSparkDZ live gap analysis

A fresh, Playwright-based authenticated crawl of the live MedSparkDZ product
(not the older static/webfetch-only audits) produced
`docs/MEDSPARKDZ_COMPLETE_GAP_ANALYSIS.md` — 37 meaningful gaps (9 MISSING,
19 PARTIAL, 5 DIFFERENT, 4 UNCLEAR), with 3 CRITICAL + 8 HIGH items, a full
route inventory (42 probed, 16 live), and a 4-phase build roadmap. This
supersedes the August audit PDFs where they conflict (e.g. `/revision`,
`/pricing`, `/resources`, `/lessons` are confirmed 404 live on MedSparkDZ,
contradicting earlier assumptions). This is now the active backlog for
Hamame/MedSparkDZ parity work, tracked phase-by-phase below.

**Phase 1 (CRITICAL) — QCM session-builder depth — ✅ DONE, verified in two
rounds (2026-09-03/04).**

*Round 1 — multi-select + live counts + source filter:*
`GET /api/questions/counts` built (reuses `buildQuestionWhere`; returns
`total`/`byUnit`/`byModule`). `SessionBuilder.tsx` unit `<select>` replaced
with a checkbox list (count badges, Toutes/Aucune, "N sélectionnée(s)"), a
live "N questions disponibles" counter that disables Start at 0, and the
existing `source` enum wired to real (not invented) labels — MedSparkDZ's
"Externat/Résidanat" terms were deliberately NOT used since they don't exist
in Hamame's schema; only `hamame_authored` currently has data, so most source
buckets correctly show 0 until official-exam-sourced content exists.
Backend `POST /api/sessions` needed no change — `moduleIds[]`/`unitIds[]`
array support already existed, confirmed by code read rather than assumed.
Verified via `docs/verification/builder-depth-verify-raw-1788559141.log`: a
real 2-unit session created through the UI (`distinct_units: 2` in the DB),
a real 0-result/disabled-start state under `source=Examen officiel`, and a
clean fixture-then-cleanup cycle back to the 8-approved baseline.
**Known, documented limitation (not a bug):** unit multi-select is scoped to
units within ONE already-selected module — a student cannot currently
multi-select units spanning two different modules in one session. This
matches MedSparkDZ's own wizard flow as observed in the original Playwright
spot-check (year → one module → multi-select within it). If MedSparkDZ is
later found to also support cross-module selection somewhere, closing that
gap would need `moduleIds[]` (plural) state in the builder — the backend
already accepts arrays, so this would be a frontend-only change if ever
needed.

*Round 2 — exam-sitting taxonomy + past-exam picker + period filter:*
Taxonomy decision made deliberately light-weight: two new nullable columns
directly on `questions` (`examYear INT NULL`, `sittingLabel TEXT NULL`) —
NOT a separate `exam_papers` entity, and NOT folded into the `source` enum
(sitting metadata and authorship provenance are different concerns). Chosen
because the past-exam picker's actual downstream behavior was never fully
confirmed live on MedSparkDZ (only the wizard's early steps were verified in
the original audit); a heavier schema investment wasn't justified. Migration
`20260101000019_add_question_sitting_columns` applied via the pooler-safe
`migrate diff` + `migrate deploy` pattern (not `migrate dev`), confirmed via
raw `information_schema` output. `buildQuestionWhere` extended once with
`examYear`/`examYearFrom`/`examYearTo`/`sittingLabel`, which automatically
propagated to counts, session creation, and the question-list endpoint — no
separate selection-query change needed, same pattern as Round 1's array
support. The `sittings` breakdown in the counts response was verified to
respect faculty/university scoping via a real raw-SQL probe (hidden
Dentistry faculty → `sittings: []`; Medicine → the tagged pair), not just
assumed. Builder UI got an "Examen passé" section (year + sitting dropdowns,
DB-driven options only, never hardcoded) and a period `De`/`À` range filter.
Verified via `docs/verification/sitting-depth-verify-raw-1788606856.log`:
real zero-state on live untagged data (7/0 questions, disabled start), real
nonzero state and a real UI-submitted session against temporarily-tagged
fixtures (`examYear: 1900, sittingLabel: 'VERIFY-SITTING'` — deliberately an
implausible year so any cleanup failure would be immediately obvious rather
than silently corrupting a plausible-looking real sitting), and full cleanup
back to baseline (8 approved, 0 tagged, `sittings: []`).
**Process note for future rounds:** this task's fixtures were real approved
question rows (tagged then reverted), not dedicated throwaway rows like
Round 1's. Revert was confirmed sound via a supplementary post-hoc audit
(child `question_options` rows intact 4/4 and 4/1, unrelated columns and
`created_at` unchanged, table-wide status/type aggregates identical to
pre-task baseline) — accepted, but future tasks that temporarily mutate real
rows should snapshot the full row *before* mutating, not reconstruct
soundness after the fact.
**Explicitly deferred, not part of Phase 1:** a genuine papers-as-first-class-
entity model (browsable list of past papers, mock-exam-from-a-real-paper
mode) — only revisit if that becomes an actual desired feature, not just a
filter.

**Phase 2 (CRITICAL) — Answer feedback: community percentages + comment
toggle — ✅ DONE, verified 2026-09-04.**

*Spec confirmation:* independently confirmed live TWICE — the original
Playwright spot-check (2026-09-02, session `151569d9-c76f-4b6e-bdae-
14cb1a9c68dc`, question 2/5), then re-confirmed fresh (2026-09-04, a
different question, "Q3") immediately before building, per the standing
"always navigate live before building" rule. Mechanics held exactly across
both checks: inline right-aligned mini-bar + percentage per option
(percentage = community pick-rate, NOT correctness — a correct option can
show 0% on a small sample, and this is expected, faithfully replicated
behavior, not a bug); green border/badge/tint for correct; red/pink border +
grey badge for incorrect; a "voir le commentaire" pill (replaces Vérifier
post-answer) expanding a panel with per-option verdict pills + explanation
text, plus a general explanation. Two minor differences noted on the fresh
check, correctly NOT copied: (a) MedSparkDZ's Vérifier is clickable with
nothing selected and still reveals stats — Hamame deliberately keeps its
existing disabled-until-selected behavior instead, since it's better UX, not
a gap to close; (b) sitting chips render as two chips on some questions
(content-driven, not a mechanics difference).

*Built:* `GET /api/questions/:id/answer-stats` (auth required) returns
strictly `{questionId, attempts, options:[{optionId, percentage}]}` — no
user/session/timestamp data, gated to approved + faculty-visible +
university-scoped questions (indistinguishable 404 otherwise), 400 for
QROC/clinical-case types (percentages only make sense for QCM/QCS). Dedup
rule: newest attempt per `session_question`, matching how scoring itself
works. Small-sample handling: 0 attempts → empty `options: []` (UI hides the
whole block); ≥1 attempt → whole-number percentages plus an always-visible
"Basé sur N réponses d'apprenants" caption, so small samples are labeled,
never silently misleading. Both practice and exam attempts count toward the
denominator (stated explicitly in code). `correctOptionIds` added to the
submit response, **practice mode only** — exam mode deliberately gets
neither percentages nor the comment toggle, since showing correctness before
an exam is graded would leak the answer key.
Frontend: percentage display + "Basé sur N réponses" caption + collapsible
comment toggle wired to the *existing* `explanation_richtext` field (no
fabricated explanation text); toggle correctly absent when a question has no
explanation, confirmed live against a real question with its explanation
temporarily nulled (snapshot-before-mutate, then restored verbatim — see
process note below).
Verified via `docs/verification/answer-stats-verify-raw-1788609899.log`:
real endpoint output against a pre-existing 60-attempt question (percentages
traced back to raw pick-counts on request — 3+5+4+2=14 real picks across 10
non-empty attempts + 50 empty-selection attempts = 60 denominator,
reproducing 5/8/7/3% exactly — the low shares are genuine seeded history,
not a computation error); a dedicated fixture question proving deterministic
50/50/0/0 math; live DOM proof of exam-mode neutrality (correctly
distinguishing a false-negative capture taken mid-request from the correct
re-capture after the response settled); live DOM proof of the no-explanation
state; and full cleanup (fixture rows, sessions, and the temporarily-nulled
explanation all confirmed restored, baseline 8-approved unchanged).
**Process note honored:** this task correctly snapshotted the real
question's explanation text *before* nulling it (per the process note added
after Phase 1 round 2), and confirmed the restore was byte-identical to the
snapshot — this is the pattern to keep using for any future task that
temporarily mutates real rows.
**Bug caught and fixed mid-task, worth knowing about:** the attempt-count
caption initially rendered a missing-space concatenation
("1 réponsed'apprenants"); caught from its own screenshot, fixed, and
re-proven correct in a later capture ("3 réponses d'apprenants") rather than
just asserted fixed.



**Phase 3 (HIGH) — history, ranking, library — ✅ DONE, all four items
verified 2026-09-05.** Live re-check before building (per the standing rule)
found MedSparkDZ's state had drifted since the original crawl: a real
scheduled `Simulation Résidanat` now exists where the gap analysis recorded
none (informational only, doesn't affect this phase), and
`/qcm/hypertombables` rendered its header/filters but no ranked rows this
pass — its subtitle ("les cours et dossiers les plus fréquemment tombés au
résidanat") was the key evidence used below.

1. **Session history** (`/historique`): new **read-only** `GET /api/sessions`
   (paginated, newest-first, per-session + per-unit answered/total/correct
   with unit/module/year/faculty labels; correctness = latest attempt, same
   rule as scoring). No schema change — confirmed no list route existed
   before (only create/detail/answers/hints/submit/results). Verified with
   real fixture sessions (one completed 2/2, one left open 1/2), both
   showing correctly in the DOM with working Continuer/Revoir actions and
   internally-consistent stats (correct ≤ answered ≤ total, checked
   explicitly).

2. **Leaderboard** (`/classement`): engine proven live BEFORE any UI was
   built (real curl output first, not assumed from docs). Cohort scoping
   resolved a real open question: pairs derive from `User.groupBy(faculty,
   year)` at snapshot-generation time (sessions themselves carry no
   faculty/year) — independently confirmed via a raw query finding 2
   qualifying users in Medicine/Year 1, matching 2 snapshot rows and 2
   leaderboard entries exactly. Rules modal describes Hamame's *actual*
   mechanics (rolling 30-day average of completed+scored sessions, replace-
   not-append snapshots, privacy note that only rank/score/name are ever
   shown) — explicitly NOT MedSparkDZ's point-increment model, since that's
   not how Hamame's engine works.

3. **Notes tags/favorites/search** (`/notes`): migration
   `20260101000020_add_note_tags_favorite` (`tags TEXT[] DEFAULT
   ARRAY[]::TEXT[]`, `is_favorite BOOLEAN NOT NULL DEFAULT false`), using
   the exact 6-tag taxonomy from the gap analysis (difficile/facile/
   important/a_reviser/compris/piege) — enforced server-side, proven via a
   real 400 rejection on an invalid tag value, not just client-side
   validation. Search, per-tag filter, and favorites-only filter all
   verified against real fixture notes.

4. **"Couverture par module"** (`/couverture`) — deliberately NOT named or
   framed as MedSparkDZ's "Hypertombables," because the two measure
   different things: MedSparkDZ's live subtitle confirms it ranks
   **exam-appearance frequency** (which Hamame has no exam-paper corpus to
   replicate yet — the sitting-taxonomy columns added in Phase 1 are the
   future bridge for this), while this feature counts **approved questions
   per module** (bank coverage). The UI's live-rendered subtitle states this
   distinction explicitly in French rather than implying parity with a
   metric Hamame doesn't actually compute — verified this disclaimer
   renders verbatim in the DOM, not just exists in source.

Verified via `docs/verification/phase3-verify-raw-1788616572.log`. One noted
gap in the log, disclosed rather than hidden: the fixture "open" session's
raw UUID was lost to console truncation before it could be captured (the row
itself, its stats, and its confirmed deletion are all still proven via other
means in the log — only the bare id string is unrecoverable). No real
question/unit rows were mutated this round (only sessions/attempts/notes,
all fixtures, all deleted); cleanup confirmed via explicit before/after
counts (2 sessions + 2 notes pre-cleanup → 0/0/0/0 post-cleanup, re-confirmed
by a fresh post-cleanup API call from the test account itself, not just a DB
query).

**Phase 4 (MEDIUM/LOW) — account/access polish — ✅ DONE, all six items
verified 2026-09-05.** OAuth and EN/FR remain deliberately untouched
(making the pre-existing `uiLanguage` field settable via preferences is not
toggle UI — no sign-off needed for that, but no toggle UI was built either).
(✅ Update 2026-09-28: EN/FR sign-off granted and the full toggle built — §14.)

1. **Reset-password confirm page** (`/reset-password?token=`): new frontend
   page, backend already existed. Verified with a real single-use 64-char
   token (traced by first/last 8 chars, not the full value) through a
   complete cycle: invalid-token error state → real reset → login with new
   password (real JWT returned) → restored via the settings UI → login with
   the original password confirmed successful. Not asserted — proven at
   every step.

2. **Change-password — verify-only, correctly NOT rebuilt.** Discovered
   during this task's own findings-report that this was already fully built
   and verified in an earlier session (backend + settings card). Confirmed
   generic-400-with-no-mutation on wrong current password, then confirmed
   the existing UI genuinely works via a full change→restore→login cycle.

3. **`PUT /users/me/preferences` 501 stub → real persistence.** Zero
   migration needed — `User.uiLanguage/theme` and a `NotificationPreference`
   table already existed. Collision-checked against the separate
   `push_preferences` table (different table, different columns, confirmed
   via `information_schema`, not assumed) — no conflict. One real subtlety
   caught: a mirror-restore left a functionally-equivalent-but-not-
   byte-identical row behind (`enabled: true` vs. the true pre-state of zero
   rows) — caught and explicitly deleted for an exact restore, not just a
   "close enough" one.

4. **Friends search** (`GET /users/search`, new): confirmed via schema read
   that Hamame has no `username`/`handle` column (unlike MedSparkDZ's
   `@username` search) — exact-email-or-name-prefix (≥3 chars, cap 10,
   `id`+`fullName` only, self and soft-deleted excluded) is the stated,
   honest substitute, not a silently narrower feature. UI verified with a
   real search → send → "Demande envoyée" → confirmed real `pending`
   friendship row created → deleted.

5. **Révision-due dashboard widget**: surfaces `GET /reviews/due` count
   only. Explicitly checked — grepped both the backend route file and all
   of `web/src` for "efficacy" and found zero hits anywhere in the
   codebase, so the widget does not invent a stat that doesn't exist.
   Verified nonzero (1 due) and zero ("À jour") states live.

6. **Drive breadcrumbs + PDF viewer**: resource detail endpoint extended to
   carry faculty/year *names* (not just IDs) so breadcrumbs need no extra
   round-trip; embed gated to actual PDF file extensions only (regex-tested,
   non-PDF types keep download-only). Verified live with real breadcrumb
   navigation and a rendering iframe.

Full evidence in `docs/verification/phase4-verify-raw-1788630772.log`.
**Known outstanding item, not part of this phase, flagged twice now:** the
`docs/HAMAME_MASTER_HANDOFF.md` vs `HAMAME_MASTER_HANDOFF (1).md` duplicate
from an earlier browser-download mix-up is still unresolved — see the fix
command noted after Phase 2's close-out. Worth doing before it causes a
future session to read the wrong file.

**Phase 5 (MEDIUM/LOW) — player polish + history mode — ✅ DONE, all seven
items plus two diagnostics verified 2026-09-05.**

1. **P4 QST rail + progress %**: horizontal numbered-button strip (adapted
   from MedSparkDZ's sidebar layout to fit Hamame's single-column design,
   not a blind copy), wired to real current/answered session-question
   state, with a live percentage.
2. **P5 course + sitting chips**: chips render from real `unitName`/
   `moduleName`/`examYear`/`sittingLabel` fields already added in Phase 1 —
   no schema change. Untagged questions correctly render no chip at all
   (verified live: nulls → absent, not a placeholder).
3. **P7 report/flag wiring**: backend endpoint confirmed pre-existing via
   both a code read and a real live `201` (not assumed), UI maps
   MedSparkDZ's 3 error-type categories to Hamame's existing
   `reason`/`severity` shape.
4. **P12 simulations history (cheap half only)**: added `?mode=` to the
   Phase 3 history endpoint (`practice`/`exam`, 400 on anything else) plus
   an "Examens" tab on `/historique`. The "big half" (a real scheduled-
   simulations system) was explicitly NOT built — MedSparkDZ now has a live
   scheduled `Simulation Résidanat`, which is new information worth a
   product decision, not a default build (see below).
5. **M8 strike-through toggle**: pure local UI state, clears on selecting
   the struck option (forgiving), disabled after submit.
6. **P15 activation hint**: correctly re-scoped after discovering
   MedSparkDZ's live hint is generic entry-point guidance, not a real
   pre-redemption lookup — building an endpoint that reveals what a code
   unlocks before it's consumed would create a code-validity oracle
   (security downside for a cosmetic parity win). Shipped: static guidance
   copy only, no new backend.
7. **P16 rank/stats colocation**: added a rank chip to the profile page
   sourced from the existing Phase 3 leaderboard, gracefully omitted when a
   profile has no faculty/year (matches `norole`'s existing behavior
   elsewhere).

**Diagnostics only, nothing built from either:** MedSparkDZ's mobile view no
longer has a fixed bottom tab bar (confirmed live — closes the old P19
question as **N/A due to live drift**, not a Hamame gap). The MedSparkDZ
theme toggle was re-tested **headed** (not headless) and is confirmed
genuinely broken on their live site (identical background/class
before/after click) — informational only, not a Hamame item.

**Two things disclosed rather than smoothed over:** (1) the first M8 test
harness used a `button[aria-pressed]` selector that also matched the
unrelated "Marquer pour revoir" toggle, producing a false negative on a QROC
question — root-caused, the harness (not the app) was wrong, fixed and
re-proven; (2) a full-project backend `tsc --noEmit` timed out twice with no
output before a captured run confirmed `exit 2` with errors **only** in the
pre-existing, already-known `verify-resources-raw.ts` script — all five
files touched this phase are type-clean. This confirms the **backend**
only; frontend (`web/`) type-safety still rests on zero-page-error browser
runs, not an independent `tsc` pass — worth tightening in a future pass.

One test artifact this round was a full disposable **account**, not just
fixture rows — created via real browser signup (never a SQL insert) and
removed via the platform's own `DELETE /users/me`, confirmed to follow the
documented soft-delete policy exactly (status → `deleted`, email scrubbed to
`deleted-<uuid>@hamame.invalid`, row persists). Side-effect audit confirmed
zero subscriptions/payments/activation-code redemptions from this account,
and the one `redeemed` code in inventory predates this task by 12 days,
untouched.

Full evidence in `docs/verification/phase5-verify-raw-1788701549.log`.
**All CRITICAL, HIGH, MEDIUM, and LOW items from the original gap analysis
are now closed.** What remains is explicitly gated on product decisions, not
default build work: Google OAuth (M9), an EN/FR UI toggle (P14 — ✅ signed off
and built 2026-09-28, see §14), a real
scheduled-simulations system (P12, upgraded from "deferred" to "worth
deciding" now that MedSparkDZ has a live example), and whether Hamame's
session builder should support cross-module unit selection (only if a fresh
live check finds MedSparkDZ actually does this somewhere the original
spot-check didn't cover).

**Phase 6 (hygiene + LOW polish + observations) — ✅ DONE, verified 2026-09-07.**

Task 0 (docs hygiene): the `(1).md` duplicate mix-up recurred (canonical path
staged-deleted, only `(1).md` on disk). Verified via punctuation-insensitive
header diff that `(1).md` is a strict superset continuation (41 HEAD headers
vs 46; the single HEAD-only header is the same §2 renumbered 16→18), then
moved it back to the canonical filename (`git mv` refuses untracked sources;
`Move-Item + git add`). Gap-analysis §24 checklist ticked for all Phases 1–5
closures, gates, and the P18 SKIP / P19 N/A dispositions.

Task 1 (frontend type-clean, was blocking): `npx tsc --noEmit
-p web/tsconfig.json --incremental false` → **0 errors** (97.8s first run,
44.7s post-edit re-run); `npm run build --prefix web` → **exit 0** (176.2s,
140.7s post-edit). No strict loosening, no ignores. Backend re-verified in
the same pass: tsc exit 2 with errors ONLY in pre-existing
`verify-resources-raw.ts`. Next 16.2.10 bundled docs checked first — the only
relevant breaking-change class (v15 async request APIs) is server-side; all
touched files are "use client" components, so no doc-driven changes.

Task 2 (P17 sitting time presets): live check found NO per-paper time on
MedSparkDZ (Mode Examen switch only) → scaled down to presets-by-count per
the brief's own fallback. One constant, `EXAM_SECONDS_PER_QUESTION = 90`,
documented as Hamame's convention: exam mode + sitting picked + untouched
time control → smallest preset ≥ count×90s, with an on-screen basis line
("Proposé d'après N questions × 90 s — modifiable"); manual override wins
permanently. Verified: proposed 600 vs override 1800 in DB rows; no
exam_papers entity; neutrality untouched.

Task 3 (LOW bundle): (a) practice count-up pill from existing `startedAt`
(1:25→1:41 monotonic; exam countdown separate branch, unchanged,
`aria-live="off"` vs the countdown's polite); (b) reusable `BackLink`
(router.back with history.length>1 else fallback href, French aria-label) on
historique/classement/couverture/notes (resource detail already had one;
player keeps Quitter); (c) French `title=` on state-driven disables only
(year/module/sitting prerequisites, submit, Valider, Prev/Suivant) —
transient loading states skipped (their labels already explain), and the
known limitation is stated (native title doesn't fire on disabled elements;
matches the reference pattern literally); (d) exam-mode trust notice next
to the mode switch, worded from Phase 2 mechanics exactly.

Task 4 (mobile 390×844 headed): no h-scroll anywhere, drawer opens/Esc/focus
returns to a button, builder→started session, player five interactions, all
four pages. Triage: 44×24 switches pass WCAG 24px AA (reported, not fixed);
16px native inputs sit inside full-width min-height labels (standard, not
broken). ONE genuine breakage found and fixed: fixed stacked session nav is
181px tall on mobile vs 112px page padding → 69px of content slidable
underneath, and the Valider CTA was literally untappable (Playwright
intercept errors from both the nav and the floating timer pill). Fix: player
`pb-28` → `pb-60 sm:pb-28`, re-proven by a successful mobile Valider click
with before/after captures.

Task 5 (UNCLEAR, observe-only): `/signup` exists (15-faculty form, no Google
button — OAuth drift); OUTILS classified (wand→Indice IA modal = AI;
bottom-doc→Mes notes panel = non-AI; green-book→AI-fed course notes = AI;
pencil arms highlight, no persistent mark observed; bookmark/chart/book/bulb/
chat unconfirmed, not guessed); results = Session Terminée modal (per-mode
Tallies, /20, time stats — deltas listed, nothing built); simhistory still
year-picker-only; x-module CLOSED permanently (checkbox state resets on
module switch). New gap-analysis §25 appendix holds it all.

Task 7a (only optional taken): `lowBalance` server flag on
`GET /ai/credits` (<20% rule moved server-side), client computation deleted
(grep: zero matches); (b)/(c) assessed and skipped (recommendedNext needs
real per-unit accuracy aggregation — not "smallest"; submittedAt needs a
migration — likely skip per Rule 6).

Full evidence in `docs/verification/phase6-verify-raw-1788779263.log`.
Cleanup: 1900-tags reverted, all VERIFY/auto-named sessions + children
deleted, norole at 0 sessions, baseline 8 approved / 0 tagged / sittings []
re-curbed from the test account.

**What a future decision-gated phase would cover (ONLY what Task 6
sign-offs produce — nothing beyond; NOT yet numbered as "Phase 7" — see the
real Phase 7 entry below, which is a different, already-completed pass):**
- Google OAuth — ONLY if signed off. Biggest risk: consent-screen + app
  verification calendar time, not code. Needs: provider setup,
  account-linking rule for existing email users, soft-delete interaction
  review. Live today: no Google entry on /login or /signup (drifted away).
- EN/FR toggle UI — ✅ SIGNED OFF and BUILT 2026-09-28 (see §14; supersedes
  the "ONLY if signed off" gate below). Original sizing was 43 files / 868
  accented chars; measured going in at 51 files / 926 chars; executed as
  recommended — hand-maintained lookup table (a), `en` typed so `tsc` enforces
  completeness.
- Scheduled simulations — ONLY if signed off. Last live fields: 4 sept.
  2026, 20:30, 180 min, 150 Q, Affichage registration. Needs simulations
  table + scheduling job at minimum.
- Cross-module multi-select — CLOSED, do not queue (see Task 5 above).
- Per-mode scoring (/20, Tout ou rien/Partiel), results time stats — NEW
  candidate from Task 5 deltas, needs a product decision first.

**Final line (Phase 6):** backend `tsc` exit 2 (only pre-existing script
errors), frontend `tsc` exit 0 (97.8s / 44.7s), `next build` exit 0
(176.2s / 140.7s). All wall-clock, all captured.

**Phase 7 (fresh live discovery pass, observation-only) — ✅ DONE, verified
2026-09-0x.** With all 37 original gap-analysis items closed (Phases 1-6),
this was a from-scratch re-walkthrough of MedSparkDZ end-to-end — not a
re-check of known items — to catch anything the original audit (by now
weeks old) missed or that has appeared since. Nothing was built; findings
went into a new gap-analysis §26 appendix.

**Result: quasi-clean.** Zero CRITICAL, zero HIGH findings. One MEDIUM, ten
LOW, and four drift-corrections to prior findings.

- **N3 (MEDIUM) — MedSparkDZ's exam mode is enforced client-side only**
  (`?examMode=1&examDuration=65` as a URL param): reloading the bare URL —
  exactly what clicking "Continuer" from history does — silently drops the
  session back into practice mode with Vérifier re-enabled. **Confirmed by
  contrast that Hamame does NOT have this bug** — Phase 2 and Phase 6 both
  independently documented exam-mode gating as enforced server-side
  (`correctOptionIds` withheld from the API response in exam mode, not just
  hidden by the client). This is a genuine quality point worth remembering,
  not just a MedSparkDZ curiosity: don't ever "simplify" Hamame's exam mode
  toward a client-side-only pattern.
- **N4 — `EXAM_SECONDS_PER_QUESTION = 90` is now independently confirmed,
  not just assumed.** Phase 6 picked 90s/question as "Hamame's own
  documented convention, not copied from anywhere." This pass measured
  MedSparkDZ's live exam countdown directly (43 questions → 65 minutes =
  90.7s/question) and found it matches almost exactly. Coincidence or not,
  the constant no longer needs the "arbitrary but reasonable" caveat.
- **N5 — first full exam-mode E2E capture** (43 QCS, scored 7/43, 3.26/20):
  documents MedSparkDZ's real "Examen Terminé!" modal (per-mode-scoring
  notes, total time, per-course breakdown) and its in-place review flow
  (colored QST rail, community %, comments) — useful reference detail for
  any future results-screen parity work, not something to build now.
- **N1/N2 (LOW) — two previously undocumented header dropdowns**:
  a revision-notifications bell (brain icon) and a new-courses bell (book
  icon), plus a main notification bell with Tout/Social/Prix/Système tabs.
- **Drift corrections (supersede prior findings, do not just add
  alongside them):** the MedSparkDZ theme toggle, diagnosed as genuinely
  broken (headed test) in **Phase 5, is now fixed live** — that Phase 5
  finding is stale as of this pass, not currently true. Also: the exam
  picker's year range has extended to 2005-2025 (was narrower), leaderboard
  rules now describe bonus points for hints/sessions/daily activity, ECOS
  is confirmed to still be an empty shell, and Studio has a 4th tab
  ("Enregistrés," locked) not previously noted.
- **Mobile (390x844):** zero horizontal-overflow issues across 13 routes
  checked; no fixed bottom tab bar exists (re-confirms Phase 5's P19 N/A
  finding — still correct, not superseded).

**Disclosed side effect, accepted as necessary:** capturing the exam-mode
results screen (N5) required completing one real exam session on the
MedSparkDZ test account — this is unavoidable, since the results screen
cannot be observed without actually finishing a real exam. This changed the
test account's real score (60→80) and monthly rank (#143→#142) on
MedSparkDZ's own leaderboard. No activation code was consumed, no account
was created, and no Hamame setting was touched. Evidence in
`%TEMP%\opencode\phase7-live\` (JSON + PNGs, including a `mobile/`
subfolder).

Full findings in `docs/MEDSPARKDZ_COMPLETE_GAP_ANALYSIS.md` §26. No Phase 8
build work is queued from this pass — the one MEDIUM finding (N3) is a
confirmation that Hamame is already correct, not a gap to close, and the
ten LOW items are informational/reference material rather than an active
backlog. (Note: "Phase 8" below reuses the number for a different,
design-scoped pass approved later — it is NOT the queued build work this
paragraph declines.)

**Phase 8 (design / animation / UX-UI parity pass) — ✅ DONE, verified
2026-09-08.** Full visual + interaction-feel alignment with MedSparkDZ,
measured live (HEADED Chrome DevTools) rather than from the drifted
15-Aug spec PDF (whose hex/px values extract as unreadable placeholders —
only its layout/copy/invariant descriptions were usable).

- **Palette reversal (approved checkpoint):** Blue → Violet `#2563EB →
  #5B54E8 → #7C3AED` replaces volt-lime/navy, reversing the §2C brand
  decision. Structural approach copied (dark shell, gradient accent bands,
  glow elevation); hues are Hamame's own at matched energy (measured
  MedSpark stops S 75–95%/L 48–59%; ours S 76–83%/L 53–62%). White-text
  ratios 5.17/5.41/5.70 (AA PASS — MedSpark's own orange CTAs fail this).
  Checkpoint ran dashboard-only first (preview screenshot, then revert),
  which caught two real issues fixed in rollout: CTA text dark-on-blue
  (≈3.7 FAIL → white, required) and accent KPI numerals (→ white).
  CTA shape stays Hamame's solid + full pill (approved decision c —
  gradient CTAs can't hold contrast across their range).
- **Tokens:** `tokens.css` still the single source; added `--color-on-accent`
  (white), `--color-accent-soft` `#8FB0FF` (small accent text on dark:
  8–9:1 vs saturated blue text ≈3.7 FAIL), `--ease-standard` +
  `--duration-fast/base/slow/enter`. Surfaces/text/semantics untouched.
- **Motion (all live-measured, single ease `cubic-bezier(0.4,0,0.2,1)`):**
  150ms colors, 200ms pills, 300ms tabs/options, 150ms dialog-enter (new
  `hamame-dialog-enter` wired into `Modal`); skeleton re-timed to live
  2s pulse; QST rail resized to measured 48px/20px + ring (no scale-110,
  disclosed deviation). Radii/spacing already matched (12/18/24px,
  16–24px card padding) — no churn.
- **Reference values captured for the record:** Poppins everywhere,
  60px/900 flat hero (PDF "gradient hero" claim wrong live), profile cover
  `linear-gradient(to right, #F97316, #EC4899, #7C3AED)` 96px, Radix menu
  panel (#121216, 18px, 150ms enter), QST/player state styles, exam
  countdown re-confirmed 90s/question.
- **Verification:** `npx tsc -p web/tsconfig.json` exit 0; zero Playwright
  pageerrors across all before/after runs; 15 before/after screen pairs
  (heavy@hamame.dz); computed proofs (white-on-blue CTA, 48px rail).
  Raw logs: `docs/verification/design-pass-verify-raw-1788815905889.log`
  (reference) + `...-1788868536097.log` (rollout). Edits are className /
  token / keyframe only — no handler, route, data, ARIA, or copy change.
  Disclosed: tree had pre-existing uncommitted work (untracked Phase dirs,
  dashboard/review/index/types hunks) untouched by this pass; residuals
  (faculties:88 ghost CTA, danger dark-text, scaffold page) pixel-identical.
  Infra recurrences: API tsx-child silent death (killed + relaunched, login
  200 re-verified), flaky shell/filesystem episodes.

**Final Sweep (notification center + remaining loose ends) — reported DONE
2026-09-0x. ⚠️ Accepted from executor summary, NOT independently reviewed
against a raw verification log the way every phase through Phase 8 was.**
This distinction matters — say so if this entry is ever relied on for
something high-stakes; re-request the raw log
(`docs/verification/final-sweep-verify-raw-1788967807435.log`) first if so.

- **Notification center — now genuinely built** (backend: 5 endpoints +
  friend-accept/activation-redeem hooks; frontend: header bell + badge +
  Tout/Social/Prix/Système dropdown + `/notifications` page). This
  **supersedes** the A1 finding from the prior task ("flag as functional
  gap, do not build") — that instruction was explicitly overridden by the
  user's direct go-ahead to build everything, not an executor decision.
  Per the summary: proven with real HTTP status codes and real UI clicks
  (unread-badge 2→1 on click), fixtures cleaned up, `heavy@hamame.dz`'s
  pre-existing rows restored to unread.
- **Fullscreen toggle** built and reportedly verified (aria-pressed +
  Esc-sync). **Sound toggle deliberately NOT built** — correct call:
  Hamame has no audio anywhere, so a mute button would be dead UI with
  nothing to control.
- **History group header** ("N sessions · X% global") — read-only
  aggregate, reportedly added.
- **A2/A3 finalized:** the wrong-option danger-token translation and QST
  gradient from the design pass, PLUS the corrected profile-cover
  implementation (integrated overlap, not the rejected disconnected-band
  version from the earlier checkpoint).
- **Deferred, with stated reasons:** per-question notes panel + highlighter/
  bookmark/chart icons (need a product spec first), an unconfirmed chat-bubble
  sighting, plus the standing decision gates (OAuth — code complete §16, live
  test blocked on credentials; scheduled sims — built §15) and shared
  sessions (N/A, out of V1 scope by original design). (Per-module
  performance breakdown closed 2026-09-28 — §17.)
- **Reported verification:** `tsc` exit 0, `next build` exit 0, zero
  Playwright page errors across all runs — but this comes from the
  executor's summary, not a raw log this session independently checked
  line-by-line the way Phases 1–8 were.

1. **Judge the AI output for both AI features, once the key exists** (unchanged):
   `npm run ai:backfill-explanations -- --dry-run` (read the 3 explanations for
   medical accuracy) and `npm run verify:hints:ai` (~8 Haiku calls). Add
   `ANTHROPIC_API_KEY` to `.env` only when doing this — still absent, confirmed
   via server log this session.
2. **The one real remaining PRD/MVP compliance gap, deliberately deferred by
   choice:** automated self-service payment (CIB/SATIM-class Algerian gateway).
   Manual-assisted flow remains. This is a recorded product decision, not an
   oversight — disproportionately painful integration for a solo portfolio
   project; revisit only if moving toward a real launch.
3. **Small, real, newly-tracked gaps (not urgent):**
   - `GET` list of an author's own drafts (only aggregate stats exist today —
     re-confirmed this session)
   - `submittedAt` column for the review queue (currently `createdAt`-sorted —
     re-confirmed this session)
   - `PUT /api/users/me/preferences` still 501 (the working preference center is
     push-only, `/api/push/preferences`)
   - `GET /api/progress/readiness` has no recommended-next-session field
   - `GET /api/ai/credits` has no low-balance flag (client currently computes
     the <20%-of-allowance threshold itself)
   - ~~Hamame Drive / "Spark Drive" has no frontend~~ — **DONE, see Section
     2D.** Backend + frontend built from scratch (no backend actually existed
     before this) and independently verified via raw SQL, HTTP, and DOM
     evidence.
4. **Other PRD Version 2 items not yet built:** AI Study Assistant (chat), AI
   Note Maker, Answer Locator (needs semantic search), FSRS-class spaced
   repetition (SM-2-inspired interim stands), offline download for Premium.
   **⚠️ Old-doc list corrected:** "push notifications + preference center" and
   "predictive exam-readiness indicator" were listed as unbuilt but **are built**
   — push subscriptions + preference center + daily reminder job ship today
   (migration 15, `/api/push/*`, settings toggles), and
   `GET /api/progress/readiness` powers the dashboard/profile readiness cards.
5. **Cosmetic, carried forward:** `@types/node-cron` redundancy was fixed in the
   cosmetic pass; the "undocumented pre-existing flashcards work" lesson has now
   surfaced a third time (migration #10 missing from the old doc's table) —
   keep assuming nothing about "clean builds."


**Explicitly out of scope by decision (not oversights):** live real-time
"Challenge" infrastructure (websockets), teams/groups, native mobile apps,
community discussion threads, institutional pilot, multilingual AI-narrated
audio — and the payment gateway above until launch becomes real.

---

## 10. Files in this handoff bundle

- `docs/HAMAME_MASTER_HANDOFF.md` — this document (supersedes all earlier versions)
- `docs/hamame_prd_updated.md` — PRD with `[MBset-inspired]` and
  `[MedSparkDZ-confirmed]` additions (present in repo; FR-65/BR-18 added this
  session, see Section 2A)
- `docs/hamame_api_contract.md` — updated this session: Activation Codes
  endpoints, Resources ("Hamame Drive") endpoints, session-creation `sort`/
  `examMode`/`showStats` params
- `docs/verification/` — raw closeout evidence for Part 1 session-builder
  (sort/examMode/showStats) + study-timer screenshots: see
  `docs/verification/README.md`, `sort-by-year-raw-*.log`,
  `opencode-shots/`. Section 2C's live-DOM captures (empty states, form
  errors/success, nav-consistency proof across 6 routes) were produced the
  same way but **not yet confirmed saved to this folder** — save them here
  before the next session if they aren't already, per this project's own
  "raw evidence must persist on disk, not just in chat" standard.
- `web/src/lib/nav.ts` — **NEW this pass.** Single source of truth for
  `PRIMARY_NAV`/`SECONDARY_NAV`, consumed by `web/src/components/AppHeader.tsx`.
  Do not reintroduce per-route `HEADER_NAV` arrays — that was the exact bug
  fixed in Section 2C.
- `docs/hamame_database_schema.md` — updated this session: `activation_codes`
  and `resources` tables added
- `MEDSPARK_CROSS_REFERENCE_AND_ROADMAP.md` — NEW this session; not yet
  confirmed committed to the repo — verify `git log --follow -- <path>` before
  assuming it's tracked
- `MBSET_GAP_ANALYSIS.md` — ⚠️ **referenced by the old doc but NOT present in the
  repository** (see Section 6) — recover or declare lost
- Older reference docs in `docs/` (`hamame-user-deletion-policy.md`,
  `hamame_mvp_broad_scope_v2.md`) remain valid background, superseded by this
  document wherever they conflict. The original `HAMAME_HANDOFF.md` is not in the
  repo either — its content is fully absorbed here.

**Carried-forward-unverified register** (honest accounting, per the
re-verification discipline): Defender exclusion status; AgentRouter wallet
state; Cursor Pro subscription status; leaderboard ranking math and friends flow
(not re-tested; code present); promo grant/extend math (artifacts confirmed, math
not re-run); flashcard dedup specifics; SM-2 formula internals (file unchanged);
4.11 cosmetic pass contents. Everything else in this document was checked against
the live codebase, database, or API during this update.

---

## 11. Production deployment + email delivery — DONE (2026-09-28)

**Live URLs (confirmed working by the owner on the live sites):**
- Frontend (Vercel): `https://hamame-platform-wcpk.vercel.app`
- Backend API (Railway): `https://hamame-platform-production.up.railway.app` (API base: `…/api`)

**Wiring:**
- Vercel project imports `hamamebouchareb/hamame-platform`, root directory `web`,
  env: `NEXT_PUBLIC_API_URL=https://hamame-platform-production.up.railway.app/api`,
  `NEXT_PUBLIC_VAPID_PUBLIC_KEY=<public VAPID key from web/.env.local>` (public, not secret).
- Railway backend `ALLOWED_ORIGINS=http://localhost:3001,https://hamame-platform-wcpk.vercel.app`
  (comma-separated; `CORS_ORIGIN` remains the legacy fallback — see `src/app.ts`).
- `web/src/lib/api.ts` already read the API base from `NEXT_PUBLIC_API_URL` — no fix needed.

**Email delivery via Resend (new — this session, warn-only policy):**
- `src/lib/email.ts` — Resend HTTPS API via plain fetch (zero new npm deps).
  Env: `RESEND_API_KEY`, `EMAIL_FROM`, `FRONTEND_URL` (must be the Vercel URL in
  production — a `>`-for-`.` typo here once produced broken links; fixed).
- Register sends the verification email best-effort (response carries
  `verificationEmailSent`); new `POST /api/auth/resend-verification` (auth,
  idempotent); `POST /api/auth/verify` unchanged; login never gated.
- `POST /api/auth/forgot-password` sends the reset email best-effort; response
  stays generic (anti-enumeration — no sent flag).
- `emailVerifiedAt`/`phoneVerifiedAt` added to `toUserResponse` + both
  `safeUserSelect`s (auth + users routes) so `AuthContext` sees them.
- Frontend: `/verify?token=` page (auto-submit + manual fallback),
  `VerifyEmailBanner` on the dashboard (renders only when unverified, dismissible),
  register-page notice; `/reset-password` hides the token field when `?token=` is
  present (manual paste kept as fallback).
- No migration (columns already existed). Owner-confirmed live: verification email
  arrives → `/verify` succeeds → banner clears; reset email arrives → new-password
  flow works.

**Commits (all pushed to `main`):** `07a47f0` (verification build), `8647526`
(password-reset via Resend), `376ab78` (reset-page token-field cleanup).
`tsc` + `next build` both green (run in the owner's terminal — the agent sandbox
shell was hung for the entire session, so all command execution went through the
owner; file edits were the agent's).

**⚠️ Working-tree note (2026-09-28):** at commit time the tree held unrelated
uncommitted changes (deleted docs scans/PDFs, modified historique/profile/
sessions pages, AppHeader, AnswerOption, nav.ts, package.json, untracked e2e/,
playwright.config.ts, three src/scripts/*verify*.ts). They were deliberately left
untouched — commit or discard them on purpose.

---

## 12. Session closeout — 2026-09-28 (working-tree cleanup + §2D encoding verdict)

### 12.1 Working tree cleaned — committed as `f9db1af` (not discarded)

The 2026-09-28 uncommitted changes turned out to be the complete Final Sweep
frontend (notification bell + `/notifications` nav entry, player fullscreen
toggle, history group headers, profile cover band, AnswerOption danger-token
translation, QST gradient) plus real tooling (Playwright smoke config +
`test:e2e`, three VERIFY-fixture audit scripts). Verified before committing:
backend `tsc -p tsconfig.json` exit 0, frontend `tsc --noEmit` exit 0.
Dispositions for the non-code items: the 5 deleted doc binaries were
**restored** (`git checkout -- docs/`), not committed as deletions — second
recurrence of the §0 accidental-loss pattern on the same class of files
(a deliberate deletion is a one-liner to redo). `docs/screenshotes/`
(~101 MB phone-camera dump) and `docs/medspark_audit_report.pdf` (1.7 MB raw
input whose findings are already transcribed into the gap-analysis doc) stay
**untracked on disk**; `docs/screenshotes/` is now gitignored so a future
`git add -A` cannot commit the 101 MB by accident. Only remaining untracked
file after the commit is the audit PDF, by choice.

### 12.2 §2D "app-wide encoding bug" — verdict: NOT A BUG (closed, no code fix)

Byte-level investigation (all comparisons on raw bytes / hex, never console
glyphs) proved every layer is correct UTF-8 end to end:

- **Source files:** `web/src/lib/nav.ts` bytes around "Paramètres" are
  `63 c3 a8 74` — correct UTF-8 for `è` (U+00E8). `new TextDecoder('utf-8',
  {fatal:true})` passes on all touched files. The `??` seen in `git diff`
  output is the Windows console (active codepage **850**) misrendering UTF-8
  bytes, not file corruption.
- **Seed → DB:** `prisma/seed.ts` is valid UTF-8; Postgres reports
  `server_encoding=UTF8`; the stored university name is 42 chars / 47 bytes
  with hex **byte-identical** to the UTF-8 encoding of the seed literal
  (`c3a9` = é, `e28094` = em-dash), round-trip clean for both universities
  (proof script was `tmp-` scratch, since removed).
- **API JSON:** live `GET /api/plans` returns
  `Content-Type: application/json; charset=utf-8` (Express `res.json()`
  default). Grep over `src/` found no `latin1`/`binary`/manual-encoding path
  anywhere — there is no code that could corrupt non-ASCII strings.
- **Live DOM:** the committed verification logs themselves contain correct
  `Référence` in captured DOM bytes (`...eference">Référence</option>...`,
  `...ospital · Référence</span>...`) — the "RǸfǸrence" in §2D was how codepage
  850 rendered those same bytes in the terminal at review time.

**Standing rule from this:** on this machine, never judge encoding from
rendered console text — compare hex/codepoints. This also explains the seed
script's console output: `console.log` of correct UTF-8 strings to a cp850
console. Nothing to fix in the app for any of it.

**One real (trivial) gap found and fixed in passing:** `GET
/api/users/me/export` explicitly set `Content-Type: application/json` with no
charset (the only endpoint overriding Express's default). Now
`application/json; charset=utf-8` (commit `f9db1af`).

### 12.3 Stale-doc correction

`AGENTS.md` claimed `PUT /api/users/me/preferences` was still a 501 stub —
false since the Phase 4 build (real persistence in `src/routes/users.routes.ts`,
comment-marked "was a 501 stub"). Corrected, and the codepage/quoting/
no-phone-dump gotchas from this session recorded there.

### 12.4 Auth rate limiting — BUILT and live-verified (2026-09-28)

The open hardening item is now closed for the brute-force + quota-burn vectors:
new `src/middleware/rateLimit.ts` (in-memory sliding window, zero new deps —
same precedent as `src/lib/email.ts` using plain fetch). `limitEmailSends`
(5 per 10 min per IP per endpoint) fronts `register`, `forgot-password`,
`resend-verification`; `limitLogins` (20 per 10 min per IP) fronts `login`.
429s use the standard `{ error: { code: "RATE_LIMITED", message } }` shape plus
`Retry-After` (seconds), so the web client (`apiFetch` surfaces any
code/message) needed no change. Deliberately NOT throttled: `reset-password` /
`verify` (unguessable single-use tokens, nothing to brute-force, no email
sent) and `change-password` (already authenticated, no email sent). Client IP
is the LAST X-Forwarded-For entry (the one Railway itself observed — immune
to XFF-spoof framing/evasion with a single proxy hop); per-process Map
documented as single-instance-appropriate, revisit only for horizontal scale.
API contract doc records the 429 behavior.

**Verified live** (`tmp-` scratch harness, since removed): 22 sequential bad
logins → exactly 20× `401 INVALID_CREDENTIALS`, then 2× `429 RATE_LIMITED`
with `Retry-After: 598`, standard shape. The email-endpoint bucket was NOT
live-fired on purpose (each probe would send a real Resend email — quota
protection is the point); it shares the identical factory + wiring, reviewed
in `auth.routes.ts`. Backend `tsc` exit 0. **Caught during verification:** the
dev server had been started WITHOUT `tsx watch`, so the first probe ran
against stale pre-middleware code (22× 401, no 429) — restarted with `watch`
and re-proven.

---

## 13. Push + prod verification + SMS provider (2026-09-28, same day)

### 13.1 Push + production smoke — DONE

`f9db1af` + `d0d40eb` pushed (`dd736ed..d0d40eb main -> main`). Prod smoke
(quota-safe probes, scratch harness since removed):
- `GET /api/plans` → 200, `charset=utf-8`, 2 plans (API up on Railway).
- Vercel `/login` → 200 (frontend up).
- **Limiter confirmed live on prod** (Railway redeploy lagged the first probe:
  21× 401 immediately after push, then 20× 401 + 429 `RATE_LIMITED` with
  `Retry-After` on re-probe — deploy propagation, not a code issue).

### 13.2 SMS provider for phone-only accounts — BUILT (Twilio, warn-only)

New `src/lib/sms.ts` (plain-fetch Twilio Messages API, zero new deps — same
precedent as `email.ts`). Env: `SMS_PROVIDER=twilio` to enable,
`TWILIO_ACCOUNT_SID` / `TWILIO_AUTH_TOKEN` / `TWILIO_FROM`, `FRONTEND_URL`
shared with email. Warn-only: never throws, returns false + warns without
keys (dev fallback of log + non-prod token stays intact). Includes a small
DZ-aware E.164 normalizer (`0550…` → `+213550…`, unit-tested 4/4).

Wired into all three phone paths in `auth.routes.ts`:
- `register`: phone-only accounts get the verification SMS (`verificationSmsSent`
  response flag, additive — frontend register page is email-only and untouched).
- `forgot-password`: phone accounts get the reset SMS; response stays generic
  (anti-enumeration preserved).
- `resend-verification`: phone-only branch with `verificationSmsSent` shape;
  verified-phone accounts now get `alreadyVerified: true` (previously fell
  into the `400 NO_EMAIL_ON_ACCOUNT` hole); the email path is byte-identical
  in behavior.
- `verify` needed NO change (token-based; already sets `phoneVerifiedAt`).

**Design decision (deliberate, not a shortcut):** SMS carries the same
tappable `/verify?token=` link as email — no second OTP system. One token
system, and the `/verify` page already auto-submits `?token=` links.

**Verified live on dev** (phone-only disposable account, scratch harness
since removed): 201 (`smsSent: false`, no keys — correct fallback) →
`verify` 200 with `phoneVerifiedAt` set → resend `alreadyVerified: true` →
forgot 200 generic → reset 200 → login 200 with new password → `DELETE
/users/me` 200 cleanup. **Process note:** the first harness verified with a
stale (resend-rotated) token and correctly got 400 — single-use rotation
working as designed, harness reordered, full cycle green. Backend `tsc`
exit 0.

**Go-live checklist (owner actions, no code needed):** create a Twilio
account, buy/rent a sender number, set the four env vars on Railway
(`SMS_PROVIDER=twilio` + sid/token/from), send one real SMS to a test
Algerian number, then keep the rate limits as-is (the same per-endpoint
buckets already cap SMS sends). Real-SMS delivery itself is NOT yet proven
(no credentials exist) — say so if ever relied upon.

### 13.3 Still open (sequencing for next)

- **EN/FR toggle UI** — ✅ BUILT 2026-09-28 as a dedicated session (see §14
  below). Measured scope going in: **51 files** with French UI text (74 ts/tsx
  total), **926 accented chars** — slightly above the Phase 6 estimate
  (43/868). The all-or-nothing rule held: every one of the 51 files plus the
  two pre-existing English-only pages (subscription, authoring) now render in
  both languages.
- **Scheduled simulations system** — ✅ BUILT 2026-09-28 (see §15 below).
- **Google OAuth** — code complete 2026-09-28, live Google test blocked on
  console credentials (see §16 below).

---

## 14. EN/FR toggle — BUILT and verified (2026-09-28)

Product decision at kickoff: **French + English** (not the schema's
speculative `fr`/`ar` — no Arabic UI ever shipped; all 926 strings were
French). Backend change is code-only, no migration: `z.enum(["fr","ar"])` →
`z.enum(["fr","en"])` in `PUT /api/users/me/preferences`, plus comment-only
updates to `prisma/schema.prisma` and `docs/hamame_database_schema.md` (the
column is an unconstrained `String DEFAULT 'fr'`). API contract notes the
`fr`/`en` values.

**Mechanism** (`web/src/lib/i18n.ts`, `web/src/context/LanguageContext.tsx`,
`web/src/components/LanguageToggle.tsx`):
- Hand-maintained `fr`/`en` tables (Phase 6 decision), `en` typed
  `Record<I18nKey, string>` so tsc fails on any missing translation.
- `{var}` interpolation; plurals are caller-selected key pairs (FR and EN
  inflect differently — no shared plural logic).
- Resolution: server `uiLanguage` on login/hydrate wins → `localStorage
  hamame_lang` (guests) → French default. Toggle applies instantly (state +
  storage + `<html lang>`) and persists best-effort via PUT preferences when
  authed. Shared `readinessLabel(lang, label)` + `localeFor()` (fr keeps
  exact `fr-DZ` formatting behavior; en uses `en`).
- Toggle surfaces: full card in settings + compact FR/EN segmented control in
  the global `Footer` and on all five public auth pages (guests have no
  settings page).
- `nav.ts` now stores dictionary keys (`NavKeyEntry`), resolved by
  `AppHeader` — the single-source-of-truth fix from §2C is preserved.

**Deliberate non-obvious calls:** player report `reason` text stays French
(stored verbatim for the moderation queue — UI labels translate, the triage
taxonomy doesn't); session names generated client-side (`builder`,
targeted-redo, unit practice/exam) render in the *current* UI language since
they're new content; wilaya/faculty/year/currency/brand/API error strings and
backend emails/SMS/question/lesson content are untouched.

**Converted: all 51 French files + subscription + authoring** (53 total) —
every page, the player/results, the builder, and all shared components
(header/menu/nav, footer, cards, toolbar, timer, banner, bell, dialogs'
call-site props). `Modal`/`ConfirmDialog`/`BackLink`/`EmptyState`/
`LoadingSkeleton`/`Toast`/`PrimaryTabs`/`FeatureCard`/`CourseCard`/
`ProgressBar` take caller-supplied strings and needed no changes.

**Verification:** backend `tsc` exit 0; frontend `tsc --noEmit` exit 0;
`next build` exit 0 (all 26 routes); accented-string sweep of `web/src`
shows zero remaining French UI outside the dictionary itself (report reasons,
wilaya nouns, and code comments excepted, all documented above); **live
both-language walk in production-mode Chromium** (`next start`, zero
pageerrors): FR default renders (`Connexion à Hamame`, `lang="fr"`),
click-to-EN flips h1 + `<html lang>` + localStorage, EN survives reload, and
register/forgot/verify/reset-password all render EN. Authed pages are
covered by tsc + the shared mechanism (no test credentials exist for a live
authed walk — same standing limitation as prior sessions).

**⚠️ Environment note (save future sessions the hour this cost):** `next dev`
on this machine currently serves SSR HTML but **never hydrates** (React
fibers absent on every button, clicks inert, no pageerrors; the HMR websocket
handshake fails with `ERR_INVALID_HTTP_RESPONSE`). It is a dev-server
transport issue, not app code — the identical build under `next start`
hydrates and passes the full walk. If `next dev` interactivity ever goes dead
again, re-verify under `next start` before blaming the code.

---

## 15. Scheduled simulations — BUILT and verified (2026-09-28)

Closes P12's big half (the MedSparkDZ "Simulation Résidanat" class of
feature; the cheap history half shipped in Phase 5).

**Schema** (migration `20260101000021_add_simulations`, pooler-safe
`migrate diff` + `deploy`): `simulations` (title, description?,
facultyId + nullable yearId — null = all years, e.g. Résidanat-wide;
scheduledAt, durationMinutes, questionCount, cancelledAt, createdBy as a
plain id with no FK, timestamps) + `simulation_registrations`
(unique `[simulationId, userId]`, both FKs Cascade). Content FKs are
`Restrict`, matching the curriculum convention.

**Status is derived, never stored** — cancelled/completed/live/scheduled
from `cancelledAt` + the `[start, end]` window. Deliberate deviation from
the "scheduling job at minimum" sizing: no cron job exists because no
transition needs one; statuses compute at read time.

**API:**
- `GET /api/simulations` (optionalAuth; `?facultyId&yearId&status=`) —
  beta/live-faculty gate with indistinguishable 404 semantics; guests get
  `registered: false`; ordered live → scheduled → completed → cancelled.
- `POST` + `DELETE /api/simulations/:id/register` (auth, both idempotent).
- `POST /api/simulations/:id/start` (auth) — requires registration (403
  `SIMULATION_NOT_REGISTERED`) + live window (409 `SIMULATION_NOT_LIVE` /
  `SIMULATION_ENDED` / `SIMULATION_CANCELLED`); builds an **official-mock
  exam** session (`isOfficialMock: true`, timer = sim duration) through a
  shared core.
- Admin (`requireAdmin`): `POST /api/admin/simulations` (past datetimes
  allowed — backfills + fixture creation go through the endpoint, not SQL),
  `PATCH` (reschedule/retitle/cancel via nullable `cancelledAt`),
  `DELETE` (registrations cascade; created sessions stay independent).
- **Refactor this required:** `createSession`'s body is now the exported
  `buildSessionForUser(userId, params)` — the route handler only validates +
  normalizes, so sim sessions and ordinary sessions cannot drift (same
  faculty/university gates, same BR-4 shuffle, same transaction).

**Frontend:** `/simulations` (live/upcoming/past sections, register /
unregister / start flows, full FR/EN via `sims.*` keys) + `SECONDARY_NAV`
entry. No dashboard widget (scope discipline) and no admin UI (consistent
with every other admin surface, which is API-only).

**Verified live** (disposable phone-only accounts — zero Resend sends;
`tmp-` harnesses since removed): ordinary `POST /api/sessions` still 201s
(extraction regression-proof); guest list shows all four fixture statuses
with correct derivation; register idempotent 200×2; authed
`registered: true` + seat count; scheduled start → 409
`SIMULATION_NOT_LIVE`; live start → 201 exam + `isOfficialMock: true` +
`timeLimitSeconds = 180×60`; completed/cancelled register → 409
`SIMULATION_ENDED`/`SIMULATION_CANCELLED`; unregistered start → 403;
non-admin admin-create → 403 (gate proven; create/PATCH/DELETE bodies
reviewed + `tsc`-clean — no admin credentials exist for a live authed-admin
pass, stated openly). Cleanup confirmed by counts (2 sessions + 2
registrations + 4 sims → 0/0/0); accounts left via the platform's own
soft-delete. Backend `tsc` exit 0, frontend `tsc` exit 0. Contract + schema
docs record the endpoints/tables.

**First real simulation (2026-09-28, live on production):** "Simulation
Blanche — Médecine" (`38b7f470-83ea-4f45-a23d-65ce841b9527`), Medicine-wide
(year null), Sat 2026-10-24 20:30 Algiers (19:30Z) → 120 min, 50 questions.
Verified on the live API: `status: scheduled`, seat count 0. Inserted via
direct Prisma (no admin credentials exist for the API path; API-equivalent
validation applied — visible faculty, null year). Manage it with an admin
token: `PATCH /api/admin/simulations/:id` (reschedule/cancel) or `DELETE`
(sessions stay). Grow the Medicine bank toward 50 approved questions before
it opens, or lower `questionCount` — short banks still start, just with
fewer questions.

---

## 16. Google OAuth — code complete, live test blocked on credentials (2026-09-28)

**Account-linking rule (decided, was the requested product input):** the
Google `sub` claim is the stable identity, never the email. Returning sub →
log in. Unknown sub + known non-deleted email → link (`googleSub` set,
`emailVerifiedAt` stamped) + log in — safe because Google verified the
email. Unknown sub + unknown email → create, mirroring register (random
unusable bcrypt password, `student_free` role, email verified immediately).
Deleted accounts rejected exactly like password login.

**Built** (migration `20260101000022_add_google_sub`: nullable unique
`users.google_sub`; `src/lib/oauth-google.ts`, plain-fetch, zero new deps):
- `GET /api/auth/providers` → `{providers: {google}}` (public; the frontend
  hides the button when false — no dead UI).
- `GET /api/auth/google/url` → fresh authorization URL with a server-stored
  10-min CSRF `state` (single-instance map, same documented caveat as the
  rate limiter).
- `GET /api/auth/google/callback` → verifies state, exchanges the code
  server-side (ID tokens are never accepted from the client), requires a
  Google-verified email, applies the linking rule, then redirects to
  `/login?google_token=<jwt>` (success) or `?google_error=<code>` (failure) —
  the same query-handoff pattern `/verify` already uses. Everything
  unconfigured fails closed with 501 `OAUTH_NOT_CONFIGURED` (never a
  redirect loop or half-session).
- Frontend: `GoogleSignInButton` (hidden unless configured) on login +
  register; `AuthContext.loginWithToken()` (validates against `/users/me`
  before storing — rejects user-less rows); login page consumes
  `google_token`/`google_error` via `window.location` (no Suspense
  restructuring needed); `auth.googleCta`/`auth.googleFailed` in both
  languages.

**Verified (everything verifiable without Google credentials):** backend
`tsc` + frontend `tsc` exit 0; live `GET /providers` → 200
`{google: false}`; live `/google/url` + `/google/callback` → 501
`OAUTH_NOT_CONFIGURED` (fail-closed, no redirect); in-process harness with
dummy env (never persisted): auth URL = `accounts.google.com` with
client_id + `openid email profile` + state echo, state single-use
(consume-once-then-reject, garbage/empty rejected), login-redirect shape
exact.

**Explicitly NOT yet proven (say so if relied upon):** the real Google
round-trip — exchange, userinfo, link, and login with a real account.
**Owner actions to finish:** (1) Google Cloud console → OAuth client ID
(type Web application), authorized redirect URI = the API callback URL;
(2) set `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` /
`GOOGLE_CALLBACK_URL` (+ `FRONTEND_URL`) on Railway; (3) click through one
real Google login on production, then keep the account (it becomes the
regression probe). No code changes needed for any of this.

**Vercel note (2026-09-28):** a deploy failed with `npm run build exited
with 2` on code that builds green locally (27/27 routes, clean 79-file
import/case audit, all files committed) — root cause was the missing Node
version pin. Fixed by `engines: { node: ">=20.9.0" }` in `web/package.json`;
the next deploy went green with no code changes. Do not remove the pin.

---

## 17. Per-module performance breakdown — BUILT and verified (2026-09-28)

Closes the last code-only gap from the deferred list (was: "needs new
aggregation logic").

**API:** `GET /api/progress/by-module` — one row per module in the
student's own faculty+year (no scope → `[]`, same convention as
`/readiness` coverage), each with completion columns (identical semantics
to `/modules/:id`, so the two can never disagree) plus performance:
answered/correct/incorrect/accuracy. Aggregation rules shared with the
other accuracy surfaces: gradable types only (QCM/QCS), completed sessions
only (same gate as `/readiness`), newest attempt per session_question
(same dedup the scorer uses), answered-only denominator (same as
`/qcm-stats` and `/readiness`). Single SQL statement (DISTINCT ON +
GROUP BY) — no loops, no N+1, pooler-safe.

**Frontend:** "Précision par module" section on `/suivi` (after the
weak-modules ranking): per-module accuracy bar (success ≥ 70, same
threshold as the profile hero) with `{acc}% · {correct}/{answered}`,
`—` for untouched modules; full FR/EN via three new `suivi.*` keys.

**Verified live** (disposable phone-only accounts — zero Resend sends;
`tmp-` harnesses since removed): scoped account answered 4 / correct 0
across real bank questions → submit 200 → breakdown totals matched exactly
(4/0) with all per-row math consistent (incorrect, accuracy, completion%);
unscoped account → 200 `[]`; accounts removed via the platform's own
soft-delete. Fixture footprint fully hard-removed with count proofs
(session + 5 questions + 4 attempts + streak + earned badge + badge
notification → all 0; the stray badge earned mid-test also caught its
notification row). Backend `tsc` + frontend `tsc` exit 0. Contract doc
records the endpoint.

---

## 18. UI shell after the 2026-09-30 MedSpark re-check — BUILT

Live MedSpark (`https://www.medspark.online`, signed-in browser session on
2026-09-30; the password was not stored and must not be written here) has
moved on since the September gap audit. The home screen is now a social
feed. The phone bar is Fil / Groupe / Biblio. / Entraînement / Apprentissage.
Entraînement opens QCM, Notes QCM, Cours Hypertombables, and Simulations.
Banque de QCM still leads with Nouvelle session, Nouvel examen, ECOS, and
Résidanat, then groups "Mes Sessions" by year and module. Shared sessions
still say "Bientôt disponible".

**Built in Hamame from that pass (frontend, plus one additive API field):**

- Typography tokens renamed `--font-size-*` → `--text-*`. Tailwind v4 never
  emitted the old names, so every `text-h1` / `text-body` / `text-meta` was
  inert and inherited 16px. Do not move them back.
- Page headings are two responsive tiers: landing 36px → 48px at `md`,
  list/detail 30px → 36px at `sm`. Course pages (`years/.../modules`,
  `modules/.../units`, `units/[id]`) use the landing ramp.
- Public `/` is a landing page. A signed-in visit still goes to `/dashboard`.
- Phones get a fixed five-tab bar (`PRIMARY_NAV`) under `md`. From `lg` up
  that bar is gone and the sidebar is the primary nav on **every** page that
  renders `AppHeader`, not only the dashboard. The header links show only
  between `md` and `lg`.
- Curriculum responses now include an additive `context` object (faculty,
  and year/module/unit once the response is scoped that far). Existing list
  fields are unchanged. The course pages render it as a breadcrumb.

**Deliberately not built:** the feed, groups, messages, Sparx balance,
digital bookstore, and "Créer une page". Each needs new backend and a
product decision. Hypertombables stays a different metric from `/couverture`
(bank coverage, honestly labeled). Shared sessions are not live on MedSpark
either.

---

## 19. UI pass completion — SHIPPED to main (2026-09-30)

Continuation of §18, all merged to `main` and pushed live (Vercel +
Railway). Commits, in order: `9836a42` (QCM recents), `aacec9b` (sidebar
convention), `b923b8a` (curriculum shells), `07fe9eb` (notes shell),
`1ae2f20` (docs cleanup). The experimental branch
`ui/design-system-primitives` is fully merged (nothing unique left) and kept
as a checkpoint.

**What shipped:**

- `/qcm` "Mes sessions" (`9836a42`): `GET /sessions?page=1&limit=6` via
  `useApiResource`, grouped faculty · year exactly like `/historique`
  (2 groups × 3 rows), finished → results, live → player, "view all" →
  `/historique`. Skeletons / `ErrorState` + retry / single empty link-card.
  New `qcm.recentTitle/Sub/viewAll` keys in FR+EN. Hero, decision cards, and
  footnote byte-identical.
- Curriculum shells (`b923b8a`): `faculties`, `years/[id]/modules`,
  `modules/[id]/units`, `units/[id]`, `lessons/[id]` moved to
  `useAuthedPage` + `PageShell`, breadcrumb in the `leading` slot. Widths
  preserved per page (faculties `wide`, lists `content`, lesson `narrow`).
  Net −88 lines of repeated shell. No new i18n keys.
- `/notes` shell (`07fe9eb`): `PageShell` narrow + `Card`/`Button`/
  `ErrorState`/`Input` (sr-only search label kept). Two disclosed deltas:
  content width `max-w-2xl` → `narrow` (`max-w-3xl`), and a pre-existing
  render-phase ref write fixed via the `useApiList` effect convention.
  Taxonomy, query builder, debounce, PATCH flows unchanged.
- Sidebar convention (`aacec9b`): mount-effect + `eslint-disable` with
  justification (matches `useApiResource`/dashboard), replacing a lazy-init
  version that risked hydration mismatch for stored-collapsed users.
  Toggle and storage key unchanged.
- Lint baseline is now **18 errors / 6 warnings** (was 19/6 — the notes
  render-phase ref fix removed one; the sidebar error was fixed the same
  way). `tsc --noEmit` exit 0, `next build` exit 0 (27/27 routes) re-run
  locally for each batch.

**Backend exception stands (one, sanctioned):** the curriculum `context`
object from §18 was diff-verified additive-only — same queries plus scalar
`name`/`label` selects, no new round trips, no auth change, no migration —
so it rides `main` to Railway with no extra work.

**Production sign-off (owner, signed-in live walk):** landing homepage,
`/qcm` recents with working resume/review links, breadcrumb trail
Medicine → Year 1 → module → unit → lesson, landing FR copy read. Railway
returns faculty context for Medicine / Year 1.

**Docs hygiene:** the 5 phone-camera scans were removed from tracking
(`1ae2f20`, per the standing no-raw-dumps rule); the September audit PDF
(1.6 MB, untracked) was deleted from disk as superseded by the §18 live
re-check. Credential note: a MedSpark password appeared in chat only during
this pass — never written to the repo; rotate it if the chat is shared.

**Still parked:** feed, groups, messages, Sparx, bookstore — backend +
product decision required before any of them is built.

---

## 20. Settings shell — SHIPPED to main (2026-09-30)

`/settings` (542 lines, the largest remaining hand-rolled form) moved to
`useAuthedPage` + `PageShell` (`content` width, title unchanged) with
`Input`/`Select`/`Button`/`Card`/`ErrorState` throughout: profile fields
(full name, readonly email/phone with hints, faculty/year/wilaya),
password change (field errors + min-length hint preserved), language card,
and notification prefs (push subscribe button, prefs errors with retry).
The bespoke `Switch` stays — no primitive covers `role="switch"`. All
endpoints and validation flows unchanged (`PUT /users/me`,
`POST /auth/change-password`, push + preferences). Standing rule going
forward: every batch ends with commit + push, no gate.

---

## 21. SessionBuilder primitives — SHIPPED to main (2026-09-30)

The last big hand-rolled form (886-line QCM session builder) moved to the
shared primitives with zero logic change: all selects/inputs through
`Field` `Select`/`Input` (the local `LabeledSelect` now wraps the shared
`Select`, keeping its loading-placeholder and disabled-reason `title`;
`selectClass` deleted), All/None + submit through `Button` (`accent="qcm"`
submit is the exact previous fill/glow), faculty/start errors through
`ErrorState`. Bespoke survivors, deliberately: unit/type/source
`has-[:checked]` tiles, both `SwitchRow`s, and the live-counter retry link
(inside its `aria-live` region). Two correctness-adjacent fixes inside the
touched lines: the P17 `timeTouched` flag is state instead of a render-read
ref (identical proposal behavior), and the time-basis note moved from
`text-caption` to the `Field` hint style. Cascade, counts queries, sitting
derivation, and the emitted `SessionConfig` are untouched.

---

## 22. CurriculumToolbar primitives — SHIPPED to main (2026-09-30)

The shared search/sort/filter bar (used by the three curriculum list
pages) moved to `Card` + `Field` `Input`/`Select`: `controlClass` deleted,
labels gained `htmlFor` via `useId` (sr-only spans kept), IDs unique per
instance. One disclosed delta: panel radius `rounded-panel` (14px) →
`Card` default (16px). Props, callbacks, and option shapes unchanged, so the
three call sites needed no edits.

---

## 23. Review + revision cards — SHIPPED to main (2026-09-30)

`ReviewCard` (moderation queue) and `RevisionCard` (spaced repetition)
moved to `Card`/`Button`/`ErrorState`/`Field` with identical props and
flows: approve/reject/confirm/cancel through `Button` (`danger` variant is
exactly the old salmon fill + near-black text pair), reject comment through
`Textarea` (required-hint preserved), both per-card errors through
`ErrorState`. Bespoke survivors: the SM-2 tone tiles and the content panel
(kept pixel-exact via `padded={false}`). Disclosed micro-deltas: action
buttons gain touch-target height, reject textarea/hint render at body/meta
instead of meta/caption.

---

## 24. StudyTimer buttons — SHIPPED to main (2026-09-30)

The floating Pomodoro widget keeps its compact bespoke shell (fixed
positioning, `role="group"`, preset tiles, number inputs — full-size
primitives would harm the w-64 layout) with start/pause/resume/reset moved
to `Button` (`accent="qcm"` start is the exact previous fill/glow).
Deadline-timestamp timekeeping, clamp-at-derivation, phase effects, and
localStorage selection persistence are untouched.

---

## 25. Backend build — committed script never ran generate (fixed 2026-09-30)

Every clean build failed `tsc` with `googleSub` / `prisma.simulation` /
`prisma.simulationRegistration` unknown. Root cause, confirmed against git
(not the working tree): the committed `package.json` had
`"build": "tsc -p tsconfig.json"` with no `postinstall` — `prisma generate`
never ran in any fresh environment, so `tsc` read whatever stale client the
install left behind. An earlier diagnosis blamed the Railway dashboard; that
was wrong (it read the working tree, which already held the fix) and is
retracted — the Railway API walk stands only for what it directly observed:
no custom build command, correct repo + `main`, latest deploy SUCCESS, no
FAILED in recent history.

Fix (2 lines in `package.json`):
`"build": "prisma generate && tsc -p tsconfig.json"` +
`"postinstall": "prisma generate"`. Verified `npm run build` exit 0 from
the current tree. Repro evidence:
`docs/verification/prisma-generate-build-before.log` (exit 2, deleted +
reinstalled `node_modules`). Live DB already reports all 23 migrations
applied, so no migrate work is needed. Lesson: verify build scripts with
`git show HEAD:package.json`, never the working tree. (A same-day Railway
API walk separately confirmed no custom build command and a healthy deploy
history. Correction via the Vercel API: the red board was the
**`hamame-platform` (express, repo-root) Vercel project**, which compiles the
backend with the committed script — bare `tsc` + stale client failed every
deploy since the Sept-28 models landed. `f827859` is READY there, so the fix
is proven live; the two frontend projects (`-wcpk`, `-z3cq`, both
`rootDirectory: web`) were never affected. Open decision: that express
project redundantly deploys the backend alongside Railway — keep as staging
or delete it.)

---

## 26. Suivi shell — SHIPPED to main (2026-09-30)

`/suivi` (501 lines) moved to `useAuthedPage` + `PageShell` (`wide`, no
header — the centered hero is kept as-is on the landing tier). Year
articles through `Card accentTone="suivi"`, ranked/perf rows through `Card
as="li"`, all three error blocks through `ErrorState` (perf gains a retry
it lacked). Metrics, bars, tooltips, activity list, and all data flows
unchanged. Fixed my own edit slip in the same pass (dropped import +
duplicated line, caught by `tsc` before anything else ran).

---

## 27. Avatar menu split — SHIPPED to main (2026-09-30)

The avatar menu duplicated the whole navigation rail. New `ACCOUNT_NAV`
(`nav.ts`: profile + settings — logout stays a separate `UserMenu`
control) is now the menu default, so clicking a name shows Mon profil,
Paramètres, Déconnexion only. The 8 other secondary destinations moved
into the mobile drawer under a divider (phones have no sidebar), keeping
every route reachable at every width: sidebar everything on desktop,
drawer everything on phones.

---

## 28. Simulations shell — SHIPPED to main (2026-09-30)

`/simulations` moved to `useAuthedPage` + `PageShell` (`wide`, centered
hero kept) with sim cards through `Card`, register/unregister/start through
`Button` (`accent="qcm"` start is the exact previous fill/glow), and both
error surfaces through `ErrorState`. Sections, badges, seats/dates,
register/start flows, and the official-mock start redirect are unchanged.
MedSpark note: their bank leads with session-type choices incl. ECOS plus
shared sessions ("Bientôt disponible" — not live there either); ECOS and
shared sessions need backend and stay parked. Rough pass honestly
disclosed: two bad oversized edits scrambled the file mid-migration, caught
by re-reading (not by guessing) — restored from git once, then redone in
single-purpose edits with `tsc` green throughout.

---

## 29. First-run onboarding — SHIPPED to main (2026-09-30)

New users (and any account missing faculty/year) land on `/bienvenue`, a
4-step wizard — Filière (Médecine / Dentaire / Pharmacie) → Faculté (15
wilayas) → Année (track-filtered) → Profil (name + avatar) — persisting
through the existing `PUT /users/me`, then `refreshProfile()` + dashboard.
Skip sets `hamame_onboarding_skip`; settings stays the later edit path.
The gate lives in `useRequireAuth` (public auth routes + `/bienvenue`
exempt); complete accounts never see the wizard.

**Backend (approved, minimal):** `Year.track` nullable (migration
`...23_add_year_track`, pooler-safe extract) — no `User` change, the year
row implies the track. `profilePhotoUrl` added to the two safe selects
(`users/me`, auth payloads); `PUT` already accepted it. `AuthContext` gained
`refreshProfile()`; auth mechanics untouched.

**Seed:** 15 wilaya faculties (**DRAFT list — owner to confirm**) born
`planned`, one-time flip to `beta` (visible, marked new; re-runs preserve
status, `medicine`/`dentistry` fixtures intact), plus 7–8 track years each:
verified 17 faculties / 331 years / zero untracked, Alger spot-checked
22/22, re-run idempotent. Locked taxonomy: final year = Internat (no
exams — honest empty bank states), then Résidanat.

**Avatars:** DiceBear initials presets (pinned `9.x` URL shape, seed =
display name — external-service PII note) + custom URL paste with live
preview; `UserMenu` renders the photo when set, initials otherwise. Real
file upload stays parked (needs Storage + endpoint).

**Not live-verified end-to-end** (no test credentials — same standing
limitation as prior sessions): beta visibility is the pre-existing tested
gate, and DB state was verified row-for-row; the signed-in walk needs the
owner.

---

## 30. Clair / Sombre / Système themes — SHIPPED to main (2026-09-30)

The app was dark-only with no theme system (server column defaulted to
`'light'` while everyone saw dark). Now: full light token set under
`:root[data-theme="light"]` (brand fills identical, text/surface/companions
re-checked AA on white), new `ThemeContext` (pick + resolved + OS listener
+ pre-paint inline script against flash), theme card in settings reusing
`PrimaryTabs`, `theme.*` keys FR+EN. Backend: `theme` enum gains `"system"`
(additive, column unconstrained). Deliberate deviation from the language
server-wins rule: a stored server `'light'` can never mean a deliberate
pick (no UI ever offered one), so explicit local picks win, server
dark/system is adopted, and pristine `'light'` converges to dark with a
best-effort write-back.

---

## 31. Header theme cycler — SHIPPED to main (2026-09-30)

One-tap ☀ → ☾ → ◐ button beside the notification bell (same `ThemeChoice`
state as settings, current choice announced). Full three-way choice stays
in settings; also corrected a stale `AppHeader` comment still naming
`SECONDARY_NAV` as the menu default.

## 32. Admin-premium UI surfaces + friends evidence pass (2026-10-26)

Backend was already unconditional for admins (`src/lib/entitlements.ts`
`resolvePremiumScope` → `planName:"Admin"`, period end year 2999,
`unrestricted:true` for `admin`/`super_admin`; unlimited AI credits; session
daily-limit bypass; resources ok). This session closed the two frontend spots
that still rendered free-user UI to admins, and landed a live evidence pass on
the friend/sharing stack.

**Frontend changes (only 2 real gaps found):**
- `web/src/app/subscription/page.tsx` — `isStaff` check; entitlements card shows
  `premium.adminPlan` + `premium.adminAll` ("Admin · Accès complet") instead of a
  countdown to 2999; the buy/offers/codes sections and the compare link are
  hidden for staff.
- `web/src/app/profile/page.tsx` — subscription chip reads staff scope: shows
  `Admin · Accès complet` instead of "Plan Gratuit".

**Already built and now live-verified (no code change needed):**
- `FriendsPanel` already sits in the dashboard sidebar after the AI-credits
  card (`web/src/app/dashboard/page.tsx:403`).
- Friend request → `social` notification → accept/decline from the
  notifications bell; DM conversations accept text / `[[hamame]]`-encoded
  question / image / resource payloads; `ShareWithFriend.tsx` is mounted on
  `QuestionCard` + session results pages with the full friend list picker.
- Two pre-existing errors in `FriendsPanel.tsx` fixed on the way (EmptyState
  now gets an `action` button; effect converted to the async-IIFE lint-clean
  pattern). `tsc`, `next build`, and `ESLint` all green (2 pre-existing lint
  warnings unrelated to this work).

**Evidence:** raw log
`docs/verification/2026-10-26-friends-admin-premium-raw.log` + summary `2026-10-26-friends-admin-premium.md`
beside it. The pass proved through the real API: request →
notification → accept → mutual friend lists → conversation with text/question/
photo messages → unread counts → markRead → decline; plus admin
`planName:"Admin"` entitlements, `1000000` daily AI allowance, and a `25`-count
session creation succeeding where a free account with an exhausted 20-quota got
`403 DAILY_QUESTION_LIMIT`. DM resource-share and admin priced-resource unlock
were skipped: the bank has **zero priced resources** (honest disclose; endpoint
paths unchanged).

Ops notes: login limiter is 20/10min/IP (bit twice during the pass; waited the
window); Supabase pooler hit `EMAXCONNSESSION` with default Prisma pool — local
`.env` now appends `?connection_limit=3` to `DATABASE_URL` (original line backed
up out of repo), acceptable for single-dev machines, document if deploying
self-hosted.


## 33. Presence (online dot) + Facebook-style messenger dock — built & verified (2026-10-26)

Owner request three-parter: "green online dot when a friend is online", "chat
like Facebook desktop: click messenger icon → list of friends you've talked to
→ docked chat windows", and "fix the overlapping UI in many places".

**Backend (deployed with commit below):**
- New `users.last_active_at TIMESTAMPTZ NULL` column
  (`prisma/migrations/20261026210000_add_user_last_active_at`, pooler-safe
  hand-extracted diff — unrelated `resources` drift excluded as always).
- `src/lib/presence.ts`: `ONLINE_WINDOW_MS` = 2 min, per-user `TOUCH_THROTTLE_MS`
  = 60s (in-process Map, wholesale-clear like the rate limiter), fire-and-forget
  `prisma.user.update` inside `requireAuth`/`optionalAuth` **after** every
  auth/suspension/token check passes — a rejected request never refreshes
  presence. Login itself is unauthenticated and does NOT touch.
- `GET /api/friends` rows and `GET /api/dms/conversations` `otherUser` now carry
  `online`. Defined honestly: "active in the last 2 minutes" — NOT a realtime
  socket heartbeat (zero-new-dependency line held).
- REA check recorded: medspark.online has no live messenger/presence to
  reverse-engineer (gap analysis confirms; only a friends widget + QCM-player
  chat bubble) so the design reference is the Facebook dock itself.

**Frontend:**
- `PresenceDot` shared component (bg-success dot + surface ring, renders
  nothing when offline; FR "En ligne"/EN "Online" via i18n `friends.online`).
- `MessengerDock` reworked to the Facebook pattern: convo-list panel now
  anchors `absolute right-0 top-full mt-2` under the icon (same as the bell —
  no more floating `fixed top-[4.25rem]` panel) and clicking outside closes
  only the list, never chat windows; up to **3 docked chat windows** rendered
  `fixed bottom-4 right-4 flex-row-reverse` so the newest sits right-most
  (`MAX_OPEN_WINDOWS = 3`); a `chatCache` map keeps window data fed even when a
  conversation scrolls out of the polled top-20.
- Green dots added in messages page (list + thread header) and FriendsPanel
  friends rows.
- Overlap normalization: Modal `z-40→z-50`; NotificationsBell dropdown, UserMenu,
  MessengerDock list all `z-40`; dock windows `z-40`. Chat windows are
  `hidden lg:flex` so they can never collide with the mobile nav.

**Evidence:** raw log `docs/verification/2026-10-26-presence-online-dot-raw.log`
(+ summary .md beside it), harness `tmp-verify-presence.mjs` (gitignored): 18/18
assertions passed — login does not touch presence (`last_active_at` stays
null), first authed call sets it, 2 rapid authed calls do NOT rewrite it (60s
throttle), `GET /friends` online flags `true`-within-window / `false`-for-never-
logged-in, same for `GET /dms/conversations` otherUser, online flips
false after a 125s silence (window expiry), and all 3 throwaway
`vf-presence-*@verify.hamame.test` accounts soft-deleted via the real
`DELETE /api/users/me` with `0` active pattern rows re-queried + post-delete
login rejected 401.

## 34. DM attachments + messenger polish (minimize, page rebuild) — built & verified (2026-10-27)

Follow-up to §33. Full desktop messaging experience, REA not a target again
(facebook.com is auth-walled production; source of truth is Hamame's own
contract, agreed with the owner).

**Attachments — architecture decision (no fake uploads):** there is NO object
storage (Railway FS ephemeral, Supabase Storage untracked/unconfig'd), so
attachments ride the existing `[[hamame]]` body convention as size-capped,
MIME-allowlisted base64 data URLs inside `DirectMessage.body`. One attachment
per message; optional short text note rides in the payload (`note`).

- `src/lib/dm-attachments.ts` = the single server-side trust boundary:
  images `image/png|jpeg|webp|gif` ≤ 2.5 MiB, files `application/pdf`,
  `text/plain`, `text/csv` ≤ 4 MiB (docx/xlsx/pptx refused on purpose —
  unverifiable ZIPs); size = `floor(base64.length/4)*3` (over-estimates ≤2
  bytes on unpadded payloads — documented); declared `mime` must equal the
  dataUrl prefix; empty/blank-name → `ATTACHMENT_INVALID`, allowlist/
  char-ceiling misses and mime mismatch → `ATTACHMENT_TYPE_UNSUPPORTED`,
  over cap → `413 ATTACHMENT_TOO_LARGE`. Route `dms.routes.ts` mapper-imports
  it (`composeBody` attachment branch), stores
  `[[hamame]]{"kind":"image"|"file",…,url:<dataUrl>,name,size?,note?}`.
  **Crucially `app.ts` default JSON limit had to move 100kb → 6mb** (Express
  default; only `/wallet/transfer-deposits` keeps its 14mb lane) — without
  that, the validator's 412/413 vocabulary was unreachable (parser 413'd
  first). Everything else remains bounded by per-route validators.
- Frontend: `web/src/lib/dm-types.ts` is the single contract (previously the
  page + dock each hand-rolled `ConversationSummary`/`DirectMessageItem`) and
  also mirrors the caps/accept strings for pickers (`DM_*` + `formatDmBytes`,
  `isDmAttachmentAllowed` — UX preflight only, server re-validates anyway).
  `share-message.ts` payload union extends for data-URL images + `kind:"file"`
  (`shareLabel` file → file name), `MessageBody` renders file chips
  (paperclip + name + size + Télécharger link) and data-URL images through the
  same `<img>` branch.
- **`web/src/components/DmComposer.tsx` (new)** — THE shared composer for the
  docked windows AND the /messages page. Native file pickers via properly
  associated sr-only `<label htmlFor>` + hidden `input[type=file]` with exact
  `accept` strings; cancel leaves state untouched (change never fires); input
  resets after read so the same file is re-pickable; up to 4 staged items
  (`DM_MAX_ATTACHMENTS_PER_SEND`), image thumbnails / file chips with remove;
  rejected names surfaced as a status line (`dms.attachRejectedList` /
  `dms.attachTooMany`); send is sequential POSTs (attachment-first, then
  trailing text), a duplicate-send guard, and failures keep the unsent items
  staged; zero object-URL leaks (dataUrl previews only).
- **`MessengerDock` Phase 2:** windows are now `{id, minimized}[]` with a
  minimized strip BELOW the open windows (`flex-col-reverse` container —
  first child bottom = minimized tabs, elevated windows above, matching
  messenger.com); minimum animation none (plain) but NA — minimize keeps the
  MiniChat MOUNTED, preserving drafts + loaded messages, and pauses polling +
  mark-read while hidden (`minimizedRef`); unread badge on the minimized tab
  comes from the polled feed; Escape minimizes when the window holds focus;
  viewport-aware cap 3/≥1280px else 2 (resize listener trims over-cap
  windows, newest kept); reopening an open-or-minimized row RE-FRONTS +
  restores instead of duplicating (click-path rule: a row may not toggle two
  different states); panel got loading skeleton / error+retry / empty states,
  and MiniChat got the same states (fixes the previously unhandled deleted
  `load()` promise).
- **/messages page Phase 3 rebuild:** real fixed-height two-pane grid
  (`md:h-[min(calc(100dvh-17rem),46rem)]`,
  `md:grid-cols-[minmax(15rem,19rem)_minmax(0,1fr)]`) replacing the
  `max-h-[70vh]` vs `min-h-[28rem]` mismatch and the inline
  `style={{minHeight:"320px"}}` hack; `min-w-0/min-h-0` chain intact
  (header shrink-0 / history `flex-1 overflow-y-auto` with autoscroll /
  composer shrink-0); mobile = list-or-thread swap with an
  `arrowLeft`-labeled back button (`dms.backToList`); the photo-URL +
  resource-search rows collapsed into a collapsible `dms.extrasShare`
  popover; composer is the shared DmComposer (keyed per conversation).
- i18n keys added BOTH sides: `dms.minimizeChat`, `dms.restoreChat`,
  `dms.backToList`, `dms.retry`, `dms.attachImage`, `dms.attachFile`,
  `dms.pendingAria`, `dms.removeAttachment`, `dms.attachRejectedList`,
  `dms.attachTooMany`, `dms.attachSendFailed`, `dms.extrasShare` (FR+EN
  typed table — missing key would fail tsc). New Icon paths: `image`,
  `paperclip` (were missing).
- `web/next.config.ts`: added `allowedDevOrigins: ["127.0.0.1","localhost"]`
  — without it Next 16 blocks the dev HMR transport for the loopback host
  Playwright uses, pages serve SSR HTML but never hydrate, and client-only
  behaviour (the /messages auth redirect) is untestable e2e on this machine.
  Pre-existing hydration *warnings* (theme script, `data-theme` attr) became
  visible for the first time once hydration actually happened.

**Gates:** backend `tsc --noEmit` 0; `npm test` 73/73 (incl. 11 new
`dm-attachments.test.ts` unit tests — package.json list updated); web tsc 0;
`eslint` 0 errors (2 pre-existing warnings + 3 pre-existing-style `<img>`
warnings — data URLs can't go through next/image); `next build` 0; Playwright
e2e 4/4 (two new: unauth `/messages`→`/login` redirect, composer-source
allowlist contract; auth-browser e2e remains infeasible here — no test creds,
register rate-limited — disclosed).

**Evidence:** `docs/verification/2026-10-27-dm-attachments-raw.log` +
paired `.md` summary — 23/23 assertions through the REAL API on :3000: real
friends handshake, image attachment with note byte-for-byte, PDF file
attachment, csv-as-image / docx / oversize-413 / empty-base64 rejections with
exact codes, CRLF name sanitation, `403 NOT_FRIENDS` (non-friend, plus 404
participant vocabulary), conversation-scoped DB rows, all throwaway
`vf-dmatt-*@verify.hamame.test` accounts soft-deleted via real
`DELETE /api/users/me` (3 active → 0) and the harness conversation/messages/
friendship rows deleted DB-side with before/after counts
(`…-cleanup.log`). Harness quirks disclosed in the .md: first run (a) posted
the sender's own id as `userId` (conversation step 400'd) and (b) had an
unscoped `directMessage.findMany` that surfaced other users' rows in a LOCAL
log only — corrected run is the committed log, the DB step is now
convId-guarded. Harness DB access runs via the transaction pooler (6543 +
`pgbouncer=true`) because the session pooler (5432, pool_size 15) is saturated
by servers outside this machine's control; API keeps 5432.

**§34 correction (same day, owner-reported visual bug):** docked chat windows
opened "above the user's name in the top-right corner" instead of the
viewport corner. Root cause confirmed against source: `<MessengerDock />`
renders inside AppHeader's `<header className="… backdrop-blur">` (header at
AppHeader.tsx:141, dock mounted at :178) and a `backdrop-filter` ancestor
becomes the containing block for `position:fixed` descendants — the exact
trap the header's own Modal-backdrop comment documents. Fix: the dock's
windows container (open windows + minimized tab strip) now renders through
`createPortal(…, document.body)` ("use client", click-opened only → no SSR /
hydration change), so anchoring is true viewport-fixed: `fixed bottom-4
right-4`, minimized tabs bottom-most, open windows above, newest right-most —
Facebook parity. Gates re-run green: web tsc 0, eslint 0 errors, Playwright
4/4, build 0. Disclosed: still no authenticated browser e2e (no test
credentials), so the portal fix is verified by DOM semantics, not by
click-through screenshot.

## 35. Profile editing actually works (name / phone / faculty / year / wilaya) — built & verified (2026-10-27)

Owner report: "when I change the name of user it is not changed and also I can't
add or modify the phone number, also the faculty and the wilaya and the year."
All five symptoms traced to two independent defect clusters; both fixed.

**Cluster 1 — the server could never save a phone.**
`updateProfileSchema` (`src/routes/users.routes.ts`) never carried a `phone`
key, and `validateBody` strips unknown keys, so `PUT /api/users/me` silently
discarded any phone it was sent — by construction, no client could ever add or
modify a phone, even via the API. Fixed: `phone: z.string().trim().min(6)
.nullable().optional()` (register uses min(6) untrimmed; PUT trims first).
`User.phone` is `@unique`, so a clash is checked BEFORE the update
(`findFirst({ phone, id: {not}, status: {not: "deleted"} })`) and again after
it as a P2002 race backstop (the global error mapper would otherwise emit a
raw 500) — both surface as **409 PHONE_IN_USE**. Verification honesty:
`phoneVerifiedAt` binds to the NUMBER, not the account — changing or clearing
the phone resets it to null; re-sending the identical value leaves it
untouched (proven by DB-poke fixture on a throwaway row).

**Cluster 2 — the UI hid every successful save and could WIPE the profile.**
`/settings`' personal-info form (the real editing surface) PUT correctly but
(a) never called `AuthContext.refreshProfile()`, so the header avatar, /profile
chips, and any hard-reloaded page kept displaying the PRE-header cached session
user from localStorage until logout+login — the new name was saved server-side
but invisible everywhere; and (b) its fields initialized once with
`useState(user?.x ?? "")` while `user` is still null on a hard reload — the
form rendered EMPTY, never resynced, and a save in that state sent
`"" ≠ user?.facultyId → facultyId: null`, which the server honors as an
explicit clear: reloading /settings and saving could legitimately DELETE the
user's faculty, year, and wilaya server-side. Fixed in
`web/src/app/settings/page.tsx`: fields re-sync whenever the session identity
changes (React's documented render-time adjust pattern — setState-in-effect
was rejected by the react-hooks ESLint rule); after every successful save it
`await refreshProfile()` (the hook was literally built for "after onboarding
or settings saves" and had zero callers); `PHONE_IN_USE` /
`YEAR_FACULTY_MISMATCH` map to FR/EN toasts (other errors keep the raw
message). Phone input is now EDITABLE (was deliberately `readOnly`) with a
6-char client check. `/profile`'s hero gained an outline `ButtonLink`
"Modifier le profil" → /settings — editing stays in ONE place rather than
duplicating the form on two pages. i18n: added BOTH sides
`settings.phoneHint`, `settings.phoneTooShort`, `settings.errPhoneInUse`,
`settings.errYearMismatch`, `profile.editProfile`; removed dead
`settings.phoneReadonly`.

**Verification:** raw log `docs/verification/2026-10-27-profile-edit-raw.log`
(+ paired `.md`) — **37/37 assertions** through the REAL API on :3000 with
throwaway `vf-profile-a/b@verify.hamame.test` accounts: name change persisted;
phone add/edit/clear with the exact `phoneVerifiedAt` semantics (same value
keeps verification, changed/cleared value resets it); duplicate phone → 409
PHONE_IN_USE; 5-char phone → 400 VALIDATION_ERROR; real faculty+year pair
persists; cross-faculty year → 400 YEAR_FACULTY_MISMATCH; wilaya persists;
cleanup counts 2→0 via the real `DELETE /api/users/me` + deleted-account login
rejected 401. Phones are loudly fake `+2130000000xx`. Gates: backend tsc 0;
`npm test` 73/73; web tsc 0; eslint 0 errors; `next build` 0; Playwright 4/4
after one flaky-startup retry (machine-known; second run 17s all green).

**Environment disclosures hit along the way:** first `npm run dev` EADDRINUSE
(orphan from the prior session); session pooler saturated
(`EMAXCONNSESSION`, pool_size 15) so the API ran with a process-local
`DATABASE_URL` override to the transaction pooler 6543+`pgbouncer=true`
(first transform appended `?pgbouncer=true` to a URL that already had a query
string → invalid connection string; corrected to `&`); stdout capture
mangled em-dashes through the cp850 console and they were restored by
codepoint-exact replacement (U+00D4 U+00C7 U+00F6 → U+2014). Same standing
limitation as §33/§34: no authenticated browser e2e exists, so the form fix is
proven by the API wet-run + gates, not by a click-through screenshot.

**Deploy probes (same day, post-push):** Railway confirmed running the NEW
image — `POST /auth/register` + `PUT /users/me {phone:"+213000000099"}` on a
live throwaway probe account (`vf-profile-deploy@verify.hamame.test`):
old image would have silently stripped the phone (GET → null); the live one
persisted it (GET → `"+213000000099"`), then `DELETE /api/users/me` → 200 and
re-login rejected 401 (cleanup via the real API, loudly-fake fixture phone).
Vercel `/login` → 200.

## 36. Friend profiles with progress + server-truth friend-search chips — built & verified (2026-10-27)

Owner report: "make can visit the profile of a friend and see its progress;
also in amis where we type a name of a user there is en attente always there
even if the other person accept the invitation." Two deliverables, one shared
root cause for (2).

**(2) Root cause — WHY the chip never updated.** The "Amis" surfaces are
`FriendsPanel` (dashboard) and the find-friends form on `/profile`. Both
derived search-hit chips from CLIENT-SIDE snapshots: FriendsPanel's
`relationState()` checked `friends`/`incoming`/`outgoing` lists fetched once on
mount (`useEffect []`), and /profile kept a local `sentRequests` map. When the
OTHER person accepted, nothing on our client could ever know — the chip stayed
"En attente" forever. Fix: `GET /api/users/search` rows now carry a
SERVER-derived `relationship: none|friend|pending_sent|pending_received`
(one extra ≤10-row both-directions `friendship.findMany`), so every fresh
search is the database's truth. Frontend chips read that field; FriendsPanel
also reloads + re-runs an active search on window focus and visibilitychange
(accepts that happened while the tab sat open converge silently), accept/add
refresh an on-screen search immediately, and `pending_received` rows get an
inline "Accepter" button (the reverse side of the same discovery). /profile's
`sentRequests` map is deleted, same treatment there; friend rows on BOTH
surfaces link to the new page.

**(1) Friend profiles.** `GET /api/users/:id/profile`
(`getFriendProfile`, users.routes.ts): gate order is deliberate — user lookup
FIRST (unknown/soft-deleted → 404 `USER_NOT_FOUND`; malformed UUID → 400),
THEN the accepted-friendship gate (403 `NOT_FRIENDS`, self always allowed).
Run-1 probe caught this: my first implementation 403'd a phantom UUID; the
comment in the route documents why the order matters (a NOT_FRIENDS verdict
equally applies to real accounts only). Payload discipline: id/fullName/
faculty(+name)/year(+label)/wilaya/photo/createdAt — NO email/phone/status.
The `progress` block is the exact `GET /api/progress/me` payload: its builder
was extracted verbatim as `buildProgressSummary(userId)`
(progress.routes.ts export), and the wet run PROVED the invariant byte-for-
byte (progress block JSON === target's own /progress/me body). Inherited
caveat kept honest: this surface (like /me itself) counts every attempt row —
it does NOT apply the /qcm-stats newest-attempt de-dup; the metric subtitle
"QCM / QCS, au total" states that on the page. Frontend:
`web/src/app/amis/[id]/page.tsx` (PageShell, identity card, 4 metrics via
existing `suivi.*` keys, top-5 recent activity, notFriends/notFound/
network+retry EmptyStates, self badge). Lint round-1 caught two real writing
defects, both before shipping: refs written during render in FriendsPanel
(→ useCallback converge) and a synchronous invalid-UUID setState in the new
page's effect (→ render-time `invalidParam` flag).

**Gates:** backend `tsc --noEmit` 0; `npm test` 73/73; web tsc 0; eslint
0 errors (3 PRE-EXISTING warnings in unrelated files); `next build` 0
(`/amis/[id]` in the route table); Playwright 4/4 (first run 3+1
startup-flaky — machine-known; immediate retry green).

**Evidence:** `docs/verification/2026-10-27-friend-profile-raw.log` + paired
`.md` — local REAL API, run 1 disclosed (31/32: unknown-uuid 403 bug found BY
the probe, fixed, rerun) and run 2 **32/32**: relationship transitions
`none → pending_sent → friend` (sender) and `pending_received → friend`
(receiver) with raw JSON; profile matrix self 200 / pending-sent 403 /
pending-received 403 / friend 200 / deleted-friend 404 / unknown 404 /
malformed 400; deleted user absent from search rows; no-PII key assertions;
byte-identical progress invariant; cleanup 4 `vf-friend-*@verify.hamame.test`
accounts → 0 remaining via real `DELETE /api/users/me` + re-login 401 per
account. Harness ran with the standing pooler workaround (process-local
DATABASE_URL → 6543 + `&pgbouncer=true`); tsx-watch restart after the gate
reorder EADDRINUSE'd and had to be relaunched clean (both disclosed). i18n
keys added both sides: `friends.viewProfile`, `friendPage.*` (9 keys).

**Deploy probes (same day, post-push `a46c262`):** both images confirmed NEW
in production (`2026-10-27-friend-profile-prod.log`,
`tmp-prod-probe-friend.mjs`). Vercel `GET /amis/<uuid>` → 200 (~80 s; old
image 404'd the route). Railway discriminator: `/users/search` rows carry
`relationship` (~140 s; log shows the old-image row missing the field, then
the live one with it). Full prod friend matrix between TWO disposable
accounts only (`vf-prod-friend-{a,b}@verify.hamame.test`; real users never
touched): request 201 → pending_sent/pending_received chips → pending profile
403 NOT_FRIENDS → accept → friend chips → friend profile 200, no PII keys,
progress block byte-identical to the target's own `/progress/me`. Cleanup via
real `DELETE /api/users/me`: both deleted, re-login 401 each — 0 probe
accounts remaining on prod.

## 37. MedSparkDZ Résidanat recon (2026-10-28) — structure mapped; bulk question harvest DECLINED (owner decision gate)

Owner request: "use rea to collect all questions of Résidanat from 2005 to
2026 for each faculty from medspark.online." REA was used (two
`capture_browser_scenario` runs, headless Chrome 149, owned temp profile;
evidence ledger IDs in the log). What was established:

- **Route map.** Site is a Next.js app-router SPA on Vercel
  (`www.medspark.online` canonical). Track enum in
  `app/page-7978fdb0bde3c44f.js`: `y1…y6` + `residanat`; URL pattern
  `/year/<track>` (bare `/residanat` is a real 404). Static sitemap (19
  locs) lists `/year/2..5` only; `/year/residanat` is client-only.
- **Auth gate (decisive).** Unauthenticated load of `/year/residanat`
  client-redirects to `/login` (both scenario steps report `after_url
  /login`). The only pre-auth data the app fetches is Supabase REST v1
  catalog: `GET https://fcryazhpzaqcmtysijff.supabase.co/rest/v1/colleges?select=id,name&order=name.asc`
  (project ref `fcryazhpzaqcmtysijff`). Sittings/questions live behind the
  authenticated MedSpark account system on that same spine.
- **No harvesting.** No login, no question/answer/explanation endpoints
  enumerated, no bodies captured. Evidence log is structure-only:
  `docs/verification/2026-10-28-medspark-residanat-recon.log`.

**Why the bulk-collect half is declined, and what replaces it.** MedSpark's
2005–2026 question bank (text, choices, corrections, explanations) is their
copyrighted compilation; mass-reproducing it into Hamame — even re-shaped to
our schema — is copying, not building, and it is the very line AGENTS.md
draws ("from-scratch build inspired by, not copied from"). Hamame records
**bank coverage**, not MedSpark's exam-appearance "Hypertombables" metric,
so the ingested data would be in the wrong unit anyway. The REA pass that
WAS completed is the legitimate part: structure, routes, and the shape of
their data spine are now recorded for parity analysis. Legitimate paths if
the owner wants Résidanat-style sitting content: author original questions
via Hamame's own authoring workflow (`/api/authoring`, reviewers approve),
license official exam papers from their institutional sources, or obtain
MedSparkDZ's permission directly. Treat this as owner-gated work until then.

## 38. Résidanat catalog scaffold — modules seeded; sitting ladder documented (2026-10-28)

Owner follow-up: "use rea to add the same schema of db like modules name,
years, years of resedanat and other thing." Accepted scope: structural
catalog parity only (never their question content — §37).

**REA recon additions (same-day, merged into the recon log §2b):** their
year routes are dynamic (`app/(app)/year/[yearId]`), résidanat pages carry
a `residanatHintFiveYears` UI hint and a module grid per year; their
module data is server-driven through Supabase REST — nothing more to
mirror at content level.

**Delivery 1 — Résidanat specialty modules (DB scaffold):**
`prisma/seed-residanat.ts` (tracked, tsx, `--apply` required; dry-run
default) seeds specialty MODULES under every wilaya faculty's existing
`Résidanat` stage Year rows: track medecine → 20 medicine specialties,
dentaire → 7, pharmacie → 4 (starter taxonomy, standard Algerian residency
nomenclature, owner-extendable). 15 faculties × 31 = **465 Module rows**
created once; idempotent (find-by-(yearId,name), order drift reconciled;
re-run proved 0 created / 0 fixes). All 45 Résidanat Year rows already
existed from seed.ts; 0 new Year rows were needed. Sequential awaits,
process-local `:5432`→`:6543`+`&pgbouncer=true` transform per §34.
Real-API read-back through Railway (`GET /api/years/<residanat year>/modules`)
returned 20 modules for fac-alger in exact seeded order — served untouched
by existing routes (faculty `beta` passes the visibility gate; no code
changes anywhere).

**Delivery 2 — the Résidanat ladder (2005–2026):** documented as
`docs/residanat-sittings.md` (canonical `examYear` + `sittingLabel:
"Résidanat <year>"` conventions for import batches; existing
`buildQuestionWhere` filters and bank-derived picker already cover it).
Deliberate decision recorded: NO per-sitting-year Year rows (bank-coverage
design; a 15 faculties × 3 tracks × 22 years = 990-row fan-out would
duplicate MedSpark's exam-appearance bookkeeping, exactly what §37 declines).
**Owner gate:** if the full ladder should render pre-content (empty years),
that is a new UI/registry feature — say the word and it gets its own design.

**Gates/evidence:** seed typecheck 0; dry-run + apply + idempotent re-run
raw logs = `docs/verification/2026-10-28-residanat-catalog-raw.log`; recon
log `2026-10-28-medspark-residanat-recon.log`. Harness bug found BY the run
(disclosed in the log header): an over-zealous URL transform produced
`postgresql:///...` → connector fell back to `localhost:5432`; fixed to the
documented transform. Nothing touched: fixture faculties, Question rows,
frontend.

**Update same day (owner decisions in chat):** (1) owner approved the visible
ladder — §38's gate above is now RESOLVED: Résidanat year pages render the
2005–2026 sitting ladder via `web/src/components/ResidanatLadder.tsx`
(newest-first tiles, REAL per-sitting counts from
`GET /api/questions/counts?yearId=…`, empty sittings stay visible and
non-clickable, FR/EN `residanat.*` keys), wired on `/years/[id]/modules`
when `context.year.label === "Résidanat"`. (2) Content decision: the bank
stays EMPTY for now — owner chose "nothing yet"; no MedSpark content was or
will be harvested (§37 stands; legitimate paths unchanged). Evidence:
`tsc` 0, `lint` 0 (4 pre-existing warnings), `next build` 0 (45/45 routes);
counts endpoint live-probed 200 `{total:0, sittings:[]}` for the Résidanat
year (tiles honestly read 0). NOT yet browser-verified (logged-in DOM) —
verify on the Vercel deploy. MedSpark recon §3b (year tiles +
`residanatHintFiveYears`) documents the parity target.

## 39. Résidanat bank goes live — Constantine 2016 biologie full 96 QCM staged (2026-10-29/31)

Session-builder first (same window as §38's ladder): **multi-module session
builder + "repeat last settings"** shipped to prod (commits `0aa4d11`,
`2436683`; count-based `moduleIds[]` + derived `config` echo on
`GET /api/sessions/:id`).

**Papers archive:** 89 sujets/corrigés from
`ency-education.net/medecine-residanat/1` verified byte-for-byte (235.7 MB;
PDFs untracked by design), inventory `residanat-papers/papers-typed-inventory.csv`
(commits `3833c11`, `458aa09`). Caveat: some PDFs embed typed corrigés (2016
biologie, 2023) — the README's "listing hosts sujets only" line is stale.

**Constantine 2016 biologie landed:** pilot Q5–Q14 Oct 29, remaining 86 Oct 31,
via the sanctioned importer against the full 96-row batch file — dedup
reconciled the 10 pilot rows (`skipped-duplicate=10`), `created questions=86
options=430`, 0 curriculum creates. State after: `pending_review=97`,
`official_exam=96`, `approved=9` unchanged; **all 96 flags reproduce the
official corrigé letters Q5→Q100** (distribution {1:22,2:37,3:33,4:4}); BR-2
negative holds (0 approved under the unit). OCR noise staged verbatim for
reviewer editing; explanations carry provenance + "write the real explanation"
instruction.

**Pooler:** 5432 session pooler stayed `EMAXCONNSESSION`-saturated by the live
backend's pool Oct 29–31 (10th+ attempt raw error in the evidence file). Every
harness DB run used the §34 standing workaround — process-local
`:5432→:6543` + `&pgbouncer=true` (copy of `prisma/seed-residanat.ts:138-152`;
`.env` untouched). Canonical fix still open: owner appends `?connection_limit=8`
to Railway's `DATABASE_URL` and redeploys. One tracked importer change
justified by measurement over 6543: chunk `$transaction` ceiling raised to
`{ maxWait: 10_000, timeout: 45_000 }` (`src/scripts/import-content.ts`) —
default 5 s always expires a 25-row chunk there. Evidence (raw):
`docs/verification/2026-10-31-residanat-constantine-2016-bio-full96-apply.md`
+ pilot doc of 10-29.

**Still open:** Q1–4 (only in degraded copy 2, out of scope); OCR for
scan-type sujets (no tesseract on the machine); remaining faculties/years of
the 89-PDF corpus staged one file at a time; **Alger 2026 médecine intake
awaits the owner's hand-transcription** (sujet + answer letters OK to paste;
MBset explanations/commentary must NOT be; letters staged as PROVISIONAL keys
labeled in the explanation field pending official corrigé).

---

## 40. November 2026 — the Résidanat bank goes live (Nov 6 → Nov 11)

§39 ends on Oct 31 with 96 staged Constantine-2016 rows. Everything between
Nov 6 and Nov 11 replaced that with a **23,877-row Résidanat bank** built from
the hb-db corpus, and ended with an **owner decision to keep that bank
approved** (§46). §39's "still open" items are reconciled in §45 and §52.

### 40.1 Commit calendar

| Date | Commit | Shipped |
|---|---|---|
| Nov 6 | `b3cae21` | Résidanat facets migration + hb-db importer (`src/scripts/import-hb-db.ts`, `prisma/migrations/20261106000000_add_question_residanat_facets/`, `src/lib/question-filters.ts`, questions/sessions routes) |
| Nov 6 | `27537ba` | Migration made idempotent (direct-applied over 6543) |
| Nov 7 | `f7f417a` | Pilot import of 20 hb-db questions (landed `pending_review`, BR-2 hidden) |
| Nov 7 | `37d2458` | Session builder: résidanat facet selects (period / category / subcategory) |
| Nov 7 | `d3633d2` | 20 pilot rows approved **through the review API** |
| Nov 7 | `8c411f6` → `da19750` → `0966abe` → `ddd7677` | `/qcm/quiz` Quiz-creator page added, removed, restored, reverted — **net zero**; the builder absorbed it. Do not re-open this thread. |
| Nov 7 | `c6375df` | Importer retries pooler drops (P1001/P1017) with backoff |
| Nov 8 | *(no commit)* | Full-import attempts cancelled by pooler saturation; session cap raised 200 → 5,000 |
| Nov 9 | `30f7555` | **Rebuild Résidanat QCM builder on the real hb-db catalogue** (MBset parity) |
| Nov 9 | `ccaa92f`, `185b639` | Importer performance: cached scope lookups, bulk module/unit creation, per-year unit fingerprint prefetch |
| Nov 9–10 | *(logs only)* | Full hb-db import, 4 resume runs |
| Nov 10 | `bf14b44` | Evidence commit: the 5 full-import logs (UTF-16LE — git shows them as binary) |
| Nov 10 | `f99dba1` | 13 hb-db questions whose answer key was recovered from hb-db PDFs |
| Nov 10 | `6211bf1` | Player: responsive layout, auto practice explanation, 5,000-question sessions (+ session cap 200 → 5,000) |
| Nov 10 | `f7afba5` | Builder counts, multi-faculty filters, question share card, results explanations |
| Nov 11 | `59f5749` | Friends "pending" fix, chat/DM, revision due date, library CTA, groups labels; **removes** the `/associations`, `/admin/associations` and `/internships` pages |
| Nov 21 | `d5be5a9` | Empty commit "trigger production backend redeploy" — **had no effect**; see §49 |
| Nov 25 → Dec 3 | see §50, §51 | Hardening + launch batches |

---

## 41. Résidanat facets + hb-db importer (Nov 6) — `b3cae21`, `27537ba`

- **Migration** `prisma/migrations/20261106000000_add_question_residanat_facets/migration.sql`:
  3 nullable columns on `questions` (`category`, `subcategory`, `period`) + 5
  indexes. Hand-written per the pooler-safe pattern (§ "Database & migrations")
  because `prisma migrate diff` could not introspect the live DB (5432
  `EMAXCONNSESSION`; 6543/pgbouncer hung).
- **Applied manually over the transaction pooler**, not by `migrate deploy`
  (the file was made idempotent for exactly this reason): raw evidence
  `docs/verification/hb-migration-direct-apply.log` — 6/6 statements OK,
  376–1136 ms each, `APPLY DONE`.
- **Converter** `src/scripts/import-hb-db.ts` never writes to the DB: it
  converts hb-db JSON into a batch file for `src/scripts/import-content.ts`.
  Its header is the contract of record: *"Every converted question lands
  `pending_review`; keys must be confirmed from official corrigés via the
  review queue before students see them."*
- **Filters** in `src/lib/question-filters.ts` + counts endpoint gained
  `byPeriod` / `byCategory` / `bySubcategory`.
- Evidence: `docs/verification/2026-11-06-hb-residanat-filters.md`,
  `docs/verification/hb-db-convert.log`,
  `docs/verification/import-content-dryrun-tiny.log`.

## 42. Pilot 20 + BR-2 negative proof + approval through the review API (Nov 7) — `f7f417a`, `d3633d2`

- 20 pilot QCS imported → **all landed `pending_review`** (BR-2 invisible):
  raw `docs/verification/import-pilot-apply.log`.
- **BR-2 negative proof** `docs/verification/import-pilot-verify.log`:
  guest-visible rows under the unit = **0**, internal `pending_review` = **20**.
- **Approved through the real API**, never by SQL: harness `tmp-approve-pilot.mjs`
  called `POST /api/review/question/:id/approve` as the owner reviewer
  `b5119037-ed04-483e-94a7-07c475839e59`. Raw:
  `docs/verification/pilot-approve.log` (20 `approved <uuid>` lines) and
  `pilot-approve-http.log`.
- Reconciliation with today: the Nov 9 catalogue cleanup log records
  *"pilot hb-db rows: 116 found, 100 delete, 16 already canonical"*, and the
  Dec 3 audit (§46.3) finds exactly **16** approved rows created on Nov 7 — so
  **4 of the 20 pilot rows were deleted on Nov 9** and 16 survived.

## 43. Pooler saturation wall + session cap 200 → 5,000 (Nov 8)

- Two full-import attempts were **cancelled by Supabase pooler saturation**
  (P1001/P1017). Raw logs exist on disk but are **still untracked**:
  `docs/verification/2026-11-08-hb-full-import-attempt1-cancelled.log`,
  `docs/verification/2026-11-08-hb-full-import.log`.
- Session cap raised 200 → 5,000 (schema ceiling only; the free plan stays
  bounded by its daily limit of 20). Raw:
  `docs/verification/2026-11-08-session-cap-5000.md.pre-reset-backup`
  (untracked) — 5,001 → 400, 5,000 → 201.
- Canonical pooler fix still open: owner appends `?connection_limit=8` to
  Railway's `DATABASE_URL` and redeploys. Every November harness used the §34
  workaround (`:5432→:6543` + `&pgbouncer=true`).

## 44. MBset/MedSpark parity rebuild + catalogue cleanup (Nov 9) — `30f7555`, `ccaa92f`, `185b639`

- `src/lib/residanat-taxonomy.ts` now owns the catalogue: 10 faculties,
  **3 épreuves** (`Sciences fondamentales`, `Médico-chirurgicale`,
  `Dossiers cliniques` — `EPREUVES`), 194 raw categories folded into **60
  canonical specialties** (`CANONICAL_SPECIALTIES`).
- `prisma/cleanup-catalog.ts` became the cleanup entry point;
  `prisma/seed.ts` re-rostered the faculties; `prisma/seed-residanat.ts` was
  deleted. Counts endpoint gained `byFaculty` / `byExamYear`.
- **Structure-only recon** (no MedSpark/MBset content copied, §37 still holds):
  `docs/verification/2026-11-09-mbset-medspark-builder-parity.md`. The live
  MedSpark builder recon is still gated on the owner completing Telegram phone
  verification — **open owner action**.
- Catalogue cleanup applied: raw `docs/verification/2026-11-09-cleanup-catalog-apply.log`
  (untracked) — 5 fixture faculties deleted, 319 years / 546 modules / 1,144
  units removed, 10 real faculties renamed → `live`.
  ⚠️ **This deleted the 96 Constantine-2016 rows of §39** — §39's "96 staged"
  state no longer exists in the database.

## 45. Full hb-db import (Nov 9–10) + 13 recovered keys — `bf14b44`, `f99dba1`

Import facts (identical header in all four run logs):

```
rows: questions=24405
valid: QCM=10633  QCS=13105  QROC=110   (= 23,848)
rejected=557
```

| Run | Raw log | Outcome |
|---|---|---|
| 1 | `2026-11-09-hb-full-import.log` | killed at chunk 457/954 |
| 2 | `2026-11-09-hb-full-import-resume.log` | `skipped-duplicate=11425`, died on a 45 s txn timeout |
| 3 | `2026-11-09-hb-full-import-resume2.log` | `skipped-duplicate=11800`, died |
| 4 | `2026-11-09-hb-full-import-resume3.log` | `skipped-duplicate=16220`, died |
| 5 | `2026-11-10-hb-full-import-resume4.log` | **completion**: `skipped-duplicate=23480 rejected=557`, `created lessons=0 questions=368 options=1840` |

- Every imported row landed `pending_review` (status literals in
  `src/scripts/import-content.ts`).
- **13 rows whose answer key was recovered from hb-db PDFs** (`f99dba1`):
  `tmp-verify-rejected.ts` (PDF cross-match by option overlap ≥ 60 % plus
  "+" marks) → `tmp-build-recovered.ts` →
  `docs/verification/2026-11-10-hb-recovered-13-import.log`
  (`created questions=13 options=65 units=2`).
- The 557 rejected rows are still not imported. Their rejection reasons and
  PDF cross-match live in `hb-db/rejected-questions.csv` (**untracked**).

## 46. Bulk approval of the imported bank — OWNER DECISION to keep it approved

### 46.1 Three different things that must not be conflated

| Claim | Status | Evidence |
|---|---|---|
| **Import fact** — 23,877 rows imported Nov 7–10, every one landing `pending_review` | proven | `src/scripts/import-content.ts` status literals; the four run logs in §45; `2026-11-10-hb-recovered-13-import.log` |
| **Owner decision** — the owner explicitly validated the imported question keys and chose to **keep the bank approved** (not reviewed row-by-row) | owner decision | scratch helper `tmp-approve-hb.ts` (untracked) + the `reviewedAt` / `reviewedBy` audit below. **No persisted stdout of the bulk runs exists** — the runs are reconstructed from DB review metadata + the helper's filter |
| **Not proven** — that every one of the 23,877 keys matches an official corrigé | gap | only 13 keys were independently re-derived from hb-db PDFs (`f99dba1`); 557 rows were rejected for missing keys/explanations. **Say this plainly; do not imply a per-row corrigé audit exists** |

### 46.2 Approval trail (read-only re-audit, Dec 3)

Raw: **`docs/verification/2026-12-03-hb-approve-audit.log`**
(harness `src/scripts/verify-hb-approval-audit.ts`, gitignored scratch;
SELECT-only, no row was mutated).

| reviewedAt day | reviewedBy | Rows | How |
|---|---|---|---|
| 2026-11-07 | `b5119037-ed04-483e-94a7-07c475839e59` (owner, `hamamebouchareb@gmail.com`; roles academic_reviewer/admin/instructor/moderator) | **16** | review API (pilot — §42) |
| 2026-11-09 | `27f52f12-df6b-43a6-be8a-12c0d4314aec` (`seed-author@hamame.dz`) | **11,425** | bulk `updateMany` |
| 2026-11-10 | same seed-author id | **12,436** | bulk `updateMany` — the sum of three runs (4,795 + 7,628 + 13) reconstructed from minute-level `reviewedAt` metadata and the scratch helper |
| **total** | | **23,877** | |

Every approved `official_exam` row is authored by the seed-author id, **0**
rows are missing `reviewedAt`/`reviewedBy`, and **0** rows remain in
`pending_review` — the bank is fully student-visible and has never been
un-approved since.

### 46.3 Number hygiene — measured, not assumed

- **23,877** = approved + student-visible `official_exam` rows. It is **not**
  an import counter (the importer's counter is 24,405 batch rows / 23,848
  valid / 557 rejected). The no-scope visible total is **23,886** (the same
  23,877 plus 9 `hamame_authored` approved rows).
- By type: **QCM 10,646 / QCS 13,121 / QROC 110**. The builder requests
  `types=QCS&types=QCM`, so it headlines **23,767** — it excludes the 110
  QROC rows because QROC is **not auto-gradable**.
- `examYear` spans **2000 → 2027** (28 distinct years, 95 distinct sitting
  labels); **0** approved rows lack `examYear`; all rows are global
  (`universityId IS NULL`).
- Faculty distribution: Alger 5,590 · Blida 4,626 · Constantine 3,108 ·
  Annaba 2,201 · Sétif 2,149 · Tlemcen 1,850 · Sidi Bel Abbès 1,529 ·
  Tizi Ouzou 1,253 · Oran 989 · Batna 582.
- Period facets: Médico-chirurgicale 12,527 · Sciences fondamentales 6,911 ·
  Dossiers cliniques 4,423 · **Clinique 16 (off-canonical)**. Canonical set =
  the 3 `EPREUVES` in `src/lib/residanat-taxonomy.ts`.
- **46** approved rows have `subcategory IS NULL`.
- **Duplicates, measured by `body_richtext::text`:** 23,877 rows →
  **23,521 distinct stems**; 315 stems are shared by more than one row
  (284 groups of 2, 24 of 3, 5 of 4, 1 of 5, 1 of 6).
  - **20 groups are exact duplicates** (identical body + identical option set
    + identical correct flags) = **20 redundant rows**.
  - **336 extra rows share a stem but differ in options** — legitimate MCQ
    variants (same question stem, different propositions). **Keep them.**
  - All **16 off-canonical `Clinique` rows are exactly the 16 Nov-7 pilot
    survivors, and all 16 are exact duplicates** of rows created Nov 9.
  - → Recommended cleanup (owner call, **not executed**): delete those 16
    rows plus the 4 remaining exact duplicates. That removes the off-canonical
    period *and* 16 of the 20 redundant rows in one operation, leaving
    **23,857 rows / 23,521 distinct stems**. Do this through a snapshot →
    delete → re-query cycle per the verification discipline in AGENTS.md.

## 47. Player rebuild + 5,000-question sessions + share/results (Nov 10) — `6211bf1`, `f7afba5`

- `docs/verification/2026-11-10-player-5000-cap.log`: size 5,001 → 400,
  **size 5,000 → 201 (57.8 s)**, GET session of 5,000 questions 13.9 s,
  5,000/5,000 options carry `orderIndex`, 4,932/5,000 presented shuffled;
  practice auto-explanation + keyboard shortcuts + navigator drawer verified in
  a 390×760 browser pass; cleanup proved 0 sessions left. Known gap in the
  same log: the `next dev` overlay showed "3 issues" pointing at
  `web/src/app/layout.tsx` — **never investigated**.
- `docs/verification/2026-11-10-bugfix-faculty-share-results.log`: multi-faculty
  counts union (`A+B=10216`), `POST /sessions` with `facultyIds`, practice
  answer `hasExplanation=true`, exam results before submit → 409
  `SESSION_NOT_COMPLETED`, share payload `leakedCorrectness=false`.
- Earlier UI runs failed and say so honestly:
  `2026-11-10-ui-browser-verify.log` (share check FAIL, fatal click
  intercepted, `CLEANUP FAIL DATABASE_URL missing`) and `…verify2.log`
  (Suivant disabled → fatal; cleanup OK). The passing run is
  `…verify3.log` (Nov 11 12:07: students answer approved rows, practice shows
  the explanation, exam mode withholds correctness, `10140 questions
  correspondant à cette sélection` for Alger+Blida, cleanup proved by
  `deleteMeStatus=200` and a re-login 401 `ACCOUNT_DELETED`).
  ⚠️ The three `ui-browser-verify*.log` files and the PNG folder are **still
  untracked**.

## 48. Nov 11 cleanup — friends/chat, revision due date, removal of `/associations` + `/internships` — `59f5749`

- Friends: accepting now deletes the mirrored pending row; the outgoing list
  filters rows whose pair is already accepted (`src/routes/friends.routes.ts`).
  Plus chat/DM, revision due date, library CTA, groups labels.
- **Feature removal:** `web/src/app/associations/page.tsx`,
  `web/src/app/admin/associations/page.tsx` and
  `web/src/app/internships/page.tsx` were **deleted** (verified in the diff)
  and their routes unmounted in `src/routes/index.ts`; nav entries removed
  from `web/src/lib/nav.ts`.
  `docs/hamame_api_contract.md` was updated in the Nov 25+ batch and no longer
  documents `/associations` or `/internships` (verified Dec 3) — **the drift
  flagged in an earlier draft is closed**.

## 49. PRODUCTION OUTAGE + RECOVERY (Nov 16 → Nov 25 → Dec 3)

Raw evidence: **`docs/verification/2026-12-03-prod-api-recovery.log`**.

### 49.1 What broke

- The last Railway deployment before the outage was **7712119320** (commit
  `59f5749`): `in_progress` → `success` (Nov 11 14:04:18 UTC) →
  **`inactive` (Nov 16 22:07:37 UTC)**, with **no successor deployment**
  recorded for the next nine days.
- From Nov 16 the API hostname returned **HTTP 404** with
  `x-railway-fallback: true` and body
  `{"status":"error","code":404,"message":"Application not found"}` — i.e.
  **no application attached to the hostname**, not a crashing process. The
  frontend kept rendering (its bundle simply pointed at the dead API), so the
  product looked alive while every authenticated call failed.
- The **Vercel Express backend was not a usable fallback**: every request —
  including a CORS `OPTIONS` preflight — returned **HTTP 500
  `FUNCTION_INVOCATION_FAILED`**, i.e. the failure happened *before* Express
  middleware. Root cause (repo-side, still unfixed): `src/app.ts` is a
  Vercel-recognized Express path but exports only `createApp` (no default
  export), while `src/server.ts` listens but does not import `express`; the
  boot-time cron + DB jobs in `src/server.ts` are also serverless-unsafe.
  A minimal fix would default-export the app from `src/app.ts` and guard the
  cron/boot jobs behind `!process.env.VERCEL`.
- `d5be5a9` ("trigger production backend redeploy", Nov 21) **produced no
  Railway deployment**: it is an empty commit, and Railway skips empty commits
  when watch paths are configured. Verified at the time — CI green, three
  Vercel deployments succeeded, **zero** Railway deployments/statuses for
  that SHA. Do not repeat the "push an empty commit" trick.

### 49.2 Recovery timeline (from the GitHub deployments API)

| Date (UTC) | Deployment | Commit | Note |
|---|---|---|---|
| Nov 11 14:02 | 7712119320 | `59f5749` | last pre-outage deploy → inactive Nov 16 22:07 |
| Nov 21 10:38 | — | `d5be5a9` | empty commit, **no deployment produced** |
| **Nov 25 14:05** | **8059766761** | `d5be5a9` | **first deploy after the 9-day gap** |
| Nov 26 → Dec 3 | 20 deployments | `fb106ba` → `5067c5c` | normal cadence resumed, every one `success` |

**Current production (verified Dec 3, 20:56 UTC):** deployment **8251303859**
= commit **`5067c5c`**, status `success` at 09:06:08 UTC.
`GET https://api.hamame.app/api/health` → `200 {"status":"ok","uptime":42629,"database":"ok"}`
(served through Cloudflare → Railway; `x-hikari-trace` + `x-railway-edge`
headers present), and `GET /api/plans` → `200` with the free/premium plans.

### 49.3 Current production topology (Dec 3)

- Frontend: **`https://hamame.app`** (Vercel, 200) — the live bundle contains
  exactly one API base: `https://api.hamame.app/api` (proof in the recovery
  log, §2).
- API: **`https://api.hamame.app/api`** (Cloudflare proxy → Railway service in
  project `friendly-strength` / `production`).
- Legacy hostname still works: `https://hamame-platform-production.up.railway.app/api` → 200.
- **Still broken (not needed in production, do not point anything at them):**
  - `https://hamame-platform.vercel.app/api/*` → 500 `FUNCTION_INVOCATION_FAILED`
    (the Express-on-Vercel fallback described in §49.1).
  - `https://hamame-platform-z3cq.vercel.app/*` → 404 `NOT_FOUND` (alias/
    project-assignment drift despite successful builds).

### 49.4 What is NOT known about the outage

The **root cause** of the Nov 16 deactivation was never confirmed: reading or
changing Railway's service/domain/auto-deploy state requires an authenticated
dashboard or API token, and by the time access was available the service had
already been redeployed and healthy. Candidate explanations (service deleted
and re-created, domain detached and re-attached, deployment expired and
auto-deploy stopped) are **unverified**. Treat "Railway went inactive and was
restored" as the fact; do not assert a mechanism.

## 50. Nov 25 → Nov 28 hardening batch

No commit touched the bank or the import path; this was hardening + product
work. **No raw verification logs were committed for this batch** — the
evidence is the commit set plus the Railway/Vercel deploy statuses.

| Commit | Area | What shipped (file areas touched) |
|---|---|---|
| `8921331` | security | DM/groups XSS hardening, auth/role hierarchy, subscription + wallet concurrency (`src/routes` ×10, `src/lib` ×3, `src/middleware` ×2) |
| `858b557` | sessions | scoring locks, `by_year` result sort, player state sync, builder filters |
| `bc4e628` | ux | hydration fix, public UX, payment contacts, DB backup, social/AI/review hardening (+ `.env.example`, CI workflow) |
| `27c0985` | web/api | dark mode, mobile layout, admin nav, curriculum counts |
| `ab19c98` | legal | publisher, contact, effective date, jurisdiction filled in |
| `fb106ba` | infra | DB-backup Docker environment-variable expansion fix |
| `6627f75` | ai/web | Gemini 504 timeout fallback, body `min-w-0`, single Next CTA, free-plan copy |
| `bed3e6d` | admin | `/admin/simulations` management UI + nav |
| `e638319` | admin/entitlements | quota overrides, global/Résidanat toggles, builder cap, `/admin/limits` + **migration `20261127000000_add_user_quota_overrides`** |
| `fc0b735` | reviews | full question/flashcard content + reveal flow in `/revision` |
| `b3d55bb` | notes | inline `NoteComposer` across player, results, lessons |
| `c98f982` | groups | search, URL deep-link, pending status, notifications, member/announcement removal, drive/chat fixes |

## 51. Dec 1 → Dec 3 launch batch (also no committed raw logs)

| Commit | Area | What shipped |
|---|---|---|
| `dfe5b9d` | web | Hamame favicon / `apple-icon` replacing the default Vercel icons |
| `87bdb59` | profile | unified local avatar system + picker modal, `/profile` layout, light/dark contrast, avatar test (`src/lib/avatar.test.ts`), DM/friends/users routes updated |
| `5f1fb2c` | web | `AppHeader` controls fit 390 px mobile viewports |
| `9456faa` | seo | `metadataBase`, OpenGraph, `robots.txt`, `sitemap.xml` for hamame.app |
| `c17b9ca` | seed | removed 4 placeholder `/resources/*.pdf` seed items (+ `cleanup-catalog`) |
| `26147b5` | notes | `questionId`/`lessonId` filters, `DELETE /api/notes/:id`, `NotesDrawer` sidebar, real-time session/notes sync |
| `f31a9ad` | points/wallet | Jetons vs Points UX clarified; `/admin/points` shop management |
| `7ae696b` | public | landing page, `/offres`, `/terms`, `/privacy` upgraded for hamame.app |
| `7e31eec` | security | 9 audit findings patched (push, scoping, TOCTOU, telegram, OAuth) |
| `c4c826a` | web | offline banner, API timeouts, 401 session-expired UX (+ e2e) |
| `bd03d3f` | perf | `cf-connecting-ip` rate limiting, PWA manifest, public catalog caching |
| `29e52ea` | web | dashboard, notifications bell, friends-panel UX + sync (+ e2e) |
| `ab78274` | web | `NotesDrawer` portalled to `document.body`, exposed on the mobile header (+ e2e) |
| `736a5fb` | android | Capacitor Android shell (`web/android`, 53 files), Play-billing compliance, Android CI build workflow |
| `1fced9a` | ads | opt-in AdMob rewarded video unlocks (+15 QCMs, max 4/day, native-only) + **migration `20261202213646_add_ad_qcm_rewards`** |
| `f42c503` | ci | removed an unused compression dep; stopped `secrets.*` in `if` expressions in `android-build.yml` |
| `5067c5c` | ci | Node.js 24 in the Android build workflow |

## 52. Open items, what is NOT proven, and where the evidence lives

### 52.1 Open items (owner decisions)

1. **20 exact-duplicate rows still in the bank** (§46.3) — 16 of them are the
   off-canonical `Clinique` pilot survivors. Delete after snapshot → verify.
2. **46 rows with `subcategory IS NULL`** — facet hygiene pass.
3. **557 rejected hb-db rows still not imported** — the recovery pipeline
   exists (`tmp-verify-rejected.ts` → `tmp-build-recovered.ts`); 13 were
   recovered this way.
4. **Canonical pooler fix** — append `?connection_limit=8` to Railway's
   `DATABASE_URL` and redeploy (§43).
5. **`hamame-platform.vercel.app` (Express on Vercel) is still 500** and
   **`hamame-platform-z3cq.vercel.app` is still 404** (§49.3) — either fix or
   delete them so they stop looking like production.
6. **MedSpark builder recon** still gated on the owner completing Telegram
   phone verification (§44).
7. **November UI/import logs are still untracked** — `2026-11-08-*` (×3),
   `2026-11-09-cleanup-catalog-apply.log`, `2026-11-10-ui-browser-verify{,2,3}.log`
   and the PNG folder. Commit them or delete them; they are currently
   invisible to the next agent.
8. **`docs/verification/2026-11-08-session-cap-5000.md.pre-reset-backup`** is
   a *pre-reset* backup — rename or commit it under a clear name.
9. **Nov 25 → Dec 3 work has no committed raw evidence** (§50, §51). The
   Nov 10 `next dev` overlay "3 issues" in `web/src/app/layout.tsx` is still
   uninvestigated.
10. **Stray build artifacts in the tree:** `web/src/lib/share-message.js` and
    `web/src/lib/share-message.js.map` sit next to the `.ts` source and are
    untracked — compiled output, never commit them.
11. **Answer-key provenance of the `hb-db/` corpus** — it is untracked and its
    README states no licence/provenance beyond "Original `hb` unchanged". §37's
    "no MedSpark harvesting" still holds (the importer copied nothing from a
    live MBset response), but the corpus origin should be stated somewhere
    durable.

### 52.2 What is NOT proven (do not let anyone claim these)

- That every one of the 23,877 answer keys matches an official corrigé —
  only 13 were independently re-derived (§46.1).
- The mechanism behind the Nov 16 Railway deactivation (§49.4).
- Any UI behaviour in the Nov 25 → Dec 3 batches beyond what the commits and
  the live deploy statuses show.

### 52.3 Evidence index (tracked raw files)

- November import: `docs/verification/2026-11-06-hb-residanat-filters.md`,
  `hb-db-convert.log`, `hb-migration-direct-apply.log`,
  `import-content-dryrun-tiny.log`, `import-pilot-apply.log`,
  `import-pilot-verify.log`, `pilot-approve.log`, `pilot-approve-http.log`,
  `2026-11-09-hb-full-import.log`, `2026-11-09-hb-full-import-resume.log`,
  `…-resume2.log`, `2026-11-10-hb-full-import-resume3.log`, `…-resume4.log`,
  `2026-11-10-hb-recovered-13-import.log`.
- November product: `2026-11-09-mbset-medspark-builder-parity.md`,
  `2026-11-10-player-5000-cap.log`,
  `2026-11-10-bugfix-faculty-share-results.log`.
- December (new, tracked): **`2026-12-03-hb-approve-audit.log`** (bank
  approval audit + number hygiene) and **`2026-12-03-prod-api-recovery.log`**
  (outage diagnosis + recovery proof + live topology).
- Untracked but on disk: the `2026-11-08-*` logs, the Nov 9 cleanup log, the
  three `ui-browser-verify*.log` files and their PNGs, `hb-db/` (source
  corpus), `residanat-papers/extract-*.txt`.



