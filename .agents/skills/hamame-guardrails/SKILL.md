---
name: hamame-guardrails
description: Mandatory architecture, database, UI/UX, and Windows workflow rules for the Hamame platform
---

# Hamame guardrails

These rules are mandatory for every change in this repo. When an external skill
(UI/UX critique, design polish, React/Next.js performance, Prisma, Postgres)
conflicts with them, these rules win.

## Color palette (strict)

- Use ONLY the semantic tokens defined in `web/src/styles/tokens.css`:
  `accent-primary`, `accent-soft`, `on-accent`, `accent-revision`,
  `accent-secondary`, `accent-suivi`, `accent-qcm`, `accent-library`,
  `background`, `surface-1`, `surface-2`, `surface-3`, `text-primary`,
  `text-secondary`, `text-tertiary`, `border`, `border-strong`, `success`,
  `warning`, `danger`.
- Never introduce raw or off-palette Tailwind color classes: no `emerald-*`,
  `amber-*`, `violet-*`, `indigo-*`, `rose-*`, `slate-*`, and no hard-coded hexes.
- Override any external UI skill that suggests new palettes or English Title
  Case. Hamame UI copy is French sentence case.

## Mobile, tablet and iOS Safari compatibility

Every UI change must work cleanly at 360px width, on tablet, and on iOS Safari.

- `pb-24` on pages where the bottom nav exists.
- `overflow-x-clip` to prevent horizontal scroll.
- Font size >= 16px on inputs and selects to prevent iOS zoom.
- Touch targets >= 44px.
- Wrap any component calling `useSearchParams()` in a React `<Suspense>` boundary.

## Supabase session pooler safety

- Never use `Promise.all()` for concurrent Prisma queries in backend routes. The
  Supabase session pooler has ~10 connections and concurrent bursts cause 408
  timeouts.
- Consolidate scalar reads into a single SQL query, or run queries sequentially.

## Backend API verification

Whenever touching frontend data fetching or forms, verify the matching backend
route end to end: path, query params, request/response field names, and error
codes.

## Database migrations

Railway does NOT auto-run Prisma migrations. Any schema change must be
additive/safe and explicitly noted so `prisma migrate deploy` is run.

## Windows local commands

Never use `npx` for local repo checks; it hangs on Windows PowerShell. Always use
the direct binaries:

```powershell
npm test
.\node_modules\.bin\tsc.cmd --noEmit
.\web\node_modules\.bin\tsc.cmd --noEmit
.\web\node_modules\.bin\eslint.cmd
.\web\node_modules\.bin\next.cmd build
.\node_modules\.bin\prisma.cmd
node .\node_modules\tsx\dist\cli.mjs
```

## Security

Never print, stage, commit, copy, or save `.env` values or secrets anywhere,
including `docs/verification/`.
