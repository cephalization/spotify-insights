# Spotify Insights Agent Guide

Bun 1.4 + Remix 3 app. See README.md for setup and docs/details.md for product context and Spotify API constraints.

## Commands

```sh
bun run dev        # tailwind --watch + bun --watch server.ts
bun run demo       # seeded demo data, auto-auth as "demo" user
bun test           # NODE_ENV=test uses an in-memory DB and placeholder env
bun run typecheck
```

## Conventions

- Remix guides and API READMEs: `node_modules/remix/INDEX.md` (see `.agents/skills/remix/SKILL.md`).
- Routes live in `app/routes.ts`. Each route map gets a controller in `app/actions/<area>/controller.tsx`, mapped in `app/router.ts`.
- Keep the router middleware array inline and non-conditional: `RouterContext<typeof router>` infers context from that tuple. A conditional spread breaks typing for every controller.
- Read action-scoped form data with `context.get(FormData)`.
- Browser code must live under an `app/**/public/` directory (asset server allow-list). Client entries are in `app/ui/public/`.
- Data access is plain `bun:sqlite` in `app/lib/`. Migrations are an append-only array in `app/lib/db.ts` (`PRAGMA user_version`).
- Local calendar fields (`local_day`, `local_hour`, `local_weekday`) are computed with Temporal at insert time. Don't use SQLite's `localtime`.
- Spotify calls go through `createSpotifyClient()`, which handles refresh, 429s and `QUOTA_EXCEEDED`. Dev Mode has no batch endpoints, so keep per-run request budgets small.
- Tailwind scans files that aren't gitignored, so keep `.gitignore` entries anchored (`/data/`, not `data/`).
- Any write that changes what a page shows must call `bumpDataVersion()` (app/lib/cache.ts); query
  functions are memoized with `memo()`/`cached()` against that version plus `PRAGMA data_version`.
- Background work (sync, enrichment, transfers) must never throw out of its entry point: record the
  error on the job/status and return. Transfers are resumable, so persist progress per item.
- Demo auth is enabled only in-process by `scripts/demo.ts` (a global, not an env var).
- Regenerate README screenshots with `bun run demo` + headless Chrome into `docs/screenshots/`.
